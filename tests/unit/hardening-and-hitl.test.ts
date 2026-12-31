import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  type ConversationState,
  HTTPClient,
  Melara,
  type StateAccessor,
  type Tool,
  finishReasonIs,
  fromChatMessages,
  fromClaudeMessages,
  realtimeURL,
  connectRealtime,
  RealtimeError,
  toChatMessage,
  toClaudeMessage,
  tool,
} from '../../src/index.js';
import { env, resetEnv } from '../../src/lib/env.js';
import { retry, TemporaryError } from '../../src/lib/retries.js';
import { ReusableReadableStream } from '../../src/lib/reusable-stream.js';
import { ToolEventBroadcaster } from '../../src/lib/tool-event-broadcaster.js';
import { executeGeneratorTool } from '../../src/lib/tool-executor.js';
import { executeToolLoop } from '../../src/lib/tool-orchestrator.js';
import { InvalidRequestError } from '../../src/models/errors/httpclienterrors.js';
import { BadRequestResponseError } from '../../src/models/errors/badrequestresponseerror.js';
import { PaymentRequiredResponseError } from '../../src/models/errors/paymentrequiredresponseerror.js';
import {
  chatTextStep,
  createScriptedMelara,
  errorStep,
  guardrailBlockedStep,
  noCreditsStep,
  responsesStreamStep,
  responsesTextStep,
  responsesToolCallsStep,
  toUIMessageStream,
} from '../../src/testing/index.js';

function createMemoryState<TTools extends readonly Tool[] = readonly Tool[]>(): {
  accessor: StateAccessor<TTools>;
  get: () => ConversationState<TTools> | null;
} {
  let current: ConversationState<TTools> | null = null;
  return {
    accessor: {
      load: async () => current,
      save: async (next) => {
        current = next;
      },
    },
    get: () => current,
  };
}

