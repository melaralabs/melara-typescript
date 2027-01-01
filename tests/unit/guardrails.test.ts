import { describe, expect, it } from 'vitest';
import { type GuardrailFields, HTTPClient, Melara } from '../../src/index.js';

type Sent = { method: string; url: string; body: unknown; auth: string | null };

function client(
  status = 200,
  answer: unknown = {},
  retryConfig: ConstructorParameters<typeof Melara>[0] extends infer O
    ? O extends { retryConfig?: infer R } ? R : never
    : never = { strategy: 'none' },
  debugLogger?: { log: (...values: unknown[]) => void; group: (...values: unknown[]) => void; groupEnd: () => void },
) {
  const sent: Sent[] = [];
  const httpClient = new HTTPClient({
    fetcher: async (input) => {
      const request = input as Request;
      const text = await request.text();
      sent.push({
        method: request.method,
        url: request.url,
        body: text ? JSON.parse(text) : undefined,
        auth: request.headers.get('authorization'),
      });
      return new Response(JSON.stringify(answer), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  const sdk = new Melara({
    apiKey: 'management',
    serverURL: 'https://gateway.example/v1',
    httpClient,
    retryConfig,
    ...(debugLogger ? { debugLogger } : {}),
  });
  return { sdk, sent };
}

const base = 'https://gateway.example/account/workspaces/w1/guardrails';
const named = { workspaceId: 'w1', guardrailId: 'g1' };

describe('guardrail management', () => {
  it.each<[string, (sdk: Melara) => Promise<unknown>, string, string, unknown]>([
    ['list', (s) => s.guardrails.list({ workspaceId: 'w1' }), 'GET', base, undefined],
    [
      'create',
      (s) =>
        s.guardrails.create({
          workspaceId: 'w1',
          name: 'strict-pii',
          requireZdr: true,
          requireVerifiedZdr: true,
          allowSafetyRetention: false,
          budget: { limitCredits: '5', resetInterval: 'daily' },
        }),
      'POST',
      base,
      {
        name: 'strict-pii',
        require_zdr: true,
        require_verified_zdr: true,
        allow_safety_retention: false,
        budget: { limit_credits: '5', reset_interval: 'daily' },
      },
    ],
    ['catalog', (s) => s.guardrails.catalog({ workspaceId: 'w1' }), 'GET', `${base}/catalog`, undefined],
    ['get', (s) => s.guardrails.get(named), 'GET', `${base}/g1`, undefined],
    [
      'update',
      (s) => s.guardrails.update({ ...named, allowedModels: null, expectedRevision: 3 }),
      'PATCH',
      `${base}/g1`,
      { allowed_models: null, expected_revision: 3 },
    ],
    ['delete', (s) => s.guardrails.delete(named), 'DELETE', `${base}/g1`, undefined],
    [
      'setAssignments',
      (s) => s.guardrails.setAssignments({ ...named, keyIds: ['k'] }),
      'PATCH',
      `${base}/g1/assignments`,
      { key_ids: ['k'] },
    ],
    [
      'addPattern',
      (s) => s.guardrails.addPattern({ ...named, name: 'n', pattern: 'p', action: 'block' }),
      'POST',
      `${base}/g1/patterns`,
      { name: 'n', pattern: 'p', action: 'block' },
    ],
    [
      'removePattern',
      (s) => s.guardrails.removePattern({ ...named, patternId: 'p1' }),
      'DELETE',
      `${base}/g1/patterns/p1`,
      undefined,
    ],
    ['test', (s) => s.guardrails.test({ ...named, text: 'hi' }), 'POST', `${base}/g1/test`, { text: 'hi' }],
  ])('%s', async (_, call, method, url, body) => {
    const { sdk, sent } = client();
    await call(sdk);
    expect(sent).toStrictEqual([{ method, url, body, auth: 'Bearer management' }]);
  });

  it('names answer fields the way the SDK does', async () => {
    const { sdk } = client(200, {
      guardrails: [{
        id: 'default',
        is_default: true,
        require_zdr: false,
        require_verified_zdr: true,
        allow_safety_retention: false,
        key_ids: [],
      }],
      totalCount: 1,
    });
    expect(await sdk.guardrails.list({ workspaceId: 'w1' })).toStrictEqual({
      guardrails: [{
        id: 'default',
        isDefault: true,
        requireZdr: false,
        requireVerifiedZdr: true,
        allowSafetyRetention: false,
        keyIds: [],
      }],
      totalCount: 1,
    });
  });

  const guards: GuardrailFields = {
    deleteGuard: { action: 'block', remoteFolders: ['~/ci'], shellTools: ['run_script'] },
    commentGuard: {
      action: 'refuse',
      maxLines: 2,
      maxLineChars: 100,
      minComplexity: 3,
      writeTools: ['save_source'],
      editTools: ['change_lines'],
      patchTools: ['apply_diff'],
    },
    shellTools: ['run_script'],
  };
  const wire = {
    delete_guard: { action: 'block', remote_folders: ['~/ci'], shell_tools: ['run_script'] },
    comment_guard: {
      action: 'refuse',
      max_lines: 2,
      max_line_chars: 100,
      min_complexity: 3,
      write_tools: ['save_source'],
      edit_tools: ['change_lines'],
      patch_tools: ['apply_diff'],
    },
    shell_tools: ['run_script'],
  };

  it('sends and reads the tool guard settings', async () => {
    const { sdk, sent } = client(200, { id: 'g1', ...wire });
    const saved = await sdk.guardrails.update({ ...named, ...guards });
    expect(sent[0]?.body).toStrictEqual(wire);
    expect(saved).toStrictEqual({ id: 'g1', ...guards });
    expect(saved.commentGuard?.maxLines).toBe(2);
  });

  it('turns a tool guard off with null', async () => {
    const { sdk, sent } = client();
    await sdk.guardrails.update({ ...named, deleteGuard: null, commentGuard: null, shellTools: [] });
    expect(sent[0]?.body).toStrictEqual({ delete_guard: null, comment_guard: null, shell_tools: [] });
  });

  it('throws the typed SDK error with the answer body', async () => {
    const { sdk } = client(403, { error: { code: 'management_key_not_allowed' } });
    await expect(sdk.guardrails.get(named)).rejects.toMatchObject({
      name: 'ForbiddenResponseError',
      statusCode: 403,
      body: expect.stringContaining('management_key_not_allowed'),
    });
  });

  it.each(['', '.', '..', '../x', 'g1/patterns/p1', 'a%2Fb', 'a?b', 'a b'])(
    'refuses the id %j before sending',
    async (id) => {
      const { sdk, sent } = client();
      await expect(sdk.guardrails.get({ workspaceId: id, guardrailId: 'g1' })).rejects.toThrow();
      await expect(sdk.guardrails.delete({ workspaceId: 'w1', guardrailId: id })).rejects.toThrow();
      expect(sent).toStrictEqual([]);
    },
  );

  it.each([Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses %s instead of sending it as null',
    async (value) => {
      const { sdk, sent } = client();
      await expect(
        sdk.guardrails.update({ ...named, budget: value as unknown as null }),
      ).rejects.toThrow();
      expect(sent).toStrictEqual([]);
    },
  );

  it.each<[string, (sdk: Melara) => Promise<unknown>, number]>([
    ['create', (s) => s.guardrails.create({ workspaceId: 'w1', name: 'n' }), 1],
    ['addPattern', (s) => s.guardrails.addPattern({ ...named, name: 'n', pattern: 'p', action: 'block' }), 1],
    ['get', (s) => s.guardrails.get(named), 2],
  ])('does not replay a write after a 502: %s', async (_, call, atLeast) => {
    const { sdk, sent } = client(502, {}, {
      strategy: 'backoff',
      backoff: { initialInterval: 1, maxInterval: 2, exponent: 1, maxElapsedTime: 40 },
    });
    await expect(call(sdk)).rejects.toThrow();
    if (atLeast === 1) {
      expect(sent).toHaveLength(1);
    } else {
      expect(sent.length).toBeGreaterThanOrEqual(atLeast);
    }
  });

  it('keeps the key out of the debug log', async () => {
    const lines: unknown[] = [];
    const record = (...values: unknown[]) => void lines.push(...values);
    const { sdk } = client(200, {}, { strategy: 'none' }, { log: record, group: record, groupEnd: () => {} });
    await sdk.guardrails.list({ workspaceId: 'w1' });
    expect(lines.join('\n')).toContain('authorization: [secure]');
    expect(lines.join('\n')).not.toContain('Bearer management');
  });
});

describe('guardrails named on one request', () => {
  const guardrails = ['strict-pii'];

  it.each<[string, (sdk: Melara) => Promise<unknown>]>([
    ['chat', (s) => s.chat.send({ chatRequest: { model: 'm', messages: [], guardrails } })],
    ['responses', (s) => s.responses.send({ responsesRequest: { model: 'm', input: 'hi', guardrails } })],
    ['embeddings', (s) => s.embeddings.generate({ requestBody: { model: 'm', input: 'hi', guardrails } })],
    ['images', (s) => s.images.generate({ imageGenerationRequest: { model: 'm', prompt: 'a', guardrails } })],
    ['speech', (s) => s.tts.createSpeech({ speechRequest: { model: 'm', input: 'a', voice: 'v', guardrails } })],
  ])('are sent with %s', async (_, call) => {
    const { sdk, sent } = client(400, { error: { code: 'x', message: 'y' } });
    await call(sdk).catch(() => {});
    expect(sent[0]?.body).toMatchObject({ guardrails });
  });

  it('are sent by callModel', async () => {
    const { sdk, sent } = client(400, { error: { code: 'x', message: 'y' } });
    await sdk.callModel({ model: 'm', input: 'hi', guardrails }).getText().catch(() => {});
    expect(sent[0]?.body).toMatchObject({ guardrails });
  });
});

describe('transcription upload', () => {
  async function uploaded(extra: { guardrails?: string[]; keyterms?: string[]; timestampGranularities?: Array<'word' | 'segment'> }) {
    const forms: FormData[] = [];
    const httpClient = new HTTPClient({
      fetcher: async (input) => {
        forms.push(await (input as Request).formData());
        return new Response('{"error":{"message":"no","code":400}}', {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    const sdk = new Melara({ apiKey: 'inference', serverURL: 'https://gateway.example/v1', httpClient, retryConfig: { strategy: 'none' } });
    await expect(
      sdk.stt.createTranscriptionMultipart({
        requestBody: { model: 'm', file: { fileName: 'a.wav', content: new Uint8Array([1]) }, ...extra },
      }),
    ).rejects.toThrow();
    return forms[0]!;
  }

  it('sends one part per guardrail name', async () => {
    const form = await uploaded({ guardrails: ['strict-pii', 'no-keys'] });
    expect(form.getAll('guardrails[]')).toEqual(['strict-pii', 'no-keys']);
    expect(form.has('guardrails')).toBe(false);
  });

  it('sends nothing without names', async () => {
    expect((await uploaded({})).has('guardrails[]')).toBe(false);
  });

  it('sends one part per keyterm and timestamp level', async () => {
    const form = await uploaded({ keyterms: ['Melara', 'gateway'], timestampGranularities: ['word', 'segment'] });
    expect(form.getAll('keyterms[]')).toEqual(['Melara', 'gateway']);
    expect(form.getAll('timestamp_granularities[]')).toEqual(['word', 'segment']);
  });
});
