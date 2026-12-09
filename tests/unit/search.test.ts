import { describe, expect, it } from 'vitest';
import { HTTPClient, Melara } from '../../src/index.js';
import { en } from '../../src/locales/en.js';
import { BadRequestResponseError } from '../../src/models/errors/badrequestresponseerror.js';
import { ForbiddenResponseError } from '../../src/models/errors/forbiddenresponseerror.js';
import { InvalidRequestError } from '../../src/models/errors/httpclienterrors.js';
import { MelaraDefaultError } from '../../src/models/errors/melaradefaulterror.js';
import { PaymentRequiredResponseError } from '../../src/models/errors/paymentrequiredresponseerror.js';
import { ResponseValidationError } from '../../src/models/errors/responsevalidationerror.js';

type Sent = {
  method: string;
  url: string;
  body: unknown;
  auth: string | null;
  appName: string | null;
  appUrl: string | null;
};

const samplePayload = {
  object: 'search',
  id: 'srch_123',
  results: [
    {
      title: 'Example Result',
      url: 'https://example.com/article',
      snippet: 'Concise summary',
      date: '2026-12-01',
      last_updated: '2026-12-02',
      content: 'Full page text',
      query_index: 0,
    },
  ],
  usage: { queries: 1, content_pages: 1, cost: 0.012 },
};

