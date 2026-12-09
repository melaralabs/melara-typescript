import { describe, expect, it } from 'vitest';
import * as z from 'zod/v4';
import { Melara, HTTPClient } from '../../src/index.js';
import { tool } from '../../src/lib/tool.js';
import { PaymentRequiredResponseError } from '../../src/models/errors/paymentrequiredresponseerror.js';

function completed(output: unknown[]) {
  return {
    id: 'response_fixture', object: 'response', created_at: 0, completed_at: 0,
    model: 'test-model', status: 'completed', output, error: null,
    incomplete_details: null, instructions: null, temperature: null, top_p: null,
    presence_penalty: null, frequency_penalty: null, metadata: null,
    tools: [], tool_choice: 'auto', parallel_tool_calls: false,
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
  };
}

function eventResponse(events: Record<string, unknown>[]) {
  const encoded = new TextEncoder().encode(events.map(data => 'event: ' + data.type + '\ndata: ' + JSON.stringify(data) + '\n\n').join(''));
  return new Response(new ReadableStream({ start(controller) {
    for (let offset = 0; offset < encoded.length; offset += 17) controller.enqueue(encoded.slice(offset, offset + 17));
    controller.close();
  } }), { headers: { 'Content-Type': 'text/event-stream' } });
}

function textResponse(text: string) {
  return eventResponse([
    { type: 'response.output_text.delta', content_index: 0, item_id: 'message_fixture', output_index: 0, sequence_number: 0, delta: text, logprobs: [] },
    { type: 'response.completed', sequence_number: 1, response: completed([{ type: 'message', id: 'message_fixture', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [], logprobs: [] }] }]) },
  ]);
}

function gatewayTextResponse(text: string) {
  const response: Record<string, unknown> = completed([{ type: 'message', id: 'message_fixture', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [], logprobs: null }] }]);
  for (const field of ['completed_at', 'frequency_penalty', 'presence_penalty']) delete response[field];
  response.tools = null;
  response.tool_choice = null;
  response.parallel_tool_calls = null;
  response.usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: null, output_tokens_details: { reasoning_tokens: null } };
  const message = { type: 'message', id: 'message_fixture', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] };
  const initial = { ...response, output: [], status: 'in_progress', usage: null };
  return eventResponse([
    { type: 'response.created', sequence_number: 1, response: initial },
    { type: 'response.in_progress', sequence_number: 2, response: initial },
    { type: 'response.output_item.added', sequence_number: 3, output_index: 0, item: { ...message, status: 'in_progress', content: [] } },
    { type: 'response.content_part.added', sequence_number: 4, item_id: 'message_fixture', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } },
    { type: 'response.output_text.delta', content_index: 0, item_id: 'message_fixture', output_index: 0, sequence_number: 0, delta: text },
    { type: 'response.output_text.done', content_index: 0, item_id: 'message_fixture', output_index: 0, text },
    { type: 'response.content_part.done', content_index: 0, item_id: 'message_fixture', output_index: 0, part: { type: 'output_text', text, annotations: [], logprobs: null } },
    { type: 'response.output_item.done', sequence_number: 1, output_index: 0, item: message },
    { type: 'response.completed', response },
  ]);
}

function fixtureClient(responses: Response[], requests: Request[]) {
  return new Melara({ apiKey: 'YOUR_API_KEY', retryConfig: { strategy: 'none' }, httpClient: new HTTPClient({ fetcher: async input => {
    requests.push(input as Request);
    const response = responses.shift();
    if (!response) throw new Error('Unexpected fixture request');
    return response;
  } }) });
}

function toolResponse() {
  const item = { type: 'function_call', id: 'item_fixture', call_id: 'call_fixture', name: 'double', arguments: '{"value":2}', status: 'completed' };
  return eventResponse([
    { type: 'response.output_item.added', sequence_number: 0, output_index: 0, item: { ...item, arguments: '', status: 'in_progress' } },
    { type: 'response.function_call_arguments.done', sequence_number: 1, output_index: 0, item_id: 'item_fixture', name: 'double', arguments: item.arguments },
    { type: 'response.output_item.done', sequence_number: 2, output_index: 0, item },
    { type: 'response.completed', sequence_number: 3, response: completed([item]) },
  ]);
}

