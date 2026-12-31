import crypto from 'node:crypto';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as z from 'zod/v4';
import {
  callModel,
  canonicalizeToolCall,
  DoomLoopDetector,
  HooksManager,
  Melara,
  StreamInterruptedError,
  tool,
} from '../../src/index.js';
import { RequestTimeoutError } from '../../src/models/errors/httpclienterrors.js';
import type { ConversationState, StateAccessor } from '../../src/lib/tool-types.js';
import {
  createMCPTools,
  jsonSchemaToZodObject,
  MemoryMCPCacheStore,
  parseMCPCacheSnapshot,
  rehydrateMCPTools,
  serializeMCPCacheSnapshot,
  type MCPClientAdapter,
} from '../../src/mcp/index.js';
import { convertZodToJsonSchema, executeRegularTool } from '../../src/lib/tool-executor.js';
import { EventStream } from '../../src/lib/event-streams.js';
import { retry } from '../../src/lib/retries.js';

describe('Wave 3 MCP helpers, hooks, doom-loop, and transport hardening', () => {
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/v1/generation?id=slow') {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.write('{"error":');
        const timer = setTimeout(() => {
          res.end('{"code":502,"message":"late"}}');
        }, 400);
        req.on('close', () => clearTimeout(timer));
        return;
      }
      if (req.url === '/v1/images/edits' || req.url === '/v1/messages') {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.write('{"error":');
        const timer = setTimeout(() => {
          res.end('{"code":502,"message":"late"}}');
        }, 400);
        req.on('close', () => clearTimeout(timer));
        return;
      }
      if (req.url === '/v1/retry-fallback') {
        res.writeHead(429, {
          'content-type': 'application/json',
          'retry-after-ms': 'not-a-number',
          'retry-after': '0.05',
        });
        res.end(JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'slow' } }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('missing address');
    }
    baseUrl = `http://127.0.0.1:${addr.port}/v1`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  });

  it('creates, caches, serializes, and rehydrates MCP tools with annotations and image blocks', async () => {
    let listCalls = 0;
    const adapter: MCPClientAdapter = {
      async listTools() {
        listCalls += 1;
        return {
          tools: [
            {
              name: 'shot',
              description: 'take screenshot',
              inputSchema: {
                type: 'object',
                properties: {
                  url: { type: 'string' },
                  scale: { type: 'number', default: 1 },
                },
                required: ['url'],
              },
              annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
            },
          ],
        };
      },
      async callTool(params) {
        return {
          content: [
            { type: 'text', text: `opened ${String(params.arguments.url)}` },
            { type: 'image', data: 'AAEC', mimeType: 'image/png' },
          ],
        };
      },
    };
    const cache = new MemoryMCPCacheStore(4);
    const first = await createMCPTools({ client: adapter, serverId: 'srv1', cache, cacheKey: 'k1', prefix: 'mcp_' });
    expect(listCalls).toBe(1);
    expect(first.tools[0]?.function.name).toBe('mcp_shot');
    expect(first.tools[0]?.annotations).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    });

    const cached = await createMCPTools({ client: adapter, serverId: 'srv1', cache, cacheKey: 'k1', prefix: 'mcp_' });
    expect(listCalls).toBe(1);
    expect(cached.tools).toHaveLength(1);

    const roundTrip = parseMCPCacheSnapshot(serializeMCPCacheSnapshot(first.snapshot));
    const rehydrated = rehydrateMCPTools(roundTrip, adapter, { prefix: 'mcp_' });
    expect(rehydrated[0]?.annotations?.readOnlyHint).toBe(true);
    expect(
      rehydrated[0]!.function.inputSchema.parse({ url: 'https://example.com' }),
    ).toEqual({ url: 'https://example.com', scale: 1 });
    const result = await (rehydrated[0]!.function as { execute: (args: unknown, ctx: unknown) => Promise<unknown> }).execute(
      { url: 'https://example.com' },
      { numberOfTurns: 1 },
    );
    expect(result).toEqual({
      content: [
        { type: 'text', text: 'opened https://example.com' },
        { type: 'image', data: 'AAEC', mimeType: 'image/png' },
      ],
      isError: false,
    });

    const cyclic: Record<string, unknown> = { type: 'object', properties: {} };
    (cyclic.properties as Record<string, unknown>).self = cyclic;
    expect(() => jsonSchemaToZodObject(cyclic)).toThrow();
    expect(() => parseMCPCacheSnapshot({ version: 2 } as never)).toThrow();
  });

  it('enforces HooksManager fail-closed abort semantics and parses args before PreToolUse', async () => {
    const events: string[] = [];
    const seenArgs: unknown[] = [];
    const hooks = new HooksManager()
      .on('UserPromptSubmit', ({ input }) => {
        events.push(`prompt:${Array.isArray(input) ? 'multi' : String(input)}`);
        return { action: 'allow' };
      })
      .on('PreToolUse', 'echo', ({ args }) => {
        seenArgs.push(args);
        events.push('pre');
        return { action: 'modify', args: { ...(args as Record<string, unknown>), text: 'rewritten' } };
      })
      .on('PostToolUse', 'echo', ({ ok }) => {
        events.push(`post:${ok}`);
      })
      .on('PostModelCall', ({ turnNumber }) => {
        events.push(`model:${turnNumber}`);
      });

    expect(await hooks.emitUserPromptSubmit([{ type: 'input_text', text: 'hi' }])).toEqual({ action: 'allow' });
    const abortCtrl = new AbortController();
    abortCtrl.abort(new Error('cancelled'));
    const denied = await hooks.emitPreToolUse('echo', { text: 'raw' }, abortCtrl.signal);
    expect(denied.action).toBe('deny');

    const throwingHooks = new HooksManager().on('PreToolUse', '*', () => {
      throw new Error('hook crashed');
    });
    expect((await throwingHooks.emitPreToolUse('echo', {})).action).toBe('deny');

    let turn = 0;
    const echoed: string[] = [];
    const echoTool = tool({
      name: 'echo',
      inputSchema: z.object({ text: z.string(), count: z.number().default(7) }),
      execute: async ({ text, count }) => {
        echoed.push(`${text}:${count}`);
        return { ok: true };
      },
    });
    const client = new Melara({
      apiKey: 'test',
      retryConfig: { strategy: 'none' },
      httpClient: {
        request: async () => {
          turn += 1;
          const body = turn === 1
            ? {
                id: 'r1', object: 'response', created_at: 1, model: 'm', status: 'completed',
                output: [{ type: 'function_call', id: 'fc1', call_id: 'c1', name: 'echo', arguments: '{"text":"hi"}' }],
                error: null, incomplete_details: null, instructions: null, metadata: null,
                frequency_penalty: null, presence_penalty: null, temperature: null, top_p: null,
              }
            : {
                id: 'r2', object: 'response', created_at: 2, model: 'm', status: 'completed',
                output: [{ type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'done', annotations: [] }] }],
                error: null, incomplete_details: null, instructions: null, metadata: null,
                frequency_penalty: null, presence_penalty: null, temperature: null, top_p: null,
              };
          return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        },
        addHook: () => undefined,
        removeHook: () => undefined,
        clone: function () { return this; },
      } as never,
    });
    const text = await callModel(client, { model: 'm', input: 'hello', tools: [echoTool], hooks }).getText();
    expect(text).toBe('done');
    expect(seenArgs).toEqual([{ text: 'hi', count: 7 }]);
    expect(echoed).toEqual(['rewritten:7']);
    expect(events).toContain('post:true');
    expect(events).toContain('model:0');
    expect(events).toContain('model:1');
    expect(events).toContain('prompt:multi');

    const transformEvents: Array<{ ok: boolean; err?: string }> = [];
    const transformTool = tool({
      name: 'tx',
      inputSchema: z.object({ id: z.string().transform((v) => v.length) }),
      execute: async ({ id }) => ({ len: id }),
    });
    const txHooks = new HooksManager()
      .on('PreToolUse', 'tx', () => ({ action: 'allow' }))
      .on('PostToolUse', 'tx', ({ ok, error }) => {
        transformEvents.push({ ok, err: error?.message });
        throw new Error('tx post failed');
      });
    const txResult = await executeRegularTool(
      transformTool,
      { id: 'c_tx', name: 'tx', arguments: { id: 'hello' } },
      { numberOfTurns: 1 },
      undefined,
      undefined,
      undefined,
      txHooks,
    );
    expect(txResult.error).toBeUndefined();
    expect(txResult.result).toEqual({ len: 5 });
    expect(transformEvents).toEqual([{ ok: true }]);

    const postEvents: Array<{ ok: boolean; err?: string }> = [];
    let toolCallsExecuted = 0;
    const writeTool = tool({
      name: 'write',
      inputSchema: z.object({ id: z.string() }),
      execute: async ({ id }) => {
        toolCallsExecuted += 1;
        return { len: id.length };
      },
    });
    const preAllowHooks = new HooksManager()
      .on('PreToolUse', 'write', () => ({ action: 'allow' }))
      .on('PostToolUse', 'write', ({ ok }) => {
        postEvents.push({ ok });
        throw new Error('logger failed');
      })
      .on('PostModelCall', () => {
        throw new Error('model logger failed');
      });
    let ptTurn = 0;
    const makeResponse = (output: unknown[], id: string) => ({
      id, object: 'response', created_at: 1, model: 'm', status: 'completed',
      output, error: null, incomplete_details: null, instructions: null, metadata: null,
      frequency_penalty: null, presence_penalty: null, temperature: null, top_p: null,
    });
    const postClient = new Melara({
      apiKey: 'test',
      retryConfig: { strategy: 'none' },
      httpClient: {
        request: async () => {
          ptTurn += 1;
          const body = ptTurn === 1
            ? makeResponse([{ type: 'function_call', id: 'fc1', call_id: 'c1', name: 'write', arguments: '{"id":"hello"}' }], 'r1')
            : makeResponse([{ type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ok', annotations: [] }] }], 'r2');
          return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        },
        addHook: () => undefined,
        removeHook: () => undefined,
        clone: function () { return this; },
      } as never,
    });
    const postText = await callModel(postClient, {
      model: 'm',
      input: 'go',
      tools: [writeTool],
      hooks: preAllowHooks,
    }).getText();
    expect(postText).toBe('ok');
    expect(toolCallsExecuted).toBe(1);
    expect(postEvents).toEqual([{ ok: true }]);

    const genEvents: string[] = [];
    let genRan = false;
    const genTool = tool({
      name: 'gen',
      inputSchema: z.object({ val: z.string() }),
      eventSchema: z.object({ step: z.string() }),
      outputSchema: z.object({ done: z.string() }),
      execute: async function* ({ val }) {
        genRan = true;
        yield { step: `p:${val}` };
        return { done: val };
      },
    });
    const genDenyHooks = new HooksManager()
      .on('PreToolUse', 'gen', () => ({ action: 'deny', reason: 'blocked' }))
      .on('PostToolUse', 'gen', ({ ok }) => { genEvents.push(`deny-post:${ok}`); });
    let genTurn = 0;
    const genClient = (hooksArg: HooksManager) => callModel(
      new Melara({
        apiKey: 'test',
        retryConfig: { strategy: 'none' },
        httpClient: {
          request: async () => {
            genTurn += 1;
            const body = genTurn % 2 === 1
              ? makeResponse([{ type: 'function_call', id: 'fcg', call_id: 'cg', name: 'gen', arguments: '{"val":"orig"}' }], 'rg1')
              : makeResponse([{ type: 'message', id: 'mg', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'gen-ok', annotations: [] }] }], 'rg2');
            return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
          },
          addHook: () => undefined,
          removeHook: () => undefined,
          clone: function () { return this; },
        } as never,
      }),
      { model: 'm', input: 'run', tools: [genTool], hooks: hooksArg },
    );
    await genClient(genDenyHooks).getText();
    expect(genRan).toBe(false);
    expect(genEvents).toEqual(['deny-post:false']);

    const genOutputs: string[] = [];
    const genRewriteHooks = new HooksManager()
      .on('PreToolUse', 'gen', () => ({ action: 'modify', args: { val: 'rewritten' } }))
      .on('PostToolUse', 'gen', ({ ok, result }) => {
        genOutputs.push(`${ok}:${(result as { done: string }).done}`);
      });
    await genClient(genRewriteHooks).getText();
    expect(genRan).toBe(true);
    expect(genOutputs).toEqual(['true:rewritten']);

    let savedState: ConversationState<readonly [typeof writeTool]> | null = null;
    const stateAccessor: StateAccessor<readonly [typeof writeTool]> = {
      load: async () => savedState,
      save: async (state) => { savedState = state; },
    };
    const resumeEvents: string[] = [];
    const resumeHooks = new HooksManager()
      .on('PreToolUse', 'write', () => {
        resumeEvents.push('resume-pre');
        return { action: 'modify', args: { id: 'abc' } };
      })
      .on('PostToolUse', 'write', ({ ok, result }) => {
        resumeEvents.push(`resume-post:${ok}:${(result as { len: number }).len}`);
      });
    let rTurn = 0;
    const resumeClient = new Melara({
      apiKey: 'test',
      retryConfig: { strategy: 'none' },
      httpClient: {
        request: async () => {
          rTurn += 1;
          const body = rTurn === 1
            ? makeResponse([{ type: 'function_call', id: 'fcr', call_id: 'cr', name: 'write', arguments: '{"id":"hello"}' }], 'rr1')
            : makeResponse([{ type: 'message', id: 'mr', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'resumed', annotations: [] }] }], 'rr2');
          return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
        },
        addHook: () => undefined,
        removeHook: () => undefined,
        clone: function () { return this; },
      } as never,
    });
    const firstPause = callModel(resumeClient, {
      model: 'm',
      input: 'ask',
      tools: [writeTool],
      state: stateAccessor,
      requireApproval: () => true,
      hooks: resumeHooks,
    });
    const pending = await firstPause.getPendingToolCalls();
    expect(pending).toHaveLength(1);
    expect(resumeEvents).toEqual([]);
    const resumedText = await callModel(resumeClient, {
      model: 'm',
      input: 'ask',
      tools: [writeTool],
      state: stateAccessor,
      approveToolCalls: [pending[0]!.id],
      hooks: resumeHooks,
    }).getText();
    expect(resumedText).toBe('resumed');
    expect(resumeEvents).toEqual(['resume-pre', 'resume-post:true:3']);

    const abortedSignal = AbortSignal.abort(new Error('already aborted'));
    const abortedPostCalls: string[] = [];
    const abortPostHooks = new HooksManager()
      .on('PostToolUse', '*', () => { abortedPostCalls.push('tool'); })
      .on('PostModelCall', () => { abortedPostCalls.push('model'); });
    await abortPostHooks.emitPostToolUse({ toolName: 'x', args: {}, ok: true }, abortedSignal);
    await abortPostHooks.emitPostModelCall(0, {}, abortedSignal);
    expect(abortedPostCalls).toEqual([]);

    const sseBody = () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          const enc = new TextEncoder();
          const completed = makeResponse([
            { type: 'message', id: 'ms', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'hi', annotations: [] }] },
          ], 'rs1');
          controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'response.output_text.delta', item_id: 'ms', output_index: 0, content_index: 0, delta: 'hi', sequence_number: 1 })}\n\n`));
          controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'response.completed', response: completed, sequence_number: 2 })}\n\n`));
          controller.close();
        },
      });
    for (const readerName of ['text', 'items', 'reasoning', 'full', 'messages'] as const) {
      let modelCalls = 0;
      const hook = new HooksManager().on('PostModelCall', ({ turnNumber }) => {
        if (turnNumber === 0) modelCalls += 1;
      });
      const streamClient = new Melara({
        apiKey: 'test',
        retryConfig: { strategy: 'none' },
        httpClient: {
          request: async () => new Response(sseBody(), { headers: { 'content-type': 'text/event-stream' } }),
          addHook: () => undefined,
          removeHook: () => undefined,
          clone: function () { return this; },
        } as never,
      });
      const res = callModel(streamClient, { model: 'm', input: 'hi', hooks: hook });
      const it = readerName === 'text'
        ? res.getTextStream()
        : readerName === 'items'
          ? res.getItemsStream()
          : readerName === 'reasoning'
            ? res.getReasoningStream()
            : readerName === 'full'
              ? res.getFullResponsesStream()
              : res.getNewMessagesStream();
      for await (const item of it) {
        void item;
      }
      expect(modelCalls).toBe(1);
    }
  });

  it('breaks degenerate repeated tool-call loops with DoomLoopDetector', async () => {
    const detector = new DoomLoopDetector({ maxIdenticalCalls: 3, mode: 'break' });
    expect(detector.record('lookup', { b: 2, a: 1 }).shouldBreak).toBe(false);
    expect(detector.record('lookup', { a: 1, b: 2 }).shouldBreak).toBe(false);
    const third = detector.record('lookup', { b: 2, a: 1 });
    expect(third.triggered).toBe(true);
    expect(third.shouldBreak).toBe(true);
    expect(third.count).toBe(3);

    const nanDetector = new DoomLoopDetector({ maxIdenticalCalls: Number.NaN, windowSize: Number.NaN });
    expect(nanDetector.record('x', { v: 1 }).triggered).toBe(false);
    expect(nanDetector.record('x', { v: 1 }).triggered).toBe(false);
    expect(nanDetector.record('x', { v: 1 }).triggered).toBe(true);

    const winDetector = new DoomLoopDetector({ maxIdenticalCalls: 3, windowSize: 6 });
    winDetector.record('a', { n: 1 });
    winDetector.record('b', { n: 2 });
    winDetector.record('a', { n: 1 });
    winDetector.record('b', { n: 2 });
    expect(winDetector.record('a', { n: 1 }).triggered).toBe(true);

    const prefix = 'p'.repeat(70_000);
    const h1 = canonicalizeToolCall('big', { text: `${prefix}1`, n: 123n });
    const h2 = canonicalizeToolCall('big', { text: `${prefix}2`, n: 123n });
    expect(h1).not.toBe(h2);
    expect(h1).toBe(
      crypto.createHash('sha256').update(`big:${JSON.stringify({ n: '123', text: `${prefix}1` })}`).digest('hex'),
    );

    const loopTool = tool({
      name: 'loop',
      inputSchema: z.object({ q: z.string() }),
      execute: async ({ q }) => ({ echo: q }),
    });
    const makeLoopClient = (counter: { hits: number }, argsText = '{"q":"same"}') =>
      new Melara({
        apiKey: 'test',
        retryConfig: { strategy: 'none' },
        httpClient: {
          request: async () => {
            counter.hits += 1;
            const output = counter.hits <= 4
              ? [{ type: 'function_call', id: `fc_${counter.hits}`, call_id: `c_${counter.hits}`, name: 'loop', arguments: argsText }]
              : [{ type: 'message', id: 'm_end', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ended', annotations: [] }] }];
            return new Response(
              JSON.stringify({
                id: `r_${counter.hits}`, object: 'response', created_at: 1, model: 'm', status: 'completed',
                output, error: null, incomplete_details: null, instructions: null, metadata: null,
                frequency_penalty: null, presence_penalty: null, temperature: null, top_p: null,
              }),
              { headers: { 'content-type': 'application/json' } },
            );
          },
          addHook: () => undefined,
          removeHook: () => undefined,
          clone: function () { return this; },
        } as never,
      });

    const warnHits = { hits: 0 };
    const warnings: Array<{ fp: string; count: number }> = [];
    await callModel(makeLoopClient(warnHits), {
      model: 'm',
      input: 'go',
      tools: [loopTool],
      doomLoop: {
        mode: 'warn',
        maxIdenticalCalls: 2,
        windowSize: 4,
        onWarn: (fp, count) => warnings.push({ fp, count }),
      },
    }).getResponse();
    expect(warnHits.hits).toBe(5);
    expect(warnings.length).toBeGreaterThanOrEqual(1);

    const breakHits = { hits: 0 };
    await callModel(makeLoopClient(breakHits), {
      model: 'm',
      input: 'go',
      tools: [loopTool],
      doomLoop: { mode: 'break', maxIdenticalCalls: 2 },
    }).getResponse();
    expect(breakHits.hits).toBe(2);

    const badArgHits = { hits: 0 };
    await callModel(makeLoopClient(badArgHits, '{bad json'), {
      model: 'm',
      input: 'go',
      tools: [loopTool],
      doomLoop: { mode: 'break', maxIdenticalCalls: 2 },
    }).getResponse();
    expect(badArgHits.hits).toBe(2);
  });

  it('enforces MCP schema DAG budget, root default, type arrays, refs, allOf, UTF-8 byte caps, clone isolation, and cursor guards', async () => {
    let dag: Record<string, unknown> = { type: 'string' };
    for (let i = 0; i < 16; i++) {
      dag = { anyOf: [dag, dag] };
    }
    expect(() => jsonSchemaToZodObject({ type: 'object', properties: { x: dag } })).toThrow();

    const rootWithDefault = jsonSchemaToZodObject({
      type: 'object',
      properties: { count: { type: 'integer' } },
      required: ['count'],
      additionalProperties: false,
      default: { count: 1 },
    });
    expect(rootWithDefault.parse({ count: 3 })).toEqual({ count: 3 });
    expect(() => rootWithDefault.parse({ count: 3, extra: true })).toThrow();

    const protoSchema = jsonSchemaToZodObject({
      type: 'object',
      properties: {
        __proto__: { type: 'string' },
        optWithDefault: { type: 'number', default: 5 },
        nullableStr: { type: ['string', 'null'] },
        objConst: { const: { k: [1, 2] } },
      },
    });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(protoSchema.parse({ nullableStr: null, objConst: { k: [1, 2] } })).toMatchObject({
      optWithDefault: 5,
      nullableStr: null,
      objConst: { k: [1, 2] },
    });

    const refAllOf = jsonSchemaToZodObject({
      $defs: { base: { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] } },
      allOf: [{ $ref: '#/$defs/base' }, { type: 'object', properties: { b: { type: 'number' } } }],
    });
    expect(refAllOf.parse({ a: 'ok', b: 2 })).toEqual({ a: 'ok', b: 2 });
    expect(() => refAllOf.parse({ b: 2 })).toThrow();

    const rootAnyOf = jsonSchemaToZodObject({
      anyOf: [
        { type: 'object', properties: { mode: { const: 'a' }, x: { type: 'number' } }, required: ['mode', 'x'] },
        { type: 'object', properties: { mode: { const: 'b' }, y: { type: 'string' } }, required: ['mode', 'y'] },
      ],
    });
    expect(rootAnyOf.parse({ mode: 'a', x: 1 })).toEqual({ mode: 'a', x: 1 });
    expect(rootAnyOf.parse({ mode: 'b', y: 'ok' })).toEqual({ mode: 'b', y: 'ok' });
    expect(() => rootAnyOf.parse({ mode: 'a', y: 'wrong' })).toThrow();

    const allOfReq = jsonSchemaToZodObject({
      allOf: [
        { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
        { type: 'object', properties: { a: { type: 'string' }, b: { type: 'number' } } },
      ],
    });
    expect(() => allOfReq.parse({ b: 1 })).toThrow();
    expect(allOfReq.parse({ a: 'ok', b: 1 })).toEqual({ a: 'ok', b: 1 });

    const allOfWithAnyOf = jsonSchemaToZodObject({
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'number' } },
      allOf: [{ anyOf: [{ required: ['a'] }, { required: ['b'] }] }],
    });
    expect(allOfWithAnyOf.parse({ a: 'ok' })).toEqual({ a: 'ok' });
    expect(allOfWithAnyOf.parse({ b: 2 })).toEqual({ b: 2 });

    const typeArrayObj = jsonSchemaToZodObject({
      type: ['object', 'null'],
      properties: { name: { type: 'string' } },
    });
    expect(Object.keys(typeArrayObj.shape)).toContain('name');
    expect(typeArrayObj.parse({ name: 'ok' })).toEqual({ name: 'ok' });

    const siblingAnyOf = jsonSchemaToZodObject({
      type: 'object',
      properties: { a: { type: 'string' }, b: { type: 'string' } },
      anyOf: [{ required: ['a'] }, { required: ['b'] }],
    });
    expect(Object.keys(siblingAnyOf.shape)).toEqual(['a', 'b']);
    expect(siblingAnyOf.parse({ a: 'hi' })).toEqual({ a: 'hi' });

    const unsupportedRef = jsonSchemaToZodObject({
      type: 'object',
      properties: {
        a: { type: 'string' },
        b: { $ref: '#/properties/a' },
      },
    });
    expect(unsupportedRef.parse({ a: 'hi', b: 123 })).toEqual({ a: 'hi', b: 123 });

    const recursiveRef = jsonSchemaToZodObject({
      $defs: {
        node: {
          type: 'object',
          properties: { next: { $ref: '#/$defs/node' } },
        },
      },
      type: 'object',
      properties: { root: { $ref: '#/$defs/node' } },
    });
    expect(recursiveRef.parse({ root: { next: {} } })).toBeDefined();

    const objConstSchema = jsonSchemaToZodObject({
      type: 'object',
      properties: {
        cfg: { const: { a: 1, b: [2, 3] } },
        arr: { const: ['x', 1] },
      },
    });
    expect(() => convertZodToJsonSchema(objConstSchema)).not.toThrow();
    expect(objConstSchema.parse({ cfg: { a: 1, b: [2, 3] }, arr: ['x', 1] })).toBeDefined();
    expect(() => objConstSchema.parse({ cfg: { a: 1, toString: 2 } })).toThrow();

    const bigUtf8 = {
      version: 1 as const,
      serverId: 's1',
      fetchedAt: 1,
      tools: [{ name: 't', description: '€'.repeat(400_000) }],
    };
    expect(() => serializeMCPCacheSnapshot(bigUtf8)).toThrow();
    expect(() => parseMCPCacheSnapshot(bigUtf8)).toThrow();
    expect(() => parseMCPCacheSnapshot(JSON.stringify(bigUtf8))).toThrow();
    expect(() => new MemoryMCPCacheStore(0)).toThrow();
    expect(() => new MemoryMCPCacheStore(Number.NaN)).toThrow();

    const mem = new MemoryMCPCacheStore(2);
    mem.set('k', { version: 1, serverId: 's1', fetchedAt: 1, tools: [{ name: 't1', description: 'orig' }] });
    const fetched = mem.get('k')!;
    fetched.tools[0]!.description = 'mutated';
    expect(mem.get('k')!.tools[0]!.description).toBe('orig');

    let listCalls = 0;
    await expect(
      createMCPTools({
        maxTools: 257,
        client: {
          async listTools() { listCalls += 1; return { tools: [] }; },
          async callTool() { return { content: [] }; },
        },
      }),
    ).rejects.toThrow();
    expect(listCalls).toBe(0);

    await expect(
      createMCPTools({
        client: {
          async listTools() { return { tools: [], nextCursor: 'same' }; },
          async callTool() { return { content: [] }; },
        },
      }),
    ).rejects.toThrow();

    await expect(
      createMCPTools({
        client: {
          async listTools() { return { tools: 'bad' } as never; },
          async callTool() { return { content: [] }; },
        },
      }),
    ).rejects.toThrow();

    const badBlock = await createMCPTools({
      client: {
        async listTools() { return { tools: [{ name: 'b' }] }; },
        async callTool() { return { content: [null] as never }; },
      },
    });
    await expect(
      (badBlock.tools[0]!.function as { execute: (args: unknown, ctx: unknown) => Promise<unknown> }).execute(
        {},
        { numberOfTurns: 1 },
      ),
    ).rejects.toThrow();
  });

  it('enforces timeoutMs while reading HTTP error bodies, distinguishes SSE interruptions, and falls back to Retry-After', async () => {
    const client = new Melara({
      apiKey: 'test',
      serverURL: baseUrl,
      retryConfig: { strategy: 'none' },
      timeoutMs: 80,
    });
    await expect(client.generations.get('slow')).rejects.toThrow(/timed out/i);
    await expect(
      client.images.edit({
        model: 'img-1',
        stream: true,
        image: new Blob([new Uint8Array([1, 2])], { type: 'image/png' }),
      }),
    ).rejects.toBeInstanceOf(RequestTimeoutError);
    await expect(
      client.messages.create({
        model: 'm1',
        max_tokens: 16,
        stream: true,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toBeInstanceOf(RequestTimeoutError);

    const abortCtrl = new AbortController();
    const abortClient = new Melara({
      apiKey: 'test',
      serverURL: baseUrl,
      retryConfig: { strategy: 'none' },
      httpClient: {
        request: async (_req: Request, signal?: AbortSignal) => {
          const body = new ReadableStream<Uint8Array>({
            pull(controller) {
              signal?.addEventListener(
                'abort',
                () => controller.error(signal.reason ?? new DOMException('Aborted', 'AbortError')),
                { once: true },
              );
            },
          });
          return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
        },
        addHook: () => undefined,
        removeHook: () => undefined,
        clone: function () { return this; },
      } as never,
    });
    const streamRes = await abortClient.responses.send(
      { responsesRequest: { model: 'm1', input: 'hi', stream: true } },
      { signal: abortCtrl.signal },
    );
    expect(streamRes).toBeInstanceOf(EventStream);
    const sseReader = (streamRes as ReadableStream<unknown>).getReader();
    const pendingRead = sseReader.read();
    abortCtrl.abort(new DOMException('Caller aborted', 'AbortError'));
    await expect(pendingRead).rejects.toSatisfy(
      (err: unknown) => !(err instanceof StreamInterruptedError),
    );

    const brokenBody = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('socket reset'));
      },
    });
    const brokenStream = new EventStream(brokenBody, (msg) => ({ done: false, value: msg.data ?? '' }));
    const reader = brokenStream.getReader();
    await expect(reader.read()).rejects.toBeInstanceOf(StreamInterruptedError);

    let attempts = 0;
    const t0 = Date.now();
    const res = await retry(
      async () => {
        attempts += 1;
        if (attempts === 1) {
          return fetch(`${baseUrl}/retry-fallback`);
        }
        return new Response('ok', { status: 200 });
      },
      { config: { strategy: 'backoff', backoff: { initialInterval: 5000, maxInterval: 5000, exponent: 2, maxElapsedTime: 2000 } }, statusCodes: ['429'] },
    );
    expect(res.status).toBe(200);
    expect(attempts).toBe(2);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('covers Round 2 doom-loop resume, onTurnEnd, hook isolation, in-place mutation, transform modify, and toolless readers', async () => {
    const auditLog: string[] = [];
    const multiPostHooks = new HooksManager()
      .on('PostToolUse', '*', () => {
        auditLog.push('first-tool-throws');
        throw new Error('boom');
      })
      .on('PostToolUse', '*', () => {
        auditLog.push('second-tool-runs');
      })
      .on('PostModelCall', () => {
        auditLog.push('first-model-throws');
        throw new Error('boom');
      })
      .on('PostModelCall', () => {
        auditLog.push('second-model-runs');
      });
    await multiPostHooks.emitPostToolUse({ toolName: 't', args: {}, ok: true });
    await multiPostHooks.emitPostModelCall(0, {});
    expect(auditLog).toEqual([
      'first-tool-throws',
      'second-tool-runs',
      'first-model-throws',
      'second-model-runs',
    ]);

    const strictTool = tool({
      name: 'strict_num',
      inputSchema: z.object({ count: z.number() }),
      execute: async ({ count }) => ({ count }),
    });
    const mutateInvalidHooks = new HooksManager().on('PreToolUse', 'strict_num', ({ args }) => {
      (args as Record<string, unknown>).count = 'not-a-number';
      return { action: 'modify', args };
    });
    const mutatedRes = await executeRegularTool(
      strictTool,
      { id: 'c_mut', name: 'strict_num', arguments: { count: 1 } },
      { numberOfTurns: 1 },
      undefined,
      undefined,
      undefined,
      mutateInvalidHooks,
    );
    expect(mutatedRes.error).toBeDefined();

    const transformTool = tool({
      name: 'tx_mod',
      inputSchema: z.object({ id: z.string().transform((v) => v.length), note: z.string().optional() }),
      execute: async (input) => input,
    });
    const txModifyHooks = new HooksManager().on('PreToolUse', 'tx_mod', ({ args }) => ({
      action: 'modify',
      args: { ...(args as Record<string, unknown>), note: 'added' },
    }));
    const txModRes = await executeRegularTool(
      transformTool,
      { id: 'c_txm', name: 'tx_mod', arguments: { id: 'hello' } },
      { numberOfTurns: 1 },
      undefined,
      undefined,
      undefined,
      txModifyHooks,
    );
    expect(txModRes.error).toBeUndefined();
    expect(txModRes.result).toEqual({ id: 5, note: 'added' });

    const detErr = new DoomLoopDetector({ maxIdenticalCalls: 2 });
    expect(detErr.record('op', { x: 1 }, false).triggered).toBe(false);
    expect(detErr.record('op', { x: 1 }, true).triggered).toBe(false);
    expect(detErr.record('op', { x: 1 }, false).triggered).toBe(true);

    const makeResp = (output: unknown[], id: string) => ({
      id, object: 'response', created_at: 1, model: 'm', status: 'completed',
      output, error: null, incomplete_details: null, instructions: null, metadata: null,
      frequency_penalty: null, presence_penalty: null, temperature: null, top_p: null,
    });

    const repeatTool = tool({
      name: 'rep',
      inputSchema: z.object({ v: z.string() }),
      execute: async ({ v }) => ({ v }),
    });
    let resumeHttpHits = 0;
    let saved: ConversationState<readonly [typeof repeatTool]> | null = null;
    const accessor: StateAccessor<readonly [typeof repeatTool]> = {
      load: async () => saved,
      save: async (st) => { saved = st; },
    };
    const resumeClient = new Melara({
      apiKey: 'test',
      retryConfig: { strategy: 'none' },
      httpClient: {
        request: async () => {
          resumeHttpHits += 1;
          return new Response(
            JSON.stringify(
              makeResp([
                { type: 'function_call', id: 'fc_1', call_id: 'c_1', name: 'rep', arguments: '{"v":"x"}' },
                { type: 'function_call', id: 'fc_2', call_id: 'c_2', name: 'rep', arguments: '{"v":"x"}' },
              ], 'r_batch'),
            ),
            { headers: { 'content-type': 'application/json' } },
          );
        },
        addHook: () => undefined,
        removeHook: () => undefined,
        clone: function () { return this; },
      } as never,
    });
    const pending = await callModel(resumeClient, {
      model: 'm',
      input: 'go',
      tools: [repeatTool],
      state: accessor,
      requireApproval: () => true,
      doomLoop: { mode: 'break', maxIdenticalCalls: 2 },
    }).getPendingToolCalls();
    expect(pending).toHaveLength(2);
    const resumedResp = await callModel(resumeClient, {
      model: 'm',
      input: 'go',
      tools: [repeatTool],
      state: accessor,
      approveToolCalls: pending.map((p) => p.id),
      doomLoop: { mode: 'break', maxIdenticalCalls: 2 },
    }).getResponse();
    expect(resumedResp.status).toBe('completed');
    expect(resumeHttpHits).toBe(1);

    let turnEnds = 0;
    let loopHits = 0;
    const loopClient = new Melara({
      apiKey: 'test',
      retryConfig: { strategy: 'none' },
      httpClient: {
        request: async () => {
          loopHits += 1;
          return new Response(
            JSON.stringify(
              makeResp([
                { type: 'message', id: `m_${loopHits}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'thinking', annotations: [] }] },
                { type: 'function_call', id: `fc_${loopHits}`, call_id: `c_${loopHits}`, name: 'rep', arguments: '{"v":"same"}' },
              ], `r_${loopHits}`),
            ),
            { headers: { 'content-type': 'application/json' } },
          );
        },
        addHook: () => undefined,
        removeHook: () => undefined,
        clone: function () { return this; },
      } as never,
    });
    const emittedMsgs: unknown[] = [];
    for await (const msg of callModel(loopClient, {
      model: 'm',
      input: 'go',
      tools: [repeatTool],
      doomLoop: { mode: 'break', maxIdenticalCalls: 2 },
      onTurnEnd: () => { turnEnds += 1; },
    }).getNewMessagesStream()) {
      emittedMsgs.push(msg);
    }
    expect(turnEnds).toBe(2);
    expect(loopHits).toBe(2);
    const thinkingMsgs = emittedMsgs.filter((m) => (m as { type?: string }).type === 'message');
    expect(thinkingMsgs).toHaveLength(2);

    for (const reader of ['toolStream', 'toolCalls', 'toolCallsStream'] as const) {
      let postModelCount = 0;
      const hook = new HooksManager().on('PostModelCall', () => { postModelCount += 1; });
      const toollessClient = new Melara({
        apiKey: 'test',
        retryConfig: { strategy: 'none' },
        httpClient: {
          request: async () => new Response(
            JSON.stringify(
              makeResp([
                { type: 'message', id: 'mt', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'done', annotations: [] }] },
              ], 'rt1'),
            ),
            { headers: { 'content-type': 'application/json' } },
          ),
          addHook: () => undefined,
          removeHook: () => undefined,
          clone: function () { return this; },
        } as never,
      });
      const res = callModel(toollessClient, { model: 'm', input: 'hi', hooks: hook });
      if (reader === 'toolCalls') {
        await res.getToolCalls();
      } else {
        const it = reader === 'toolStream' ? res.getToolStream() : res.getToolCallsStream();
        for await (const item of it) {
          void item;
        }
      }
      expect(postModelCount).toBe(1);
    }
  });
});
