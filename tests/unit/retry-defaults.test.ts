import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as sdk from '../../src/index.js';
import { HTTPClient } from '../../src/lib/http.js';
import { defaultRetryConfig } from '../../src/lib/retries.js';

const Client = sdk.Melara;
type Operation = (client: InstanceType<typeof Client>) => Promise<unknown>;

const OPERATIONS: Record<string, Operation> = {
  'chat.send': client => client.chat.send({
    chatRequest: { model: 'maker/model', messages: [{ role: 'user', content: 'hello' }] },
  }),
  'responses.send': client => client.responses.send({ responsesRequest: { model: 'maker/model', input: 'hello' } }),
  'embeddings.generate': client => client.embeddings.generate({ requestBody: { model: 'maker/model', input: 'hello' } }),
  'images.generate': client => client.images.generate({
    imageGenerationRequest: { model: 'maker/model', prompt: 'a red circle' },
  }),
  'tts.createSpeech': client => client.tts.createSpeech({
    speechRequest: { model: 'maker/model', input: 'hello', voice: 'voice' },
  }),
  'stt.createTranscriptionMultipart': client => client.stt.createTranscriptionMultipart({
    requestBody: { model: 'maker/model', file: { fileName: 'say.mp3', content: new Uint8Array([1, 2, 3]) } },
  }),
  'models.list': client => client.models.list(),
  'search.create': client => client.search.create({ query: 'hello' }),
};

function clientAnswering(fetcher: () => Promise<Response>, options: Record<string, unknown> = {}) {
  return new Client({
    apiKey: 'test', serverURL: 'https://gateway.invalid/v1', httpClient: new HTTPClient({ fetcher }), ...options,
  });
}

async function settle(run: Promise<unknown>) {
  const outcome: { error?: unknown; settledAfterMs?: number } = {};
  const started = Date.now();
  const watched = run.then(
    () => { outcome.settledAfterMs = Date.now() - started; },
    (error: unknown) => { outcome.error = error; outcome.settledAfterMs = Date.now() - started; },
  );
  await vi.advanceTimersByTimeAsync(2 * 3600 * 1000);
  await watched;
  return outcome;
}

function everyWaitEndsLate(lateMs: number) {
  const onTime = globalThis.setTimeout;
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(
    ((run: () => void, ms?: number) => onTime(run, (ms ?? 0) + lateMs)) as unknown as typeof setTimeout,
  );
}

