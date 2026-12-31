import http from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import * as z from 'zod/v4';
import { Melara } from '../../src/sdk/sdk.js';
import { callModel } from '../../src/funcs/call-model.js';
import { HTTPClient } from '../../src/lib/http.js';
import { ClientSDK } from '../../src/lib/sdks.js';
import { SDKHooks } from '../../src/hooks/hooks.js';
import { pathToFunc } from '../../src/lib/url.js';
import { tool } from '../../src/lib/tool.js';
import { ToolContextStore, buildToolExecuteContext, extractToolContext } from '../../src/lib/tool-context.js';
import { executeToolLoop } from '../../src/lib/tool-orchestrator.js';
import { executeTool } from '../../src/lib/tool-executor.js';
import { hasToolCall } from '../../src/lib/stop-conditions.js';
import type { ConversationState, StateAccessor, Tool } from '../../src/lib/tool-types.js';
import { RequestAbortedError, RequestTimeoutError } from '../../src/models/errors/httpclienterrors.js';
import { en } from '../../src/locales/en.js';

function createMemoryState<TTools extends readonly Tool[]>() {
  let state: ConversationState<TTools> | null = null;
  const accessor: StateAccessor<TTools> = {
    load: async () => (state ? structuredClone(state) : null),
    save: async (next) => {
      state = structuredClone(next);
    },
  };
  return { accessor, read: () => state };
}

class ProbeSDK extends ClientSDK {}

function sseResponse(events: Array<Record<string, unknown>>): Response {
  const body = events
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join('');
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

describe('pathToFunc traversal protection and default percent encoding', () => {
  it('rejects dot-segment path parameters and percent-encodes by default', () => {
    const build = pathToFunc('/v1/items/{id}');
    expect(() => build({ id: '.' })).toThrow(en.parameterCannotBeDotSegment('id'));
    expect(() => build({ id: '..' })).toThrow(en.parameterCannotBeDotSegment('id'));
    expect(() =>
      pathToFunc('/v1/items/{id}', { charEncoding: 'none' })({ id: '..' }),
    ).toThrow(en.parameterCannotBeDotSegment('id'));

    expect(build({ id: 'a/b?c#d' })).toBe('v1/items/a%2Fb%3Fc%23d');
    expect(
      pathToFunc('/v1/items/{id}', { charEncoding: 'none' })({ id: 'a/b' }),
    ).toBe('v1/items/a/b');
  });
});

describe('HTTP timeoutMs and caller signal composition', () => {
  it('enforces timeoutMs even when caller passes an unaborted signal against a real HTTP server', async () => {
    const server = http.createServer((_req, res) => {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      }, 300);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('server failed to bind');
    }

    try {
      const sdk = new ProbeSDK({ serverURL: `http://127.0.0.1:${addr.port}` });
      const caller = new AbortController();
      const reqRes = sdk._createRequest(
        {
          baseURL: `http://127.0.0.1:${addr.port}`,
          operationID: 'probe',
          oAuth2Scopes: null,
          resolvedSecurity: null,
          securitySource: null,
          retryConfig: { strategy: 'none' },
          retryCodes: [],
          options: undefined,
        },
        { method: 'GET', path: 'slow', timeoutMs: 50 },
        { signal: caller.signal },
      );
      expect(reqRes.ok).toBe(true);
      if (!reqRes.ok) return;

      const res = await sdk._do(reqRes.value, {
        context: {
          baseURL: `http://127.0.0.1:${addr.port}`,
          operationID: 'probe',
          oAuth2Scopes: null,
          resolvedSecurity: null,
          securitySource: null,
          retryConfig: { strategy: 'none' },
          retryCodes: [],
          timeoutMs: 50,
          options: undefined,
        },
        isErrorStatusCode: (code) => code >= 400,
        retryConfig: { strategy: 'none' },
        retryCodes: [],
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error).toBeInstanceOf(RequestTimeoutError);
      }

      const abortCaller = new AbortController();
      const abortReqRes = sdk._createRequest(
        {
          baseURL: `http://127.0.0.1:${addr.port}`,
          operationID: 'probe',
          oAuth2Scopes: null,
          resolvedSecurity: null,
          securitySource: null,
          retryConfig: { strategy: 'none' },
          retryCodes: [],
          options: undefined,
        },
        { method: 'GET', path: 'slow', timeoutMs: 5_000 },
        { signal: abortCaller.signal },
      );
      expect(abortReqRes.ok).toBe(true);
      if (!abortReqRes.ok) return;
      setTimeout(() => abortCaller.abort(new DOMException('stop', 'AbortError')), 25);

      const abortRes = await sdk._do(abortReqRes.value, {
        context: {
          baseURL: `http://127.0.0.1:${addr.port}`,
          operationID: 'probe',
          oAuth2Scopes: null,
          resolvedSecurity: null,
          securitySource: null,
          retryConfig: { strategy: 'none' },
          retryCodes: [],
          timeoutMs: 5_000,
          options: undefined,
        },
        isErrorStatusCode: (code) => code >= 400,
        retryConfig: { strategy: 'none' },
        retryCodes: [],
      });
      expect(abortRes.ok).toBe(false);
      if (!abortRes.ok) {
        expect(abortRes.error).toBeInstanceOf(RequestAbortedError);
      }
    } finally {
      server.close();
    }
  });

  it('passes signal in fetch init on Node', async () => {
    let seenInitSignal: AbortSignal | undefined;
    const httpClient = new HTTPClient({
      fetcher: async (_input, init) => {
        seenInitSignal = init?.signal ?? undefined;
        return new Response('ok');
      },
    });
    const controller = new AbortController();
    const req = new Request('https://example.invalid/ping', {
      signal: controller.signal,
    });
    await httpClient.request(req, controller.signal);
    expect(seenInitSignal).toBe(controller.signal);
    expect(new SDKHooks()).toBeInstanceOf(SDKHooks);
  });
});