describe('HITL approvals, manual tools, and orchestration hardening', () => {
  it('awaits execution inside requiresApproval() on a fresh run and supports partial approval + per-call rejection reasons', async () => {
    const deleteTool = tool({
      name: 'delete_item',
      description: 'Delete an item',
      inputSchema: z.object({ id: z.string() }),
      outputSchema: z.object({ deleted: z.boolean() }),
      requireApproval: true,
      execute: async ({ id }) => ({ deleted: id === 'keep-deleting' }),
    });

    const harness = createScriptedMelara({
      steps: [
        responsesToolCallsStep([
          { callId: 'call_1', name: 'delete_item', arguments: { id: 'keep-deleting' } },
          { callId: 'call_2', name: 'delete_item', arguments: { id: 'protected' } },
          { callId: 'call_3', name: 'delete_item', arguments: { id: 'still-pending' } },
        ]),
        responsesTextStep('Deleted one, rejected one, completed.'),
      ],
    });

    const mem = createMemoryState<[typeof deleteTool]>();
    const turn1 = harness.client.callModel({
      model: 'melara/test',
      input: 'Delete three items',
      tools: [deleteTool] as const,
      state: mem.accessor,
    });

    expect(await turn1.requiresApproval()).toBe(true);
    const pending1 = await turn1.getPendingToolCalls();
    expect(pending1.map((c) => c.id)).toEqual(['call_1', 'call_2', 'call_3']);

    expect(() =>
      harness.client.callModel({
        model: 'melara/test',
        input: '',
        tools: [deleteTool] as const,
        state: mem.accessor,
        approveToolCalls: ['call_1'],
        rejectToolCalls: { call_1: 'conflict' },
      }),
    ).toThrow(/call_1/);

    const partial = harness.client.callModel({
      model: 'melara/test',
      input: '',
      tools: [deleteTool] as const,
      state: mem.accessor,
      approveToolCalls: ['call_1'],
      rejectToolCalls: { call_2: 'Item is protected by policy' },
    });

    expect(await partial.requiresApproval()).toBe(true);
    expect(await partial.getPendingToolCalls()).toHaveLength(1);
    expect((await partial.getPendingToolCalls())[0]?.id).toBe('call_3');
    expect(await partial.getText()).toBe('');
    const partialResponse = await partial.getResponse();
    expect(partialResponse.status).toBe('incomplete');
    expect(mem.get()?.unsentToolResults).toHaveLength(2);
    expect(mem.get()?.unsentToolResults?.find((r) => r.callId === 'call_2')?.error).toBe(
      'Item is protected by policy',
    );
    expect(harness.requests).toHaveLength(1);

    const turnStarts: number[] = [];
    const turnEnds: number[] = [];
    const resumed = harness.client.callModel({
      model: 'melara/test',
      input: '',
      tools: [deleteTool] as const,
      state: mem.accessor,
      rejectToolCalls: { call_3: 'Not needed' },
      onTurnStart: (ev) => {
        turnStarts.push(ev.turnNumber);
      },
      onTurnEnd: (ev) => {
        turnEnds.push(ev.turnNumber);
      },
    });

    expect(await resumed.getText()).toBe('Deleted one, rejected one, completed.');
    expect(await resumed.requiresApproval()).toBe(false);
    expect(harness.requests).toHaveLength(2);
    expect(turnStarts.length).toBeGreaterThanOrEqual(1);
    expect(turnEnds.length).toBeGreaterThanOrEqual(1);
    expect(resumed.allToolExecutionRounds.length).toBeGreaterThanOrEqual(1);

    const secondBody = harness.requests[1]?.body as { input?: Array<Record<string, unknown>> };
    const outputs = (secondBody.input ?? []).filter((i) => i['type'] === 'function_call_output');
    expect(outputs).toHaveLength(3);
    expect(outputs.find((o) => o['call_id'] === 'call_2')?.['output']).toContain(
      'Item is protected by policy',
    );
    expect(outputs.find((o) => o['call_id'] === 'call_3')?.['output']).toContain('Not needed');
  });

  it('pauses on manual tools (execute: false), records unknown tools as structured error outputs, and resumes via toolOutputs', async () => {
    const manualPrompt = tool({
      name: 'ask_user',
      description: 'Ask the user a question in the UI',
      inputSchema: z.object({ question: z.string() }),
      execute: false,
    });
    const autoVoidTool = tool({
      name: 'record_audit',
      description: 'Record an audit entry with no return value',
      inputSchema: z.object({ note: z.string() }),
      execute: async () => undefined,
    });

    const harness = createScriptedMelara({
      steps: [
        responsesToolCallsStep([
          { callId: 'c_auto', name: 'record_audit', arguments: { note: 'logged' } },
          { callId: 'c_unknown', name: 'hallucinated_tool', arguments: {} },
          { callId: 'c_manual', name: 'ask_user', arguments: { question: 'Which region?' } },
        ]),
        responsesTextStep('Selected region us-west.'),
      ],
    });

    const mem = createMemoryState<[typeof manualPrompt, typeof autoVoidTool]>();
    const run1 = harness.client.callModel({
      model: 'melara/test',
      input: 'Deploy',
      tools: [manualPrompt, autoVoidTool] as const,
      state: mem.accessor,
    });

    expect(await run1.requiresToolOutput()).toBe(true);
    expect(mem.get()?.status).toBe('awaiting_tool_output');
    expect(await run1.getPendingToolCalls()).toEqual([
      { id: 'c_manual', name: 'ask_user', arguments: { question: 'Which region?' } },
    ]);
    const unsent = mem.get()?.unsentToolResults ?? [];
    expect(unsent.find((r) => r.callId === 'c_auto')?.output).toBeNull();
    expect(unsent.find((r) => r.callId === 'c_unknown')?.error).toBeTruthy();

    const run2 = harness.client.callModel({
      model: 'melara/test',
      input: '',
      tools: [manualPrompt, autoVoidTool] as const,
      state: mem.accessor,
      toolOutputs: { c_manual: { answer: 'us-west' } },
    });

    expect(await run2.getText()).toBe('Selected region us-west.');
    expect(await run2.requiresToolOutput()).toBe(false);
    expect(mem.get()?.status).toBe('complete');

    const secondInput = (harness.requests[1]?.body as { input: Array<Record<string, unknown>> })
      .input;
    const outs = secondInput.filter((item) => item['type'] === 'function_call_output');
    expect(outs.map((o) => o['call_id']).sort()).toEqual(['c_auto', 'c_manual', 'c_unknown']);
    expect(outs.find((o) => o['call_id'] === 'c_auto')?.['output']).toBe('null');
    expect(outs.find((o) => o['call_id'] === 'c_manual')?.['output']).toBe(
      JSON.stringify({ answer: 'us-west' }),
    );
  });

  it('refreshes dynamic context(turn) across turns, preserves nextTurnParams, and handles finishReasonIs + non-JSON tool output', async () => {
    const seenTokens: string[] = [];
    const stepTool = tool({
      name: 'lookup_plain',
      description: 'Returns a plain string and updates temperature',
      inputSchema: z.object({ step: z.number() }),
      contextSchema: z.object({ token: z.string() }),
      nextTurnParams: {
        temperature: () => 0.15,
      },
      execute: async (_params, ctx) => {
        seenTokens.push(ctx.local.token);
        return 'plain-non-json-result';
      },
    });

    const harness = createScriptedMelara({
      steps: [
        responsesToolCallsStep([{ callId: 'c1', name: 'lookup_plain', arguments: { step: 1 } }]),
        responsesToolCallsStep([{ callId: 'c2', name: 'lookup_plain', arguments: { step: 2 } }]),
        responsesTextStep('Done'),
      ],
    });

    const result = harness.client.callModel({
      model: 'melara/test',
      input: 'Go',
      temperature: () => 0.9,
      tools: [stepTool] as const,
      context: (turn) => ({
        lookup_plain: { token: `tok-${turn.numberOfTurns}` },
      }),
      stopWhen: finishReasonIs('stop'),
    });

    expect(await result.getText()).toBe('Done');
    expect(seenTokens).toEqual(['tok-1', 'tok-2']);
    expect((harness.requests[0]?.body as Record<string, unknown>)['temperature']).toBe(0.9);
    expect((harness.requests[1]?.body as Record<string, unknown>)['temperature']).toBe(0.15);
  });

  it('synthesizes events from non-streaming responses across stream readers and broadcasts generator preliminary events', async () => {
    const genTool = tool({
      name: 'stream_work',
      description: 'Yields progress then final output',
      inputSchema: z.object({ job: z.string() }),
      eventSchema: z.object({ progress: z.number(), status: z.string() }),
      outputSchema: z.object({ progress: z.number(), status: z.string(), done: z.boolean() }),
      async *execute({ job }) {
        yield { progress: 50, status: `halfway:${job}` };
        yield { progress: 100, status: `finished:${job}`, done: true };
      },
    });

    const genExec = await executeGeneratorTool(
      genTool,
      { id: 'c_gen', name: 'stream_work', arguments: { job: 'build' } },
      { numberOfTurns: 1 },
    );
    expect(genExec.error).toBeUndefined();
    expect(genExec.preliminaryResults).toEqual([{ progress: 50, status: 'halfway:build' }]);
    expect(genExec.result).toEqual({ progress: 100, status: 'finished:build', done: true });

    const harness = createScriptedMelara({
      steps: [
        responsesToolCallsStep([{ callId: 'c_g1', name: 'stream_work', arguments: { job: 'a' } }]),
        responsesTextStep('All finished', { reasoning: 'Checked progress.' }),
      ],
    });

    const result = harness.client.callModel({
      model: 'melara/test',
      input: 'Run job',
      tools: [genTool] as const,
    });

    const textDeltas: string[] = [];
    for await (const delta of result.getTextStream()) {
      textDeltas.push(delta);
    }
    expect(textDeltas.join('')).toBe('All finished');

    const fullEvents: Array<{ type: string }> = [];
    for await (const ev of result.getFullResponsesStream()) {
      fullEvents.push({ type: ev.type });
    }
    expect(fullEvents.some((e) => e.type === 'tool.preliminary_result')).toBe(true);
    expect(fullEvents.some((e) => e.type === 'tool.result')).toBe(true);
    expect(fullEvents.some((e) => e.type === 'response.output_text.delta')).toBe(true);
  });

  it('supports ModelResult.cancel(), pre-start ReusableReadableStream.cancel(), and late ToolEventBroadcaster replay', async () => {
    let sourceCancelled = false;
    const raw = new ReadableStream<number>({
      start(controller) {
        controller.enqueue(1);
      },
      cancel() {
        sourceCancelled = true;
      },
    });
    const reusable = new ReusableReadableStream(raw);
    await reusable.cancel();
    expect(sourceCancelled).toBe(true);

    const broadcaster = new ToolEventBroadcaster<string>();
    broadcaster.push('first');
    broadcaster.push('second');
    broadcaster.complete();
    const consumer1: string[] = [];
    for await (const v of broadcaster.createConsumer()) {
      consumer1.push(v);
    }
    const consumer2: string[] = [];
    for await (const v of broadcaster.createConsumer()) {
      consumer2.push(v);
    }
    expect(consumer1).toEqual(['first', 'second']);
    expect(consumer2).toEqual(['first', 'second']);

    let observedAborted = false;
    const harness = createScriptedMelara({
      steps: [
        (request) =>
          new Promise<Response>((_resolve, reject) => {
            request.signal.addEventListener('abort', () => {
              observedAborted = true;
              reject(new DOMException('Aborted', 'AbortError'));
            });
          }),
      ],
    });
    const run = harness.client.callModel({ model: 'melara/test', input: 'Wait forever' });
    const pending = run.getText().catch((e: unknown) => e);
    await new Promise((r) => setTimeout(r, 10));
    await run.cancel();
    const err = await pending;
    expect(observedAborted).toBe(true);
    expect(err).toBeDefined();
  });

  it('propagates errors from getContextUpdates() instead of swallowing them', async () => {
    const ctxTool = tool({
      name: 'ctx_tool',
      description: 'Uses context',
      inputSchema: z.object({ x: z.string() }),
      contextSchema: z.object({ step: z.number() }),
      execute: async (_params, ctx) => {
        ctx.setContext({ step: ctx.local.step + 1 });
        return { ok: true };
      },
    });
    const harness = createScriptedMelara({
      steps: [
        responsesToolCallsStep([{ callId: 'c1', name: 'ctx_tool', arguments: { x: 'a' } }]),
        errorStep(500, 'server_error', 'Boom'),
      ],
    });
    const run = harness.client.callModel({
      model: 'melara/test',
      input: 'Fail on turn 2',
      tools: [ctxTool] as const,
      context: { ctx_tool: { step: 0 } },
    });
    const drain = async () => {
      const updates = [];
      for await (const snapshot of run.getContextUpdates()) {
        updates.push(snapshot);
      }
      return updates;
    };
    await expect(drain()).rejects.toBeDefined();
  });

  it('appends tool outputs into follow-up requests inside executeToolLoop', async () => {
    const seenInputs: unknown[] = [];
    const echoTool = tool({
      name: 'echo',
      description: 'Echo text',
      inputSchema: z.object({ text: z.string() }),
      execute: async ({ text }) => ({ echoed: text }),
    });

    let call = 0;
    const loopResult = await executeToolLoop(
      async (nextInput) => {
        seenInputs.push(nextInput);
        call += 1;
        if (call === 1) {
          return {
            id: 'r1',
            object: 'response',
            createdAt: 0,
            model: 'm',
            status: 'completed',
            output: [
              {
                type: 'function_call',
                id: 'fc1',
                callId: 'call_echo',
                name: 'echo',
                arguments: '{"text":"hi"}',
                status: 'completed',
              },
            ],
          } as any;
        }
        return {
          id: `r${call}`,
          object: 'response',
          createdAt: 0,
          model: 'm',
          status: 'completed',
          output: [
            {
              type: 'message',
              id: 'm1',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: 'Loop done', annotations: [] }],
            },
          ],
        } as any;
      },
      'Start',
      { model: 'm', input: 'Start' } as any,
      [echoTool],
      [{ type: 'function', name: 'echo', description: 'Echo text', parameters: null }],
    );

    expect(loopResult.allResponses).toHaveLength(2);
    expect(seenInputs).toHaveLength(2);
    const items = seenInputs[1] as Array<Record<string, unknown>>;
    expect(items.some((i) => i['type'] === 'function_call' && i['callId'] === 'call_echo')).toBe(
      true,
    );
    expect(
      items.some(
        (i) => i['type'] === 'function_call_output' && i['callId'] === 'call_echo',
      ),
    ).toBe(true);
  });
});