describe('default retries', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it.each(Object.keys(OPERATIONS))('%s is not sent again after the connection fails', async name => {
    let calls = 0;
    const outcome = await settle(OPERATIONS[name]!(clientAnswering(async () => {
      calls += 1;
      throw new TypeError('fetch failed');
    })));
    expect(outcome.error).toBeDefined();
    expect(calls).toBe(1);
  });

  it.each(Object.keys(OPERATIONS))('%s retries a server error for ten seconds at most', async name => {
    const sentAfterMs: number[] = [];
    const started = Date.now();
    const outcome = await settle(OPERATIONS[name]!(clientAnswering(async () => {
      sentAfterMs.push(Date.now() - started);
      return new Response(JSON.stringify({ error: { message: 'unavailable', code: 503 } }), {
        status: 503, headers: { 'Content-Type': 'application/json' },
      });
    })));
    expect(outcome.error).toBeDefined();
    expect(sentAfterMs.length).toBeGreaterThanOrEqual(2);
    expect(sentAfterMs.length).toBeLessThanOrEqual(6);
    expect(sentAfterMs.at(-1)).toBeLessThanOrEqual(10000);
    expect(outcome.settledAfterMs).toBeLessThanOrEqual(10000);
  });

  it.each(['retry-after', 'retry-after-ms'])('does not let a long %s header stretch the window', async header => {
    const sentAfterMs: number[] = [];
    const started = Date.now();
    const asked = header === 'retry-after' ? '3600' : '3600000';
    const outcome = await settle(clientAnswering(async () => {
      sentAfterMs.push(Date.now() - started);
      return new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json', [header]: asked } });
    }).models.list());
    expect(outcome.error).toBeDefined();
    expect(sentAfterMs).toEqual([0]);
  });

  it('hands each call its own default, so a hook that edits one cannot change the next', () => {
    const first = defaultRetryConfig();
    if (first.strategy === 'backoff') {
      first.retryConnectionErrors = true;
      if (first.backoff) first.backoff.maxElapsedTime = 3600000;
    }
    expect(defaultRetryConfig()).toEqual({
      strategy: 'backoff', retryConnectionErrors: true,
      backoff: { initialInterval: 500, maxInterval: 4000, exponent: 2, maxElapsedTime: 10000 },
    });
  });

  it('answers when a server error clears on the retry', async () => {
    let calls = 0;
    const run = clientAnswering(async () => {
      calls += 1;
      const body = calls === 1 ? { error: { message: 'bad gateway', code: 502 } } : { object: 'list', data: [] };
      return new Response(JSON.stringify(body), { status: calls === 1 ? 502 : 200, headers: { 'Content-Type': 'application/json' } });
    }).models.list();
    const outcome = await settle(run);
    expect(outcome.error).toBeUndefined();
    expect(calls).toBe(2);
  });

  it('lets a caller turn retries off', async () => {
    let calls = 0;
    const outcome = await settle(clientAnswering(async () => {
      calls += 1;
      return new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json' } });
    }, { retryConfig: { strategy: 'none' } }).models.list());
    expect(outcome.error).toBeDefined();
    expect(calls).toBe(1);
  });

  it('lets a caller still ask for connection failures to be retried', async () => {
    let calls = 0;
    const patient = {
      strategy: 'backoff', retryConnectionErrors: true,
      backoff: { initialInterval: 100, maxInterval: 100, exponent: 1, maxElapsedTime: 1000 },
    };
    await settle(clientAnswering(async () => {
      calls += 1;
      throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    }, { retryConfig: patient }).models.list());
    expect(calls).toBeGreaterThan(1);
  });

  it('bounds a backoff a caller asks for without limits of their own', async () => {
    let calls = 0;
    const outcome = await settle(clientAnswering(async () => {
      calls += 1;
      return new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json' } });
    }, { retryConfig: { strategy: 'backoff' } }).models.list());
    expect(calls).toBeLessThanOrEqual(6);
    expect(outcome.settledAfterMs).toBeLessThanOrEqual(10000);
  });

  it('sends nothing more when a wait that ends late passes the ten seconds', async () => {
    const sentAfterMs: number[] = [];
    const started = Date.now();
    everyWaitEndsLate(1200);
    const outcome = await settle(clientAnswering(async () => {
      sentAfterMs.push(Date.now() - started);
      return new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json', 'retry-after': '4' } });
    }).models.list());
    expect(outcome.error).toBeDefined();
    expect(sentAfterMs).toEqual([0, 5200]);
  });

  it('gives up a retried connection failure when a late wait passes the limit the caller set', async () => {
    let calls = 0;
    const patient = {
      strategy: 'backoff', retryConnectionErrors: true,
      backoff: { initialInterval: 100, maxInterval: 100, exponent: 1, maxElapsedTime: 1000 },
    };
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    everyWaitEndsLate(500);
    const outcome = await settle(clientAnswering(async () => {
      calls += 1;
      throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    }, { retryConfig: patient }).models.list());
    expect(outcome.error).toBeDefined();
    expect(calls).toBe(2);
  });

  it('keeps no hour-long retry default in any operation', () => {
    const folder = new URL('../../src/funcs/', import.meta.url);
    const offenders = readdirSync(folder).filter(file => readFileSync(new URL(file, folder), 'utf8').includes('3600000'));
    expect(offenders).toEqual([]);
  });
});