function makeClient(
  responses: Array<{ status: number; body: unknown; raw?: string }> = [{ status: 200, body: samplePayload }],
  opts: {
    serverURL?: string;
    retryConfig?: ConstructorParameters<typeof Melara>[0] extends infer O
      ? O extends { retryConfig?: infer R } ? R : never
      : never;
  } = {},
) {
  const sent: Sent[] = [];
  let index = 0;
  const httpClient = new HTTPClient({
    fetcher: async (input) => {
      const request = input as Request;
      const text = await request.text();
      sent.push({
        method: request.method,
        url: request.url,
        body: text ? JSON.parse(text) : undefined,
        auth: request.headers.get('authorization'),
        appName: request.headers.get('x-melara-app-name'),
        appUrl: request.headers.get('x-melara-app-url'),
      });
      const current = responses[Math.min(index++, responses.length - 1)]!;
      const bodyText = current.raw ?? JSON.stringify(current.body);
      return new Response(bodyText, {
        status: current.status,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  const sdk = new Melara({
    apiKey: 'search-key',
    serverURL: opts.serverURL ?? 'https://gateway.example/v1',
    httpReferer: 'https://app.example',
    appTitle: 'SearchApp',
    httpClient,
    retryConfig: opts.retryConfig ?? { strategy: 'none' },
  });
  return { sdk, sent };
}

describe('web search API', () => {
  it('posts snake_case fields to /v1/search and returns camelCase fields', async () => {
    const { sdk, sent } = makeClient();
    const res = await sdk.search.create({
      query: '  melara web search  ',
      maxResults: 5,
      includeDomains: [' example.com '],
      excludeDomains: ['spam.example'],
      country: 'us',
      recency: 'week',
      topic: 'news',
      searchDepth: 'deep',
      includeContent: true,
      maxContentChars: 2000,
    });

    expect(sent).toStrictEqual([
      {
        method: 'POST',
        url: 'https://gateway.example/v1/search',
        body: {
          query: 'melara web search',
          max_results: 5,
          include_domains: ['example.com'],
          exclude_domains: ['spam.example'],
          country: 'US',
          recency: 'week',
          topic: 'news',
          search_depth: 'deep',
          include_content: true,
          max_content_chars: 2000,
        },
        auth: 'Bearer search-key',
        appName: 'SearchApp',
        appUrl: 'https://app.example',
      },
    ]);

    expect(res).toStrictEqual({
      object: 'search',
      id: 'srch_123',
      results: [
        {
          title: 'Example Result',
          url: 'https://example.com/article',
          snippet: 'Concise summary',
          date: '2026-12-01',
          lastUpdated: '2026-12-02',
          content: 'Full page text',
          queryIndex: 0,
        },
      ],
      usage: { queries: 1, contentPages: 1, cost: 0.012 },
    });
  });

  it('supports multi-query arrays, trailing-slash serverURL, and per-call serverURL prefix', async () => {
    const { sdk, sent } = makeClient([{ status: 200, body: samplePayload }], {
      serverURL: 'https://gateway.example/v1/',
    });
    await sdk.search.create({
      query: ['first', 'second'],
      searchDomainFilter: ['docs.example.com'],
      timeRange: 'month',
    });
    await sdk.search.create(
      { query: 'prefixed' },
      { serverURL: 'https://alt.example/proxy/v1/' },
    );
    expect(sent[0]?.url).toBe('https://gateway.example/v1/search');
    expect(sent[0]?.body).toStrictEqual({
      query: ['first', 'second'],
      search_domain_filter: ['docs.example.com'],
      time_range: 'month',
    });
    expect(sent[1]?.url).toBe('https://alt.example/proxy/v1/search');
  });

  it('accepts empty results, zero cost, omitted optionals, and explicit null optionals', async () => {
    const empty = makeClient([
      {
        status: 200,
        body: {
          object: 'search',
          id: 'srch_empty',
          results: [],
          usage: { queries: 1, content_pages: 0, cost: 0 },
        },
      },
    ]);
    expect(await empty.sdk.search.create({ query: 'zero' })).toStrictEqual({
      object: 'search',
      id: 'srch_empty',
      results: [],
      usage: { queries: 1, contentPages: 0, cost: 0 },
    });

    const nullable = makeClient([
      {
        status: 200,
        body: {
          object: 'search',
          id: 'srch_nulls',
          results: [
            { title: 'Minimal', url: 'https://example.com', snippet: 'S' },
            {
              title: 'Nulls',
              url: 'https://example.com/2',
              snippet: 'S2',
              date: null,
              last_updated: null,
              content: null,
              query_index: 0,
            },
          ],
          usage: { queries: 2, content_pages: 0, cost: 0.02 },
        },
      },
    ]);
    const got = await nullable.sdk.search.create({ query: ['a', 'b'] });
    expect(got.results[0]).toStrictEqual({ title: 'Minimal', url: 'https://example.com', snippet: 'S' });
    expect(got.results[1]).toStrictEqual({
      title: 'Nulls',
      url: 'https://example.com/2',
      snippet: 'S2',
      date: null,
      lastUpdated: null,
      content: null,
      queryIndex: 0,
    });
  });

  it('handles Cyrillic queries, IDN domains, empty domain arrays, and exact boundaries', async () => {
    const { sdk, sent } = makeClient();
    const cyrillic = '\u043f'.repeat(2048);
    await sdk.search.create({
      query: cyrillic,
      maxResults: 1,
      maxContentChars: 200,
      includeDomains: ['\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444'],
      excludeDomains: [],
      country: 'ru',
    });
    await sdk.search.create({
      query: ['q1', 'q2', 'q3', 'q4', 'q5'],
      maxResults: 20,
      maxContentChars: 16000,
      includeDomains: Array.from({ length: 20 }, (_, i) => `d${i}.example.com`),
    });
    expect((sent[0]?.body as Record<string, unknown>)['query']).toBe(cyrillic);
    expect((sent[0]?.body as Record<string, unknown>)['include_domains']).toStrictEqual([
      '\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444',
    ]);
    expect((sent[0]?.body as Record<string, unknown>)['exclude_domains']).toStrictEqual([]);
    expect((sent[0]?.body as Record<string, unknown>)['country']).toBe('RU');
    expect((sent[1]?.body as Record<string, unknown>)['query']).toHaveLength(5);
    expect((sent[1]?.body as Record<string, unknown>)['include_domains']).toHaveLength(20);
  });

  it.each([
    [302, 'redirect', MelaraDefaultError],
    [402, 'no_credits', PaymentRequiredResponseError],
    [403, 'domain_not_allowed', ForbiddenResponseError],
    [400, 'invalid_request', BadRequestResponseError],
  ])('throws typed SDK error on HTTP %s without retrying', async (status, code, ErrorClass) => {
    const { sdk, sent } = makeClient([{ status, body: { error: { code } } }], {
      retryConfig: {
        strategy: 'backoff',
        backoff: { initialInterval: 1, maxInterval: 2, exponent: 1, maxElapsedTime: 10 },
        retryConnectionErrors: false,
      },
    });
    const failure = await sdk.search.create({ query: 'hello' }).catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(ErrorClass);
    expect((failure as MelaraDefaultError).message).toBe(en.apiError);
    expect((failure as MelaraDefaultError).statusCode).toBe(status);
    expect((failure as MelaraDefaultError).body).toContain(code);
    expect(sent).toHaveLength(1);
  });

  it.each([429, 503])('retries transient HTTP %s responses', async (status) => {
    const { sdk, sent } = makeClient(
      [{ status, body: { error: { code: 'busy' } } }, { status: 200, body: samplePayload }],
      {
        retryConfig: {
          strategy: 'backoff',
          backoff: { initialInterval: 1, maxInterval: 2, exponent: 1, maxElapsedTime: 50 },
          retryConnectionErrors: false,
        },
      },
    );
    const res = await sdk.search.create({ query: 'hello' });
    expect(res.id).toBe('srch_123');
    expect(sent).toHaveLength(2);
  });

  it.each<{ status: number; body: unknown; raw?: string }>([
    { status: 200, body: null, raw: 'not-json' },
    { status: 200, body: { object: 'other', id: 'srch_1', results: [], usage: { queries: 1, content_pages: 0, cost: 0 } } },
    { status: 200, body: { object: 'search', id: '', results: [], usage: { queries: 1, content_pages: 0, cost: 0 } } },
    { status: 200, body: { object: 'search', id: 'srch_1', results: [] } },
    { status: 200, body: { object: 'search', id: 'srch_1', results: [], usage: null } },
    { status: 200, body: { object: 'search', id: 'srch_1', results: [], usage: [] } },
    { status: 200, body: { object: 'search', id: 'srch_1', results: [], usage: {} } },
    { status: 200, body: { object: 'search', id: 'srch_1', results: [null], usage: { queries: 1, content_pages: 0, cost: 0 } } },
    { status: 200, body: { object: 'search', id: 'srch_1', results: [{}], usage: { queries: 1, content_pages: 0, cost: 0 } } },
  ])('throws ResponseValidationError on malformed 200 payload: %o', async (response) => {
    const { sdk } = makeClient([response]);
    const err = await sdk.search.create({ query: 'hello' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ResponseValidationError);
    expect((err as ResponseValidationError).message).toBe(en.responseValidationFailed);
    expect((err as ResponseValidationError).statusCode).toBe(200);
  });

  it('forwards AbortSignal cancellation to the underlying fetcher', async () => {
    const controller = new AbortController();
    controller.abort();
    const httpClient = new HTTPClient({
      fetcher: async (input) => {
        const req = input as Request;
        if (req.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        return new Response(JSON.stringify(samplePayload), { status: 200 });
      },
    });
    const sdk = new Melara({
      apiKey: 'search-key',
      serverURL: 'https://gateway.example/v1',
      httpClient,
      retryConfig: { strategy: 'none' },
    });
    await expect(sdk.search.create({ query: 'hello' }, { signal: controller.signal })).rejects.toBeDefined();
  });

  it('rejects sparse arrays in query and domains before sending', async () => {
    const { sdk, sent } = makeClient();
    const sparseQuery: Array<string> = [];
    sparseQuery[0] = 'ok';
    sparseQuery.length = 2;
    const sparseDomains: Array<string> = [];
    sparseDomains[0] = 'example.com';
    sparseDomains.length = 2;
    await expect(sdk.search.create({ query: sparseQuery })).rejects.toBeInstanceOf(InvalidRequestError);
    await expect(sdk.search.create({ query: 'ok', includeDomains: sparseDomains })).rejects.toBeInstanceOf(
      InvalidRequestError,
    );
    expect(sent).toHaveLength(0);
  });

  it.each<Record<string, unknown>>([
    { query: '' },
    { query: '   ' },
    { query: 'a'.repeat(2049) },
    { query: [] },
    { query: ['ok', '  '] },
    { query: ['1', '2', '3', '4', '5', '6'] },
    { query: 'ok', includeDomains: ['a.com'], searchDomainFilter: ['b.com'] },
    { query: 'ok', includeDomains: [], searchDomainFilter: ['b.com'] },
    { query: 'ok', recency: 'day', timeRange: 'week' },
    { query: 'ok', maxResults: 0 },
    { query: 'ok', maxResults: 21 },
    { query: 'ok', maxResults: Number.NaN },
    { query: 'ok', maxContentChars: 199 },
    { query: 'ok', maxContentChars: 16001 },
    { query: 'ok', country: 'USA' },
    { query: 'ok', country: '12' },
    { query: 'ok', topic: 'invalid' },
    { query: 'ok', searchDepth: 'ultra' },
    { query: 'ok', includeDomains: Array.from({ length: 21 }, (_, i) => `d${i}.example.com`) },
  ])('refuses invalid input before sending: %o', async (bad) => {
    const { sdk, sent } = makeClient();
    await expect(sdk.search.create(bad as never)).rejects.toBeInstanceOf(InvalidRequestError);
    expect(sent).toHaveLength(0);
  });
});