describe('Transport, retries, env, compat, guardrails, and realtime hardening', () => {
  it('computes exponential backoff with Math.pow(exponent, x) and respects abort signals', async () => {
    const delays: number[] = [];
    const origSetTimeout = globalThis.setTimeout;
    const randSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      delays.push(ms ?? 0);
      return origSetTimeout(fn, 0);
    }) as typeof setTimeout);

    try {
      let attempts = 0;
      await retry(
        async () => {
          attempts += 1;
          if (attempts < 4) {
            throw new TemporaryError('busy', new Response('busy', { status: 503 }));
          }
          return 'ok';
        },
        {
          config: {
            strategy: 'backoff',
            backoff: {
              initialInterval: 100,
              maxInterval: 10_000,
              exponent: 3,
              maxElapsedTime: 60_000,
            },
            retryConnectionErrors: false,
          },
          statusCodes: ['503'],
        },
      );
      expect(delays).toHaveLength(3);
      expect(delays[2]!).toBeGreaterThan(delays[1]!);
      expect(delays[2]!).toBeGreaterThanOrEqual(850);
      expect(delays).toEqual([600, 800, 1400]);
    } finally {
      spy.mockRestore();
      randSpy.mockRestore();
    }
  });

  it('parses MELARA_DEBUG strictly and rejects non-HTTP MELARA_BASE_URL', () => {
    const prevDebug = process.env['MELARA_DEBUG'];
    const prevBase = process.env['MELARA_BASE_URL'];
    try {
      process.env['MELARA_DEBUG'] = 'false';
      process.env['MELARA_BASE_URL'] = 'https://api.example/v1';
      resetEnv();
      expect(env().MELARA_DEBUG).toBe(false);

      process.env['MELARA_DEBUG'] = '0';
      resetEnv();
      expect(env().MELARA_DEBUG).toBe(false);

      process.env['MELARA_DEBUG'] = 'true';
      resetEnv();
      expect(env().MELARA_DEBUG).toBe(true);

      process.env['MELARA_BASE_URL'] = 'file:///etc/passwd';
      resetEnv();
      expect(() => env()).toThrow();
    } finally {
      if (prevDebug === undefined) delete process.env['MELARA_DEBUG'];
      else process.env['MELARA_DEBUG'] = prevDebug;
      if (prevBase === undefined) delete process.env['MELARA_BASE_URL'];
      else process.env['MELARA_BASE_URL'] = prevBase;
      resetEnv();
    }
  });

  it('omits empty cookie header, redacts secrets in debug logs, and normalizes X-Title / HTTP-Referer', async () => {
    const logs: unknown[] = [];
    const logger = {
      log: (...args: unknown[]) => void logs.push(...args),
      group: (...args: unknown[]) => void logs.push(...args),
      groupEnd: () => {},
    };
    const harness = createScriptedMelara({
      steps: [
        new Response(
          JSON.stringify({
            id: 'chat_1',
            object: 'chat.completion',
            created: 0,
            model: 'm',
            choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'set-cookie': 'session=secret-cookie-value',
            },
          },
        ),
      ],
      sdkOptions: {
        debugLogger: logger,
      },
    });

    await harness.client.chat.send(
      { chatRequest: { model: 'm', messages: [{ role: 'user', content: 'hi' }] } },
      {
        headers: {
          'X-Title': 'LegacyApp',
          'HTTP-Referer': 'https://legacy.example',
          'x-api-key': 'super-secret-key',
          cookie: 'tok=hidden-cookie',
        },
      },
    );

    const reqHeaders = harness.requests[0]!.headers;
    expect(reqHeaders['x-melara-app-name']).toBe('LegacyApp');
    expect(reqHeaders['x-melara-app-url']).toBe('https://legacy.example');
    expect(reqHeaders['x-title']).toBeUndefined();
    expect(reqHeaders['http-referer']).toBeUndefined();

    const dump = logs.join('\n');
    expect(dump).not.toContain('super-secret-key');
    expect(dump).not.toContain('hidden-cookie');
    expect(dump).not.toContain('secret-cookie-value');
    expect(dump).toContain('[secure]');

    const harness2 = createScriptedMelara({ steps: [chatTextStep('hi')] });
    await harness2.client.chat.send({
      chatRequest: { model: 'm', messages: [{ role: 'user', content: 'hi' }] },
    });
    expect(harness2.requests[0]!.headers['cookie']).toBeUndefined();
  });

  it('handles guardrails 204 empty responses, malformed JSON, attribution headers, and invalid serverURL', async () => {
    const harness = createScriptedMelara({
      steps: [
        new Response(null, { status: 204 }),
        new Response('<html>not json</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      ],
      sdkOptions: {
        appName: 'GuardApp',
        appUrl: 'https://guard.example',
      },
    });

    const deleted = await harness.client.guardrails.delete({ workspaceId: 'w1', guardrailId: 'g1' });
    expect(deleted).toBeUndefined();
    expect(harness.requests[0]!.headers['x-melara-app-name']).toBe('GuardApp');
    expect(harness.requests[0]!.headers['x-melara-app-url']).toBe('https://guard.example');

    await expect(
      harness.client.guardrails.list({ workspaceId: 'w1' }),
    ).rejects.toMatchObject({ name: 'ResponseValidationError' });

    const badClient = new Melara({
      apiKey: 'k',
      serverURL: 'https://melara.test/v1',
      retryConfig: { strategy: 'none' },
      httpClient: new HTTPClient({ fetcher: async () => new Response('{}') }),
    });
    await expect(
      badClient.guardrails.list({ workspaceId: 'w1' }, { serverURL: 'not a valid url' }),
    ).rejects.toBeInstanceOf(InvalidRequestError);
  });

  it('preserves assistant multimodal role, thinking blocks, chat multimodal + toolCalls, and Claude cache/citations', () => {
    const claudeConverted = fromClaudeMessages([
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Step 1', signature: 'sig_1' } as any,
          { type: 'text', text: 'Look at this' },
          { type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } },
        ],
      },
    ]);
    const msgItem = claudeConverted.find(
      (i) => typeof i === 'object' && i !== null && 'role' in i && i.role === 'assistant',
    ) as { role?: string; content?: unknown } | undefined;
    expect(msgItem?.role).toBe('assistant');
    expect(Array.isArray(msgItem?.content)).toBe(true);
    expect(claudeConverted).toHaveLength(1);

    const chatConverted = fromChatMessages([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Describe' },
          { type: 'image_url', imageUrl: { url: 'https://example.com/img.png', detail: 'high' } },
        ],
      },
      {
        role: 'assistant',
        content: null,
        toolCalls: [
          {
            id: 'tc_1',
            type: 'function',
            function: { name: 'inspect', arguments: '{"x":1}' },
          },
        ],
      },
    ]);
    expect(
      chatConverted.some(
        (i) => typeof i === 'object' && i !== null && 'type' in i && i.type === 'function_call',
      ),
    ).toBe(true);

    const toolOnlyResponse = {
      id: 'resp_tc',
      object: 'response',
      createdAt: 0,
      model: 'm',
      status: 'completed',
      output: [
        {
          type: 'function_call',
          id: 'fc_1',
          callId: 'call_1',
          name: 'search',
          arguments: '{"q":"melara"}',
          status: 'completed',
        },
      ],
    } as any;
    const chatMsg = toChatMessage(toolOnlyResponse);
    expect(chatMsg.role).toBe('assistant');
    expect(chatMsg.toolCalls).toHaveLength(1);
    expect(chatMsg.toolCalls?.[0]?.id).toBe('call_1');

    const claudeOut = toClaudeMessage({
      id: 'resp_c1',
      object: 'response',
      createdAt: 0,
      model: 'm',
      status: 'completed',
      output: [
        {
          type: 'reasoning',
          id: 'rsn_1',
          status: 'completed',
          summary: [{ type: 'summary_text', text: 'Thought' }],
          encryptedContent: 'enc_sig',
        },
        {
          type: 'message',
          id: 'msg_1',
          role: 'assistant',
          status: 'completed',
          content: [
            {
              type: 'output_text',
              text: 'Melara routes inference.',
              annotations: [
                {
                  type: 'url_citation',
                  url: 'https://melara.ai',
                  title: 'Melara',
                  startIndex: 0,
                  endIndex: 6,
                },
              ],
            },
          ],
        },
      ],
      usage: {
        inputTokens: 100,
        outputTokens: 20,
        totalTokens: 120,
        inputTokensDetails: { cachedTokens: 40 },
      },
    } as any);
    expect((claudeOut.usage as Record<string, unknown>)['cache_read_input_tokens']).toBe(40);
    const textBlock = claudeOut.content.find((b) => b.type === 'text') as Record<string, unknown>;
    expect(textBlock['citations']).toEqual([
      expect.objectContaining({
        type: 'web_search_result_location',
        title: 'Melara',
        url: 'https://melara.ai',
        cited_text: 'Melara',
      }),
    ]);
  });

  it('hardens realtimeURL, connectRealtime validation, and error-only WebSocket rejection', async () => {
    expect(realtimeURL('ws://localhost:8080/v1', 'm')).toBe('ws://localhost:8080/v1/realtime?model=m');
    expect(() => realtimeURL('ftp://bad.example/v1', 'm')).toThrow();

    await expect(
      connectRealtime({ url: 'javascript:alert(1)', clientSecret: 'ok-secret' }),
    ).rejects.toBeInstanceOf(RealtimeError);

    await expect(
      connectRealtime({ url: 'wss://api.example/v1/realtime', clientSecret: 'bad secret\r\n' }),
    ).rejects.toBeInstanceOf(RealtimeError);

    class ErrorOnlyWS {
      readyState = 0;
      onopen: ((ev: unknown) => void) | null = null;
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      onclose: ((ev: { code: number; reason: string }) => void) | null = null;
      constructor() {
        queueMicrotask(() => {
          this.onerror?.({});
        });
      }
      send() {}
      close() {}
    }

    await expect(
      connectRealtime({
        url: 'wss://api.example/v1/realtime',
        clientSecret: 'valid_token_123',
        WebSocket: ErrorOnlyWS as never,
      }),
    ).rejects.toBeInstanceOf(RealtimeError);
  });
});

