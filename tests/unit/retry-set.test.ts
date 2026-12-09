import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as sdk from '../../src/index.js';
import { HTTPClient } from '../../src/lib/http.js';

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

const LIST = { object: 'list', data: [] };

function clientAnswering(fetcher: () => Promise<Response>, options: Record<string, unknown> = {}) {
  return new Client({
    apiKey: 'PLACEHOLDER', serverURL: 'https://gateway.invalid/v1', httpClient: new HTTPClient({ fetcher }), ...options,
  });
}

function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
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

function refused(code: string) {
  return new TypeError('fetch failed', { cause: { code } });
}

describe('the retry set', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it.each(Object.keys(OPERATIONS))('%s asks for a model that is not found exactly once', async name => {
    let calls = 0;
    const outcome = await settle(OPERATIONS[name]!(clientAnswering(async () => {
      calls += 1;
      return answer(404, { error: { message: 'not found', code: 'model_not_found' } });
    })));
    expect(outcome.error).toBeDefined();
    expect(calls).toBe(1);
  });

  it.each([400, 401, 402, 403, 408, 409, 413, 422, 501, 504, 524])('sends a %i once', async status => {
    let calls = 0;
    const outcome = await settle(clientAnswering(async () => {
      calls += 1;
      return answer(status, { error: { message: 'no', code: status } });
    }).models.list());
    expect(outcome.error).toBeDefined();
    expect(calls).toBe(1);
  });

  it.each([429, 500, 502, 503])('retries a %i inside ten seconds', async status => {
    const sentAfterMs: number[] = [];
    const started = Date.now();
    await settle(clientAnswering(async () => {
      sentAfterMs.push(Date.now() - started);
      return answer(status, { error: { message: 'busy', code: status } });
    }).models.list());
    expect(sentAfterMs.length).toBeGreaterThan(1);
    expect(sentAfterMs.at(-1)).toBeLessThanOrEqual(10000);
  });

  it.each([['retry-after', '6'], ['retry-after-ms', '6000']])('waits the %s a rate limit asks for, not less', async (header, value) => {
    const sentAfterMs: number[] = [];
    const started = Date.now();
    const outcome = await settle(clientAnswering(async () => {
      sentAfterMs.push(Date.now() - started);
      return sentAfterMs.length === 1
        ? answer(429, { error: { message: 'slow down', code: 'rate_limit_exceeded' } }, { [header]: value })
        : answer(200, LIST);
    }).models.list());
    expect(outcome.error).toBeUndefined();
    expect(sentAfterMs).toEqual([0, 6000]);
  });

  it.each([429, 503])('sends a %i once when the wait it asks for does not fit in the window', async status => {
    let calls = 0;
    const outcome = await settle(clientAnswering(async () => {
      calls += 1;
      return answer(status, { error: { message: 'come back tomorrow', code: 'daily_limit_exceeded' } }, { 'retry-after': '3600' });
    }).models.list());
    expect(outcome.error).toBeDefined();
    expect(calls).toBe(1);
  });

  it.each([
    { detail: { error: { code: 'invalid_response' } } },
    { error: { message: 'bad image', code: 'invalid_response' } },
    { error: { message: "502: {'error': {'code': 'invalid_response'}}", type: 'internal_server_error', param: null, code: '502' } },
  ])('does not ask again for an image answer that was already billed (%j)', async body => {
    let calls = 0;
    const outcome = await settle(OPERATIONS['images.generate']!(clientAnswering(async () => {
      calls += 1;
      return answer(502, body);
    })));
    expect(outcome.error).toBeDefined();
    expect(calls).toBe(1);
  });

  it('still retries another bad gateway', async () => {
    let calls = 0;
    const outcome = await settle(clientAnswering(async () => {
      calls += 1;
      return calls === 1 ? answer(502, { error: { message: 'upstream', code: 'provider_unavailable' } }) : answer(200, LIST);
    }).models.list());
    expect(outcome.error).toBeUndefined();
    expect(calls).toBe(2);
  });

  it.each(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'])(
    'tries again when the connect never got through (%s)', async code => {
      let calls = 0;
      const outcome = await settle(clientAnswering(async () => {
        calls += 1;
        if (calls === 1) throw refused(code);
        return answer(200, LIST);
      }).models.list());
      expect(outcome.error).toBeUndefined();
      expect(calls).toBe(2);
    });

  it('reads a refused connect inside an AggregateError', async () => {
    let calls = 0;
    const outcome = await settle(clientAnswering(async () => {
      calls += 1;
      if (calls === 1) {
        const both = new AggregateError([{ code: 'ECONNREFUSED' }, { code: 'ECONNREFUSED' }]);
        throw new TypeError('fetch failed', { cause: both });
      }
      return answer(200, LIST);
    }).models.list());
    expect(outcome.error).toBeUndefined();
    expect(calls).toBe(2);
  });

  it('tries a refused connect again when a caller backoff leaves the connect flag out', async () => {
    let calls = 0;
    const outcome = await settle(clientAnswering(async () => {
      calls += 1;
      if (calls === 1) throw refused('ECONNREFUSED');
      return answer(200, LIST);
    }, { retryConfig: { strategy: 'backoff' } }).models.list());
    expect(outcome.error).toBeUndefined();
    expect(calls).toBe(2);
  });

  it('gives up a connect that keeps failing inside ten seconds', async () => {
    const sentAfterMs: number[] = [];
    const started = Date.now();
    const outcome = await settle(clientAnswering(async () => {
      sentAfterMs.push(Date.now() - started);
      throw refused('ECONNREFUSED');
    }).models.list());
    expect(outcome.error).toBeDefined();
    expect(sentAfterMs.length).toBeGreaterThan(1);
    expect(outcome.settledAfterMs).toBeLessThanOrEqual(10000);
  });

  it.each([
    ['a reset after sending', () => refused('ECONNRESET')],
    ['a socket closed mid-reply', () => refused('UND_ERR_SOCKET')],
    ['a browser fetch failure', () => new TypeError('Failed to fetch')],
    ['a timeout', () => Object.assign(new Error('timed out'), { name: 'TimeoutError' })],
  ])('never sends again after %s, whatever the caller config says', async (_label, failure) => {
    let calls = 0;
    const patient = {
      strategy: 'backoff', retryConnectionErrors: true,
      backoff: { initialInterval: 100, maxInterval: 100, exponent: 1, maxElapsedTime: 1000 },
    };
    const outcome = await settle(clientAnswering(async () => {
      calls += 1;
      throw failure();
    }, { retryConfig: patient }).models.list());
    expect(outcome.error).toBeDefined();
    expect(calls).toBe(1);
  });

  it('lets a caller list of statuses still win', async () => {
    let calls = 0;
    await settle(clientAnswering(async () => {
      calls += 1;
      return answer(404, { error: { message: 'no', code: 404 } });
    }).models.list(undefined, { retryCodes: ['404'] }));
    expect(calls).toBeGreaterThan(1);
  });

  it('keeps no 5XX retry list in any operation', () => {
    const folder = new URL('../../src/funcs/', import.meta.url);
    const offenders = readdirSync(folder).filter(file => readFileSync(new URL(file, folder), 'utf8').includes('retryCodes || ["5XX"]'));
    expect(offenders).toEqual([]);
  });
});