describe('callModel and tool orchestrator P1 hardening', () => {
  it('validates the full merged object in setContext and setSharedContext', () => {
    const schema = z
      .object({
        min: z.number(),
        max: z.number(),
        label: z.string().transform((v) => v.trim()),
      })
      .refine((data) => data.min <= data.max, {
        message: 'min must not exceed max',
      });
    const store = new ToolContextStore({
      my_tool: { min: 1, max: 5, label: 'ok' },
      shared: { min: 1, max: 5, label: 'ok' },
    });
    const ctx = buildToolExecuteContext(
      { numberOfTurns: 1 },
      store,
      'my_tool',
      schema,
      schema,
    );

    expect(() => ctx.setContext({ min: 10 })).toThrow('min must not exceed max');
    expect(store.getToolContext('my_tool')).toEqual({
      min: 1,
      max: 5,
      label: 'ok',
    });

    ctx.setContext({ label: '  clean  ' });
    expect(store.getToolContext('my_tool').label).toBe('  clean  ');
    expect(extractToolContext(store, 'my_tool', schema).label).toBe('  clean  ');

    expect(() => ctx.setSharedContext({ max: 0 })).toThrow(
      'min must not exceed max',
    );
    expect(store.getToolContext('shared')).toEqual({
      min: 1,
      max: 5,
      label: 'ok',
    });
  });

  it('rejects duplicate client tool names eagerly before sending any request', async () => {
    const fetcher = vi.fn(async () => new Response('{}'));
    const client = new Melara({
      apiKey: 'test',
      retryConfig: { strategy: 'none' },
      httpClient: new HTTPClient({ fetcher }),
    });
    const makeTool = () =>
      tool({
        name: 'dup',
        inputSchema: z.object({}),
        execute: async () => ({ ok: true }),
      });

    expect(() =>
      callModel(client, {
        model: 'm',
        input: 'hi',
        tools: [makeTool(), makeTool()],
      }),
    ).toThrow(en.duplicateToolName('dup'));
    expect(fetcher).not.toHaveBeenCalled();

    const sendRequest = vi.fn();
    await expect(
      executeToolLoop(sendRequest, 'hi', { model: 'm', input: 'hi' } as any, [
        makeTool(),
        makeTool(),
      ], []),
    ).rejects.toThrow(en.duplicateToolName('dup'));
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it('refuses to execute tool calls when response status is not completed', async () => {
    const executeSpy = vi.fn(async () => ({ ok: true }));
    const client = new Melara({
      apiKey: 'test',
      retryConfig: { strategy: 'none' },
      httpClient: new HTTPClient({
        fetcher: async () =>
          sseResponse([
            {
              type: 'response.incomplete',
              sequence_number: 0,
              response: {
                id: 'r_inc',
                object: 'response',
                created_at: 0,
                model: 'm',
                status: 'incomplete',
                incomplete_details: { reason: 'max_output_tokens' },
                output: [
                  {
                    type: 'function_call',
                    id: 'fc1',
                    call_id: 'call_inc',
                    name: 'act',
                    arguments: '{"x":1}',
                    status: 'in_progress',
                  },
                ],
              },
            },
          ]),
      }),
    });
    const actTool = tool({
      name: 'act',
      inputSchema: z.object({ x: z.number() }),
      execute: executeSpy,
    });
    const res = await callModel(client, {
      model: 'm',
      input: 'go',
      tools: [actTool],
    }).getResponse();
    expect(res.status).toBe('incomplete');
    expect(executeSpy).not.toHaveBeenCalled();

    const loopResult = await executeToolLoop(
      async () =>
        ({
          id: 'r_inc',
          object: 'response',
          createdAt: 0,
          model: 'm',
          status: 'incomplete',
          output: [
            {
              type: 'function_call',
              id: 'fc1',
              callId: 'call_inc',
              name: 'act',
              arguments: '{"x":1}',
              status: 'in_progress',
            },
          ],
        }) as any,
      'go',
      { model: 'm', input: 'go' } as any,
      [actTool],
      [],
    );
    expect(loopResult.finalResponse.status).toBe('incomplete');
    expect(executeSpy).not.toHaveBeenCalled();
  });

  it('runs nextTurnParams only for succeeded tool calls in executeToolLoop and ModelResult', async () => {
    const nextSpy = vi.fn(() => 'escalated-model');
    const failingTool = tool({
      name: 'fail_me',
      inputSchema: z.object({ x: z.number() }),
      nextTurnParams: { model: nextSpy },
      execute: async () => {
        throw new Error('boom');
      },
    });
    const okTool = tool({
      name: 'ok_me',
      inputSchema: z.object({ x: z.number() }),
      nextTurnParams: { model: () => 'ok-model' },
      execute: async ({ x }) => ({ doubled: x * 2 }),
    });

    let round = 0;
    const seenBodies: Array<Record<string, unknown>> = [];
    const client = new Melara({
      apiKey: 'test',
      retryConfig: { strategy: 'none' },
      httpClient: new HTTPClient({
        fetcher: async (input) => {
          const body = JSON.parse(await (input as Request).text()) as Record<
            string,
            unknown
          >;
          seenBodies.push(body);
          round += 1;
          if (round === 1) {
            return sseResponse([
              {
                type: 'response.completed',
                sequence_number: 0,
                response: {
                  id: 'r1',
                  object: 'response',
                  created_at: 0,
                  model: 'm',
                  status: 'completed',
                  output: [
                    {
                      type: 'function_call',
                      id: 'fc1',
                      call_id: 'call_fail',
                      name: 'fail_me',
                      arguments: '{"x":1}',
                      status: 'completed',
                    },
                    {
                      type: 'function_call',
                      id: 'fc2',
                      call_id: 'call_ok',
                      name: 'ok_me',
                      arguments: '{"x":2}',
                      status: 'completed',
                    },
                  ],
                },
              },
            ]);
          }
          return sseResponse([
            {
              type: 'response.completed',
              sequence_number: 0,
              response: {
                id: 'r2',
                object: 'response',
                created_at: 0,
                model: 'ok-model',
                status: 'completed',
                output: [
                  {
                    type: 'message',
                    id: 'm1',
                    role: 'assistant',
                    status: 'completed',
                    content: [
                      { type: 'output_text', text: 'done', annotations: [] },
                    ],
                  },
                ],
              },
            },
          ]);
        },
      }),
    });

    const text = await callModel(client, {
      model: 'm',
      input: 'go',
      tools: [failingTool, okTool],
    }).getText();
    expect(text).toBe('done');
    expect(nextSpy).not.toHaveBeenCalled();
    expect(seenBodies[1]?.model).toBe('ok-model');

    let loopRound = 0;
    await executeToolLoop(
      async () => {
        loopRound += 1;
        if (loopRound === 1) {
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
                callId: 'call_fail',
                name: 'fail_me',
                arguments: '{"x":1}',
                status: 'completed',
              },
            ],
          } as any;
        }
        return {
          id: 'r2',
          object: 'response',
          createdAt: 0,
          model: 'm',
          status: 'completed',
          output: [],
        } as any;
      },
      'go',
      { model: 'm', input: 'go' } as any,
      [failingTool],
      [],
    );
    expect(nextSpy).not.toHaveBeenCalled();
  });

  it('validates HITL toolOutputs, strips extra keys, and applies toModelOutput with parsed input', async () => {
    const manualTool = tool({
      name: 'ask_user',
      inputSchema: z.object({
        topic: z.string(),
        mode: z.string().default('brief'),
      }),
      outputSchema: z.object({
        answer: z.string(),
      }),
      toModelOutput: ({ input, output }) => ({
        summary: `${(input as { mode: string }).mode}:${(output as { answer: string }).answer}`,
      }),
      execute: false,
    });
    const tools = [manualTool] as const;
    const state = createMemoryState<typeof tools>();
    const seenBodies: Array<Record<string, unknown>> = [];
    let call = 0;
    const client = new Melara({
      apiKey: 'test',
      retryConfig: { strategy: 'none' },
      httpClient: new HTTPClient({
        fetcher: async (input) => {
          seenBodies.push(
            JSON.parse(await (input as Request).text()) as Record<
              string,
              unknown
            >,
          );
          call += 1;
          if (call === 1) {
            return sseResponse([
              {
                type: 'response.completed',
                sequence_number: 0,
                response: {
                  id: 'r1',
                  object: 'response',
                  created_at: 0,
                  model: 'm',
                  status: 'completed',
                  output: [
                    {
                      type: 'function_call',
                      id: 'fc_m',
                      call_id: 'call_m',
                      name: 'ask_user',
                      arguments: '{"topic":"deploy"}',
                      status: 'completed',
                    },
                  ],
                },
              },
            ]);
          }
          return sseResponse([
            {
              type: 'response.completed',
              sequence_number: 0,
              response: {
                id: 'r2',
                object: 'response',
                created_at: 0,
                model: 'm',
                status: 'completed',
                output: [
                  {
                    type: 'message',
                    id: 'm1',
                    role: 'assistant',
                    status: 'completed',
                    content: [
                      { type: 'output_text', text: 'confirmed', annotations: [] },
                    ],
                  },
                ],
              },
            },
          ]);
        },
      }),
    });

    const first = callModel(client, {
      model: 'm',
      input: 'ask',
      tools,
      state: state.accessor,
    });
    expect(await first.requiresToolOutput()).toBe(true);

    const resumed = callModel(client, {
      model: 'm',
      input: 'ask',
      tools,
      state: state.accessor,
      toolOutputs: {
        call_m: { answer: 'prod', internalSecret: 'DO_NOT_LEAK' },
      },
    });
    expect(await resumed.getText()).toBe('confirmed');
    const serialized = JSON.stringify(seenBodies[1]);
    expect(serialized).not.toContain('DO_NOT_LEAK');
    expect(serialized).toContain('brief:prod');
  });

  it('propagates abort signal and enforces toolTimeoutMs without sending it on the wire', async () => {
    const seenBodies: Array<Record<string, unknown>> = [];
    const seenOutputs: string[] = [];
    let round = 0;
    const client = new Melara({
      apiKey: 'test',
      retryConfig: { strategy: 'none' },
      httpClient: new HTTPClient({
        fetcher: async (input) => {
          const body = JSON.parse(await (input as Request).text()) as Record<
            string,
            unknown
          >;
          seenBodies.push(body);
          round += 1;
          if (round === 1) {
            return sseResponse([
              {
                type: 'response.completed',
                sequence_number: 0,
                response: {
                  id: 'r1',
                  object: 'response',
                  created_at: 0,
                  model: 'm',
                  status: 'completed',
                  output: [
                    {
                      type: 'function_call',
                      id: 'fc_slow',
                      call_id: 'call_slow',
                      name: 'slow_tool',
                      arguments: '{}',
                      status: 'completed',
                    },
                  ],
                },
              },
            ]);
          }
          const items = (body.input as Array<Record<string, unknown>>) ?? [];
          for (const item of items) {
            if (item.type === 'function_call_output') {
              seenOutputs.push(String(item.output));
            }
          }
          return sseResponse([
            {
              type: 'response.completed',
              sequence_number: 0,
              response: {
                id: 'r2',
                object: 'response',
                created_at: 0,
                model: 'm',
                status: 'completed',
                output: [
                  {
                    type: 'message',
                    id: 'm1',
                    role: 'assistant',
                    status: 'completed',
                    content: [
                      { type: 'output_text', text: 'recovered', annotations: [] },
                    ],
                  },
                ],
              },
            },
          ]);
        },
      }),
    });

    let sawAbort = false;
    const slowTool = tool({
      name: 'slow_tool',
      inputSchema: z.object({}),
      execute: async (_args, ctx) => {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 500);
          ctx?.abortSignal?.addEventListener('abort', () => {
            sawAbort = true;
            clearTimeout(timer);
            resolve();
          });
        });
        return { ok: true };
      },
    });

    const text = await callModel(client, {
      model: 'm',
      input: 'run',
      tools: [slowTool],
      toolTimeoutMs: 40,
    }).getText();
    expect(text).toBe('recovered');
    expect(sawAbort).toBe(true);
    expect('toolTimeoutMs' in (seenBodies[0] ?? {})).toBe(false);
    expect(JSON.parse(seenOutputs[0] ?? '{}')).toEqual({
      error: en.toolTimedOut('slow_tool', 40),
    });
  });

  it('keeps manual outputSchema to strip extra keys without toModelOutput and reject invalid outputs', async () => {
    const nextSpy = vi.fn(() => 'should-not-run');
    const manualTool = tool({
      name: 'ask_secret',
      inputSchema: z.object({ q: z.string() }),
      outputSchema: z.object({ answer: z.string() }),
      nextTurnParams: { model: nextSpy },
      execute: false,
    });
    expect(manualTool.function.outputSchema).toBeDefined();
    const tools = [manualTool] as const;

    const makeClient = (seen: Array<Record<string, unknown>>) => {
      let round = 0;
      return new Melara({
        apiKey: 'test',
        retryConfig: { strategy: 'none' },
        httpClient: new HTTPClient({
          fetcher: async (input) => {
            seen.push(JSON.parse(await (input as Request).text()) as Record<string, unknown>);
            round += 1;
            if (round === 1) {
              return sseResponse([{
                type: 'response.completed',
                sequence_number: 0,
                response: {
                  id: 'r1', object: 'response', created_at: 0, model: 'm', status: 'completed',
                  output: [{ type: 'function_call', id: 'fc_m', call_id: 'call_m', name: 'ask_secret', arguments: '{"q":"k"}', status: 'completed' }],
                },
              }]);
            }
            return sseResponse([{
              type: 'response.completed',
              sequence_number: 0,
              response: {
                id: 'r2', object: 'response', created_at: 0, model: 'm', status: 'completed',
                output: [{ type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ok', annotations: [] }] }],
              },
            }]);
          },
        }),
      });
    };

    const strippedBodies: Array<Record<string, unknown>> = [];
    const s1 = createMemoryState<typeof tools>();
    const c1 = makeClient(strippedBodies);
    expect(await callModel(c1, { model: 'm', input: 'ask', tools, state: s1.accessor }).requiresToolOutput()).toBe(true);
    await callModel(c1, {
      model: 'm', input: 'ask', tools, state: s1.accessor,
      toolOutputs: { call_m: { answer: 'safe', extraSecret: 'STRIP_ME' } },
    }).getText();
    expect(JSON.stringify(strippedBodies[1])).not.toContain('STRIP_ME');
    expect(JSON.stringify(strippedBodies[1])).toContain('safe');

    nextSpy.mockClear();
    const invalidBodies: Array<Record<string, unknown>> = [];
    const s2 = createMemoryState<typeof tools>();
    const c2 = makeClient(invalidBodies);
    expect(await callModel(c2, { model: 'm', input: 'ask', tools, state: s2.accessor }).requiresToolOutput()).toBe(true);
    await callModel(c2, {
      model: 'm', input: 'ask', tools, state: s2.accessor,
      toolOutputs: { call_m: { answer: 123 } },
    }).getText();
    expect(JSON.stringify(invalidBodies[1])).toContain('validation error');
    expect(nextSpy).not.toHaveBeenCalled();
  });

  it('prevents unhandled rejections, handles Infinity/huge timeouts, awaits async toModelOutput, and stops generators on abort', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const rejectingTool = tool({
        name: 'reject_on_abort',
        inputSchema: z.object({}),
        execute: async (_args, ctx) => {
          await new Promise<never>((_resolve, reject) => {
            ctx?.abortSignal?.addEventListener('abort', () => {
              setTimeout(() => reject(new Error('late abort rejection')), 5);
            });
          });
          return {};
        },
      });
      const res = await executeTool(
        rejectingTool,
        { id: 'c1', name: 'reject_on_abort', arguments: {} },
        { numberOfTurns: 1 },
        undefined,
        undefined,
        undefined,
        25,
      );
      await new Promise((r) => setTimeout(r, 30));
      expect(res.error?.message).toBe(en.toolTimedOut('reject_on_abort', 25));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }

    const fastTool = tool({
      name: 'fast',
      inputSchema: z.object({}),
      toModelOutput: async ({ output }) => ({ asyncText: String((output as { v: number }).v) }),
      execute: async () => ({ v: 7 }),
    });
    const infRes = await executeTool(fastTool, { id: 'c2', name: 'fast', arguments: {} }, { numberOfTurns: 1 }, undefined, undefined, undefined, Number.POSITIVE_INFINITY);
    expect(infRes.error).toBeUndefined();
    expect(infRes.modelOutput).toEqual({ asyncText: '7' });
    const hugeRes = await executeTool(fastTool, { id: 'c3', name: 'fast', arguments: {} }, { numberOfTurns: 1 }, undefined, undefined, undefined, 3_000_000_000);
    expect(hugeRes.error).toBeUndefined();

    let finallyRan = false;
    let latePrelim = false;
    const genTool = tool({
      name: 'slow_gen',
      inputSchema: z.object({}),
      eventSchema: z.object({ step: z.number() }),
      outputSchema: z.object({ done: z.boolean() }),
      execute: async function* () {
        try {
          yield { step: 1 };
          await new Promise((r) => setTimeout(r, 120));
          yield { step: 2 };
          yield { done: true };
        } finally {
          finallyRan = true;
        }
      },
    });
    const genRes = await executeTool(
      genTool,
      { id: 'cg', name: 'slow_gen', arguments: {} },
      { numberOfTurns: 1 },
      () => { latePrelim = true; },
      undefined,
      undefined,
      25,
    );
    await new Promise((r) => setTimeout(r, 150));
    expect(genRes.error?.message).toBe(en.toolTimedOut('slow_gen', 25));
    expect(finallyRan).toBe(true);
    expect(latePrelim).toBe(false);
  });

  it('keeps transform schemas intact on setContext when untouched keys exist', () => {
    const schema = z
      .object({
        count: z.string().transform((v) => Number(v)),
        label: z.string().transform((v) => v.trim()),
      })
      .refine((v) => Number.isFinite(v.count) && v.label.length > 0);
    const store = new ToolContextStore({ t: { count: '42', label: 'a' } });
    const ctx = buildToolExecuteContext({ numberOfTurns: 1 }, store, 't', schema);

    ctx.setContext({ label: '  next  ' });
    expect(store.getToolContext('t')).toEqual({ count: '42', label: '  next  ' });
    ctx.setContext({ count: '99' });
    expect(store.getToolContext('t')).toEqual({ count: '99', label: '  next  ' });
    ctx.setContext({ label: '  again  ' });
    expect(store.getToolContext('t')).toEqual({ count: '99', label: '  again  ' });
    expect(extractToolContext(store, 't', schema)).toEqual({
      count: '99',
      label: '  again  ',
    });
  });

  it('drops unexecuted incomplete tool calls from state, consumes forced toolChoice once, preserves stopWhen on rejected resume, and cleans toolless abort listeners', async () => {
    const incompleteTool = tool({ name: 'act', inputSchema: z.object({}), execute: async () => ({ ok: true }) });
    const incState = createMemoryState<readonly [typeof incompleteTool]>();
    const incBodies: Array<Record<string, unknown>> = [];
    let incCall = 0;
    const incClient = new Melara({
      apiKey: 'test',
      retryConfig: { strategy: 'none' },
      httpClient: new HTTPClient({
        fetcher: async (input) => {
          incBodies.push(JSON.parse(await (input as Request).text()) as Record<string, unknown>);
          incCall += 1;
          if (incCall === 1) {
            return sseResponse([{
              type: 'response.incomplete',
              sequence_number: 0,
              response: {
                id: 'r_inc', object: 'response', created_at: 0, model: 'm', status: 'incomplete',
                output: [
                  { type: 'message', id: 'm0', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'partial', annotations: [] }] },
                  { type: 'function_call', id: 'fc1', call_id: 'c_orphan', name: 'act', arguments: '{', status: 'in_progress' },
                ],
              },
            }]);
          }
          return sseResponse([{
            type: 'response.completed',
            sequence_number: 0,
            response: {
              id: 'r_ok', object: 'response', created_at: 0, model: 'm', status: 'completed',
              output: [{ type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'continued', annotations: [] }] }],
            },
          }]);
        },
      }),
    });
    await callModel(incClient, { model: 'm', input: 'hi', tools: [incompleteTool], state: incState.accessor }).getResponse();
    await callModel(incClient, { model: 'm', input: [{ role: 'user', content: 'next' }], tools: [incompleteTool], state: incState.accessor }).getText();
    expect(JSON.stringify(incBodies[1]?.input)).not.toContain('c_orphan');
    expect(JSON.stringify(incBodies[1]?.input)).toContain('partial');

    const forcedBodies: Array<Record<string, unknown>> = [];
    let forcedRound = 0;
    const forcedClient = new Melara({
      apiKey: 'test',
      retryConfig: { strategy: 'none' },
      httpClient: new HTTPClient({
        fetcher: async (input) => {
          forcedBodies.push(JSON.parse(await (input as Request).text()) as Record<string, unknown>);
          forcedRound += 1;
          if (forcedRound === 1) {
            return sseResponse([{
              type: 'response.completed',
              sequence_number: 0,
              response: {
                id: 'rf1', object: 'response', created_at: 0, model: 'm', status: 'completed',
                output: [{ type: 'function_call', id: 'fcf', call_id: 'cf1', name: 'act', arguments: '{}', status: 'completed' }],
              },
            }]);
          }
          return sseResponse([{
            type: 'response.completed',
            sequence_number: 0,
            response: {
              id: 'rf2', object: 'response', created_at: 0, model: 'm', status: 'completed',
              output: [{ type: 'message', id: 'mf', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'done', annotations: [] }] }],
            },
          }]);
        },
      }),
    });
    await callModel(forcedClient, { model: 'm', input: 'go', tools: [incompleteTool], toolChoice: 'required' }).getText();
    expect(forcedBodies[0]?.tool_choice).toBe('required');
    expect('tool_choice' in (forcedBodies[1] ?? {})).toBe(false);

    const gatedTool = tool({
      name: 'dangerous',
      inputSchema: z.object({}),
      requireApproval: true,
      execute: async () => ({ ok: true }),
    });
    const gatedTools = [gatedTool] as const;
    const gatedState = createMemoryState<typeof gatedTools>();
    let gatedRound = 0;
    const gatedClient = new Melara({
      apiKey: 'test',
      retryConfig: { strategy: 'none' },
      httpClient: new HTTPClient({
        fetcher: async () => {
          gatedRound += 1;
          if (gatedRound === 1) {
            return sseResponse([{
              type: 'response.completed',
              sequence_number: 0,
              response: {
                id: 'rg1', object: 'response', created_at: 0, model: 'm', status: 'completed',
                output: [{ type: 'function_call', id: 'fcg', call_id: 'cg1', name: 'dangerous', arguments: '{}', status: 'completed' }],
              },
            }]);
          }
          return sseResponse([{
            type: 'response.completed',
            sequence_number: 0,
            response: {
              id: 'rg2', object: 'response', created_at: 0, model: 'm', status: 'completed',
              output: [{ type: 'function_call', id: 'fcg2', call_id: 'cg2', name: 'dangerous', arguments: '{}', status: 'completed' }],
            },
          }]);
        },
      }),
    });
    expect(await callModel(gatedClient, { model: 'm', input: 'go', tools: gatedTools, state: gatedState.accessor }).requiresApproval()).toBe(true);
    const resumedRejected = await callModel(gatedClient, {
      model: 'm',
      input: 'go',
      tools: gatedTools,
      state: gatedState.accessor,
      rejectToolCalls: { cg1: 'denied' },
      stopWhen: hasToolCall('dangerous'),
    }).getResponse();
    expect(resumedRejected.id).toBe('rg2');

    const shared = new AbortController();
    const removeSpy = vi.spyOn(shared.signal, 'removeEventListener');
    const toollessClient = new Melara({
      apiKey: 'test',
      retryConfig: { strategy: 'none' },
      httpClient: new HTTPClient({
        fetcher: async () => sseResponse([{
          type: 'response.completed',
          sequence_number: 0,
          response: {
            id: 'rt1', object: 'response', created_at: 0, model: 'm', status: 'completed',
            output: [{ type: 'message', id: 'mt1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'hi', annotations: [] }] }],
          },
        }]),
      }),
    });
    for await (const _delta of callModel(toollessClient, { model: 'm', input: 'hi' }, { signal: shared.signal }).getTextStream()) {
      void _delta;
    }
    expect(removeSpy).toHaveBeenCalled();
    removeSpy.mockClear();

    const failingToollessClient = new Melara({
      apiKey: 'test',
      retryConfig: { strategy: 'none' },
      httpClient: new HTTPClient({
        fetcher: async () => new Response('boom', { status: 500 }),
      }),
    });
    const iter = callModel(
      failingToollessClient,
      { model: 'm', input: 'hi' },
      { signal: shared.signal },
    ).getTextStream();
    await expect(iter.next()).rejects.toThrow();
    expect(removeSpy).toHaveBeenCalled();
    removeSpy.mockRestore();
  });
});