describe('@melara/sdk/testing helpers and toUIMessageStream', () => {
  it('provides scripted responses, error presets, and UIMessageChunk streaming', async () => {
    const harness = createScriptedMelara({
      steps: [
        responsesStreamStep([
          {
            type: 'response.output_text.delta',
            item_id: 'msg_1',
            output_index: 0,
            content_index: 0,
            delta: 'Hello ',
          },
          {
            type: 'response.output_text.delta',
            item_id: 'msg_1',
            output_index: 0,
            content_index: 0,
            delta: 'world',
          },
          {
            type: 'response.completed',
            response: {
              id: 'resp_s1',
              object: 'response',
              created_at: 0,
              model: 'melara/test',
              status: 'completed',
              output: [
                {
                  type: 'message',
                  id: 'msg_1',
                  role: 'assistant',
                  status: 'completed',
                  content: [{ type: 'output_text', text: 'Hello world', annotations: [] }],
                },
              ],
            },
          },
        ]),
        noCreditsStep(),
        guardrailBlockedStep(),
        errorStep(400, 'invalid_request'),
      ],
    });

    const result = harness.client.callModel({ model: 'melara/test', input: 'Greet' });
    const uiStream = toUIMessageStream(result, { messageId: 'msg_ui_1' });
    const chunks = [];
    for await (const chunk of uiStream) {
      chunks.push(chunk);
    }

    expect(chunks[0]).toEqual({ type: 'start', messageId: 'msg_ui_1' });
    expect(chunks).toContainEqual({ type: 'text-start', id: 'msg_1' });
    expect(chunks).toContainEqual({ type: 'text-delta', id: 'msg_1', delta: 'Hello ' });
    expect(chunks).toContainEqual({ type: 'text-delta', id: 'msg_1', delta: 'world' });
    expect(chunks).toContainEqual({ type: 'text-end', id: 'msg_1' });
    expect(chunks[chunks.length - 1]).toEqual({ type: 'finish', finishReason: 'stop' });

    await expect(
      harness.client.chat.send({ chatRequest: { model: 'm', messages: [{ role: 'user', content: 'hi' }] } }),
    ).rejects.toBeInstanceOf(PaymentRequiredResponseError);

    await expect(
      harness.client.chat.send({ chatRequest: { model: 'm', messages: [{ role: 'user', content: 'hi' }] } }),
    ).rejects.toMatchObject({ statusCode: 403 });

    await expect(
      harness.client.chat.send({ chatRequest: { model: 'm', messages: [{ role: 'user', content: 'hi' }] } }),
    ).rejects.toBeInstanceOf(BadRequestResponseError);

    expect(harness.remaining()).toBe(0);
  });

  it('handles multi-round HITL approval loops, mixed approval + manual tools, resumed tool stream events, nextTurnParams.input, Turn 0 unknown tools, and UI stream cancel cleanly', async () => {
    const harness = createScriptedMelara({
      steps: [
        responsesToolCallsStep([
          { callId: 'call_a', name: 'approveA', arguments: { id: 1 } },
        ]),
        responsesToolCallsStep([
          { callId: 'call_b', name: 'approveB', arguments: { id: 2 } },
          { callId: 'call_m', name: 'askUser', arguments: { question: 'Env?' } },
        ]),
        responsesTextStep('Multi-round HITL complete'),
      ],
    });

    const approveA = tool({
      name: 'approveA',
      inputSchema: z.object({ id: z.number() }),
      requireApproval: true,
      execute: async ({ id }) => ({ ok: `A:${id}` }),
      nextTurnParams: {
        input: (_params, ctx) => [
          ...(Array.isArray(ctx.input) ? ctx.input : []),
          { role: 'user' as const, content: 'injected-next-turn-note' },
        ],
      },
    });
    const approveB = tool({
      name: 'approveB',
      inputSchema: z.object({ id: z.number() }),
      requireApproval: true,
      execute: async ({ id }) => ({ ok: `B:${id}` }),
    });
    const askUser = tool({
      name: 'askUser',
      inputSchema: z.object({ question: z.string() }),
      execute: false,
    });
    const tools = [approveA, approveB, askUser] as const;

    let saved: ConversationState<typeof tools> | null = null;
    const state = {
      load: async () => saved,
      save: async (next: ConversationState<typeof tools>) => {
        saved = next;
      },
    };

    const turn1 = harness.client.callModel({
      model: 'melara/test',
      input: 'Start multi-round',
      tools,
      state,
    });
    expect(await turn1.requiresApproval()).toBe(true);
    expect((await turn1.getPendingToolCalls()).map((c) => c.id)).toEqual(['call_a']);

    const turn2 = harness.client.callModel({
      model: 'melara/test',
      input: 'Start multi-round',
      tools,
      state,
      approveToolCalls: ['call_a'],
    });
    const resumedEvents: string[] = [];
    for await (const ev of turn2.getFullResponsesStream()) {
      resumedEvents.push(ev.type);
    }
    expect(resumedEvents).toContain('tool.result');
    expect(resumedEvents).toContain('tool.call_output');
    expect(JSON.stringify(harness.requests[1]?.body)).toContain('injected-next-turn-note');
    expect(await turn2.requiresApproval()).toBe(true);
    expect((await turn2.getPendingToolCalls()).map((c) => c.id)).toEqual(['call_b']);

    const turn3 = harness.client.callModel({
      model: 'melara/test',
      input: 'Start multi-round',
      tools,
      state,
      approveToolCalls: ['call_b'],
    });
    expect(await turn3.requiresApproval()).toBe(false);
    expect(await turn3.requiresToolOutput()).toBe(true);
    expect((await turn3.getPendingToolCalls()).map((c) => c.id)).toEqual(['call_m']);
    expect(harness.requests).toHaveLength(2);

    const turn4 = harness.client.callModel({
      model: 'melara/test',
      input: 'Start multi-round',
      tools,
      state,
      toolOutputs: { call_m: { answer: 'staging' } },
    });
    expect(await turn4.getText()).toBe('Multi-round HITL complete');
    expect((await turn4.getState()).status).toBe('complete');
    const finalReq = JSON.stringify(harness.requests[2]?.body);
    expect(finalReq).toContain('call_b');
    expect(finalReq).toContain('call_m');
    expect(finalReq).toContain('staging');

    const unknownHarness = createScriptedMelara({
      steps: [
        responsesToolCallsStep([
          { callId: 'call_missing', name: 'does_not_exist', arguments: {} },
        ]),
        responsesTextStep('Recovered unknown tool'),
      ],
    });
    const unknownRes = unknownHarness.client.callModel({
      model: 'melara/test',
      input: 'Trigger unknown',
      tools: [approveA],
    });
    expect(await unknownRes.getText()).toBe('Recovered unknown tool');
    expect(unknownHarness.requests).toHaveLength(2);

    const cancelHarness = createScriptedMelara({
      steps: [
        responsesStreamStep([
          { type: 'response.output_text.delta', item_id: 'm1', output_index: 0, content_index: 0, delta: 'a' },
          { type: 'response.output_text.delta', item_id: 'm1', output_index: 0, content_index: 0, delta: 'b' },
        ]),
      ],
    });
    const cancelStream = toUIMessageStream(
      cancelHarness.client.callModel({ model: 'melara/test', input: 'Cancel' }),
    );
    const reader = cancelStream.getReader();
    await reader.read();
    await reader.cancel();
  });
});