describe('callModel over the offline HTTP Responses transport', () => {
  it('accepts the current gateway producer shape without synthetic response fields', async () => {
    const requests: Request[] = [];
    const result = fixtureClient([gatewayTextResponse('Gateway')], requests).callModel({ model: 'test-model', input: 'Hello' });
    const events: Array<Record<string, unknown>> = [];
    const fullStream = (async () => { for await (const event of result.getFullResponsesStream()) events.push(event as unknown as Record<string, unknown>); })();
    expect(await result.getText()).toBe('Gateway');
    await fullStream;
    for (const type of ['response.output_text.done', 'response.content_part.done']) {
      expect(events.find(event => event['type'] === type)?.['itemId']).toBe('message_fixture');
    }
    const response = await result.getResponse();
    expect(response.completedAt).toBeNull();
    expect(response.usage?.totalTokens).toBe(2);
    expect(requests).toHaveLength(1);
  });

  it('streams text and replays it for concurrent and late buffered consumers', async () => {
    const requests: Request[] = [];
    const result = fixtureClient([textResponse('Hello')], requests).callModel({ model: 'test-model', input: 'Hello', provider: { zdr: true } });
    const deltas: string[] = [];
    const streaming = (async () => { for await (const delta of result.getTextStream()) deltas.push(delta); })();
    expect(await result.getText()).toBe('Hello');
    await streaming;
    expect(deltas.join('')).toBe('Hello');
    expect(await result.getText()).toBe('Hello');
    const lateDeltas: string[] = [];
    for await (const delta of result.getTextStream()) lateDeltas.push(delta);
    expect(lateDeltas.join('')).toBe('Hello');
    expect((await result.getResponse()).usage?.totalTokens).toBe(2);
    expect(requests).toHaveLength(1);
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/responses');
    expect(requests[0]!.headers.get('x-melara-callmodel')).toBe('true');
    expect((await requests[0]!.json()).provider.zdr).toBe(true);
  });

  it('executes a tool once and sends its result through the maintained follow-up path', async () => {
    const requests: Request[] = [];
    let executions = 0;
    const double = tool({ name: 'double', inputSchema: z.object({ value: z.number() }), execute: ({ value }) => { executions++; return value * 2; } });
    const result = fixtureClient([toolResponse(), textResponse('Four')], requests).callModel({ model: 'test-model', input: 'Double two', tools: [double] });
    expect(await result.getText()).toBe('Four');
    expect(executions).toBe(1);
    expect(requests).toHaveLength(2);
    expect((await requests[1]!.json()).input).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'function_call_output', call_id: 'call_fixture', output: '4' })]));
  });

  it('keeps the guardrail names on every turn of a tool loop', async () => {
    const requests: Request[] = [];
    const double = tool({ name: 'double', inputSchema: z.object({ value: z.number() }), execute: ({ value }) => value * 2 });
    const result = fixtureClient([toolResponse(), textResponse('Four')], requests).callModel({ model: 'test-model', input: 'Double two', tools: [double], guardrails: ['strict-pii'] });
    expect(await result.getText()).toBe('Four');
    expect(await Promise.all(requests.map(async request => (await request.json()).guardrails))).toEqual([['strict-pii'], ['strict-pii']]);
  });

  it('stops the automatic loop when the follow-up returns a credit error', async () => {
    const requests: Request[] = [];
    const double = tool({ name: 'double', inputSchema: z.object({ value: z.number() }), execute: ({ value }) => value * 2 });
    const result = fixtureClient([toolResponse(), Response.json({ error: { code: 'credits_exhausted' } }, { status: 402 })], requests).callModel({ model: 'test-model', input: 'Double two', tools: [double] });
    await expect(result.getText()).rejects.toBeInstanceOf(PaymentRequiredResponseError);
    expect(requests).toHaveLength(2);
  });
});
