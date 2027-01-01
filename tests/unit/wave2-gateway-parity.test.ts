import http from 'node:http';
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest';
import { Melara, HTTPClient } from '../../src/index.js';
import { ttsCreateSpeech, type SpeechUrlResponse } from '../../src/funcs/ttsCreateSpeech.js';
import type { CreateAudioSpeechRequest } from '../../src/models/operations/createaudiospeech.js';
import { ResponseValidationError } from '../../src/models/errors/responsevalidationerror.js';
import { ProviderPreferences$outboundSchema } from '../../src/models/providerpreferences.js';
import { ChatUsage$inboundSchema } from '../../src/models/chatusage.js';
import { ImageGenerationResponse$inboundSchema } from '../../src/models/imagegenerationresponse.js';
import { InputAudio$outboundSchema } from '../../src/models/inputaudio.js';
import { InputVideo$outboundSchema } from '../../src/models/inputvideo.js';
import { InputTokensDetails$inboundSchema } from '../../src/models/openresponsesresult.js';
import { SpeechRequest$outboundSchema } from '../../src/models/speechrequest.js';

type SeenReq = { method: string; url: string; body: string; contentType: string };

describe('Wave 2 TypeScript SDK gateway parity', () => {
  let server: http.Server;
  let otherServer: http.Server;
  let baseUrl = '';
  let apiV1BaseUrl = '';
  let otherOrigin = '';
  const seen: SeenReq[] = [];
  let post500Hits = 0;

  beforeAll(async () => {
    otherServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: { id: 'wrong_origin' } }));
    });
    await new Promise<void>((resolve) => {
      otherServer.listen(0, '127.0.0.1', () => resolve());
    });
    const otherAddr = otherServer.address();
    if (!otherAddr || typeof otherAddr === 'string') {
      throw new Error('other server address unavailable');
    }
    otherOrigin = `http://127.0.0.1:${otherAddr.port}`;

    server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(chunk as Buffer);
      }
      const body = Buffer.concat(chunks).toString('utf8');
      const url = req.url ?? '/';
      const method = req.method ?? 'GET';
      const contentType = String(req.headers['content-type'] ?? '');
      seen.push({ method, url, body, contentType });

      const sendJson = (status: number, data: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };

      if (url === '/v1/videos' && method === 'POST') {
        return sendJson(200, { id: 'video_123', status: 'queued' });
      }
      if (url === '/v1/videos/video_123' && method === 'GET') {
        return sendJson(200, { id: 'video_123', status: 'completed' });
      }
      if (url === '/v1/videos/video_123/content' && method === 'GET') {
        res.writeHead(200, { 'content-type': 'video/mp4' });
        res.end(Buffer.from([1, 2, 3, 4]));
        return;
      }
      if (url.startsWith('/v1/videos/models')) {
        if (url.includes('?')) {
          return sendJson(400, { error: { code: 'invalid_request', message: 'no query' } });
        }
        return sendJson(200, { data: [{ id: 'vid-1' }] });
      }
      if (url === '/v1/images/edits' && method === 'POST') {
        if (contentType.includes('application/json')) {
          const parsed = JSON.parse(body || '{}');
          if (parsed.stream === true) {
            return sendJson(400, {
              error: { code: 'invalid_request', message: 'inline stream unsupported' },
            });
          }
        }
        if (req.headers.accept === 'text/event-stream') {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end('event: image_edit.completed\ndata: {"type":"image_edit.completed"}\n\n');
          return;
        }
        return sendJson(200, {
          created: 1,
          expires_at: 1999999999,
          data: [{ url: 'https://cdn.example/a.png', media_type: 'image/png' }],
        });
      }
      if (url.startsWith('/v1/images/models')) {
        if (url.includes('?')) {
          return sendJson(400, { error: { code: 'invalid_request', message: 'no query' } });
        }
        return sendJson(200, { data: [{ id: 'img-1' }] });
      }
      if (url.startsWith('/v1/audio/speech/models')) {
        if (url.includes('?')) {
          return sendJson(400, { error: { code: 'invalid_request', message: 'no query' } });
        }
        return sendJson(200, { data: [{ id: 'tts-1' }] });
      }
      if (url === '/v1/audio/speech' && method === 'POST') {
        const parsed = JSON.parse(body || '{}');
        if (parsed.output_delivery === 'url') {
          return sendJson(200, {
            url: 'https://cdn.example/speech.mp3',
            expires_at: 1888888888,
            media_type: 'audio/mpeg',
          });
        }
        res.writeHead(200, { 'content-type': 'audio/mpeg' });
        res.end(Buffer.from([9, 8, 7]));
        return;
      }
      if (url === '/v1/batches' && method === 'POST') {
        return sendJson(200, { id: 'batch-11111111-1111-1111-1111-111111111111', status: 'validating' });
      }
      if (url === '/v1/batches/batch-empty' && method === 'DELETE') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (url.includes('/results?limit=10')) {
        if (url.includes('conflict')) {
          return sendJson(409, { error: { code: 'batch_results_not_ready', message: 'wait' } });
        }
        if (url.includes('expired')) {
          return sendJson(410, { error: { code: 'batch_results_expired', message: 'gone' } });
        }
        if (url.includes('toolarge')) {
          return sendJson(413, { error: { code: 'batch_result_too_large', message: 'big' } });
        }
        return sendJson(200, {
          object: 'list',
          data: [{ custom_id: '1' }],
          has_more: false,
          next_cursor: null,
        });
      }
      if (url === '/v1/rerank' && method === 'POST') {
        const parsed = JSON.parse(body || '{}');
        if (parsed.query === 'trigger500') {
          post500Hits += 1;
          return sendJson(500, { error: { code: 'server_error', message: 'boom' } });
        }
        return sendJson(200, { id: 'rr_1', model: 'r1', results: [{ index: 0, relevance_score: 0.99 }] });
      }
      if (url === '/v1/decisions' && method === 'POST') {
        return sendJson(200, { model: 'd1', answers: [{ type: 'predicate', probability: 0.8 }] });
      }
      if (url === '/v1/systemone' && method === 'POST') {
        return sendJson(200, { model: 'd1', answers: { ok: { type: 'noul', noul: 0.7 } } });
      }
      if (url === '/v1/extractions' && method === 'POST') {
        const parsed = JSON.parse(body || '{}');
        if (parsed.assets?.asset_0 && !('data_base64' in parsed.assets.asset_0)) {
          return sendJson(400, { error: { code: 'invalid_request', message: 'data_base64 required' } });
        }
        return sendJson(200, { id: 'ex_1', model: 'e1', answers: { total: { value: 42 } } });
      }
      if (url === '/v1/responses/compact' && method === 'POST') {
        return sendJson(200, { output: [{ type: 'compaction', encrypted_content: 'opaque' }] });
      }
      if (url === '/v1/messages' && method === 'POST') {
        const parsed = JSON.parse(body || '{}');
        if (parsed.stream) {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.end('event: message_start\ndata: {"type":"message_start"}\n\n');
          return;
        }
        return sendJson(200, { id: 'msg_1', model: 'm1', usage: { input_tokens: 5, output_tokens: 2 } });
      }
      if (url === '/v1/generation?id=req_1' && method === 'GET') {
        return sendJson(200, { id: 'req_1', model: 'm1', inputTokens: 10, outputTokens: 5, cost: 0.01, currency: 'USD', status: 'ok' });
      }
      if (url === '/v1/tools?offset=0&limit=10' && method === 'GET') {
        return sendJson(200, { data: [{ id: 'web_search', name: 'Web Search' }], links: { next: null }, total_count: 1 });
      }
      if (url === '/v1/tools/alias-search' && method === 'GET') {
        res.writeHead(308, { location: '/v1/tools/web_search' });
        res.end();
        return;
      }
      if (url === '/api/v1/tools/alias-search' && method === 'GET') {
        res.writeHead(308, { location: '/api/v1/tools/web_search' });
        res.end();
        return;
      }
      if (url === '/api/v1/tools/web_search' && method === 'GET') {
        return sendJson(200, { data: { id: 'web_search', name: 'Web Search' } });
      }
      if (url === '/v1/tools/evil-alias' && method === 'GET') {
        res.writeHead(308, { location: `${otherOrigin}/v1/tools/web_search` });
        res.end();
        return;
      }
      if (url === '/v1/tools/web_search' && method === 'GET') {
        return sendJson(200, { data: { id: 'web_search', name: 'Web Search' } });
      }
      if (url === '/v1/chat/completions' && method === 'POST') {
        return sendJson(200, {
          id: 'chat_1',
          object: 'chat.completion',
          created: 1,
          model: 'm1',
          choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        });
      }
      if (url === '/v1/search' && method === 'POST') {
        return sendJson(200, {
          object: 'search',
          id: 's_1',
          results: [{ title: 't', url: 'https://example.com', snippet: 's' }],
          usage: { queries: 1, content_pages: 0, cost: 0 },
        });
      }

      return sendJson(404, { error: { code: 'not_found', message: url } });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('server address unavailable');
    }
    baseUrl = `http://127.0.0.1:${addr.port}/v1`;
    apiV1BaseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await new Promise<void>((resolve, reject) => {
      otherServer.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('exercises all Wave 2 endpoints and hostile edge cases over loopback HTTP', async () => {
    const client = new Melara({
      apiKey: 'test-key',
      serverURL: baseUrl,
      retryConfig: { strategy: 'none' },
    });

    await expect(client.videos.create({ model: '   ', prompt: 'sunset' })).rejects.toThrow();
    await expect(client.videos.create({ model: 'v1', prompt: '   ' })).rejects.toThrow();
    await expect(client.videos.create({ model: 'v1', promptText: 'bad' })).rejects.toThrow();
    await expect(
      client.videos.create({
        model: 'v1',
        input_reference: new Blob([new Uint8Array([1, 2])], { type: 'image/png' }),
        frame_images: [{ type: 'image_url', image_url: { url: 'https://example.com/f.png' }, frame_type: 'first_frame' }],
      }),
    ).rejects.toThrow();
    await expect(
      client.videos.create({
        model: 'v1',
        input_reference: 'https://example.com/start.png',
        input_references: [{ type: 'image_url', image_url: { url: 'https://example.com/r.png' } }],
      }),
    ).rejects.toThrow();
    const vid = await client.videos.create({ model: 'v1', prompt: 'sunset' });
    expect(vid.id).toBe('video_123');
    await client.videos.create({
      model: 'v1',
      input_reference: new Blob([new Uint8Array([1, 2])], { type: 'video/mp4' }),
    });
    const multipartVideo = seen.find((s) => s.url === '/v1/videos' && s.contentType.includes('multipart/form-data'));
    expect(multipartVideo?.body).toContain('filename="reference.mp4"');
    expect((await client.videos.get('video_123')).status).toBe('completed');
    const vidBytes = await client.videos.content('video_123');
    expect(Array.from(vidBytes.data)).toEqual([1, 2, 3, 4]);
    await expect(client.videos.get('..')).rejects.toThrow();
    await expect(client.videos.get('   ')).rejects.toThrow();
    await expect(client.videos.content('.')).rejects.toThrow();
    await expect(client.videos.content('')).rejects.toThrow();
    expect((await client.videos.listModels()).data).toEqual([{ id: 'vid-1' }]);

    const edited = await client.images.edit({
      model: 'img-1',
      prompt: 'edit',
      image: new Blob([new Uint8Array([1, 2])], { type: 'image/jpeg' }),
      mask: new Blob([new Uint8Array([3, 4])], { type: 'image/webp' }),
    });
    expect(edited).toMatchObject({ expires_at: 1999999999 });
    const editMultipart = seen.find((s) => s.url === '/v1/images/edits' && s.contentType.includes('multipart/form-data'));
    expect(editMultipart?.body).toContain('filename="image_0.jpg"');
    expect(editMultipart?.body).toContain('filename="mask_0.webp"');

    const editStream = await client.images.edit({
      model: 'img-1',
      prompt: 'edit stream',
      stream: true,
      image: new Blob([new Uint8Array([1, 2])], { type: 'image/png' }),
    });
    expect(await new Response(editStream).text()).toContain('image_edit.completed');

    await expect(
      client.images.edit({
        model: 'img-1',
        images: [{ image_url: 'data:image/png;base64,AAEC' }],
        mask: new Blob([new Uint8Array([3, 4])], { type: 'image/png' }),
      }),
    ).rejects.toThrow();
    await expect(
      client.images.edit({ model: 'img-1', response_format: 'b64_json', stream: true, images: [{ image_url: 'data:image/png;base64,AAEC' }] }),
    ).rejects.toThrow();
    const editCountBefore = seen.filter((s) => s.url === '/v1/images/edits').length;
    await expect(
      client.images.edit({ model: 'img-1', stream: true, images: [{ image_url: 'data:image/png;base64,AAEC' }] }),
    ).rejects.toThrow();
    expect(seen.filter((s) => s.url === '/v1/images/edits').length).toBe(editCountBefore);
    expect((await client.images.listModels()).data).toEqual([{ id: 'img-1' }]);
    await expect(client.images.listModels({ serverURL: `${baseUrl}?extra=1` })).rejects.toThrow();
    expect((await client.tts.listModels()).data).toEqual([{ id: 'tts-1' }]);
    await expect(client.tts.listModels({ serverURL: `${baseUrl}?extra=1` })).rejects.toThrow();

    const streamSpeech = await ttsCreateSpeech(client, {
      speechRequest: { model: 'tts-1', input: 'hi' },
    });
    expect(streamSpeech.ok).toBe(true);
    if (streamSpeech.ok) {
      expectTypeOf(streamSpeech.value).toEqualTypeOf<ReadableStream<Uint8Array>>();
    }
    const explicitStream = await ttsCreateSpeech(client, {
      speechRequest: { model: 'tts-1', input: 'hi', outputDelivery: 'stream' },
    });
    if (explicitStream.ok) {
      expectTypeOf(explicitStream.value).toEqualTypeOf<ReadableStream<Uint8Array>>();
    }
    const urlSpeech = await ttsCreateSpeech(client, {
      speechRequest: { model: 'tts-1', input: 'hi', outputDelivery: 'url' },
    });
    if (urlSpeech.ok) {
      expectTypeOf(urlSpeech.value).toEqualTypeOf<SpeechUrlResponse | ReadableStream<Uint8Array>>();
      expect(urlSpeech.value).toEqual({
        url: 'https://cdn.example/speech.mp3',
        expiresAt: 1888888888,
        mediaType: 'audio/mpeg',
      });
    }
    const dynamicReq: CreateAudioSpeechRequest = {
      speechRequest: { model: 'tts-1', input: 'hi' },
    };
    const dynamicRes = await ttsCreateSpeech(client, dynamicReq);
    if (dynamicRes.ok) {
      expectTypeOf(dynamicRes.value).toEqualTypeOf<ReadableStream<Uint8Array> | SpeechUrlResponse>();
    }

    const speechUrl = await client.tts.createSpeech({
      speechRequest: { model: 'tts-1', input: 'hi', outputDelivery: 'url' },
    });
    expect(speechUrl).toEqual({
      url: 'https://cdn.example/speech.mp3',
      expiresAt: 1888888888,
      mediaType: 'audio/mpeg',
    });

    const batch = await client.batches.create({ endpoint: '/v1/chat/completions' });
    expect(batch.id).toContain('batch-');
    expect(await client.batches.delete('batch-empty')).toBeUndefined();
    await expect(client.batches.get('..')).rejects.toThrow();
    await expect(client.batches.get('')).rejects.toThrow();
    await expect(client.batches.cancel('  ')).rejects.toThrow();
    await expect(client.batches.delete('')).rejects.toThrow();
    const cursor = 'a'.repeat(32);
    const page = await client.batches.results('batch-ok', { limit: 10, cursor });
    expect(page.data).toEqual([{ custom_id: '1' }]);
    await expect(client.batches.results('batch-ok', { cursor: 'bad' })).rejects.toThrow();
    await expect(client.batches.results('batch-conflict', { limit: 10 })).rejects.toMatchObject({ statusCode: 409 });
    await expect(client.batches.results('batch-expired', { limit: 10 })).rejects.toMatchObject({ statusCode: 410 });
    await expect(client.batches.results('batch-toolarge', { limit: 10 })).rejects.toMatchObject({ statusCode: 413 });

    expect((await client.rerank.create({ model: 'r1', query: 'q', documents: ['a'] })).results[0]?.relevance_score).toBe(0.99);
    const retryClient = new Melara({
      apiKey: 'test-key',
      serverURL: baseUrl,
      retryConfig: { strategy: 'backoff', backoff: { initialInterval: 10, maxInterval: 20, exponent: 2, maxElapsedTime: 100 } },
    });
    post500Hits = 0;
    await expect(retryClient.rerank.create({ model: 'r1', query: 'trigger500', documents: ['a'] })).rejects.toMatchObject({ statusCode: 500 });
    expect(post500Hits).toBe(1);

    expect((await client.decisions.create({ model: 'd1', input: 'hi', questions: [{ type: 'predicate' }] })).answers).toHaveLength(1);
    expect((await client.decisions.systemOne({ model: 'd1', state: 's', questions: { ok: { type: 'noul' } } })).answers.ok).toMatchObject({ type: 'noul', noul: 0.7 });
    await expect(client.decisions.systemOne({ model: 'd1', state: 's', questions: {} })).rejects.toThrow();

    const ext = await client.extractions.create({
      model: 'e1',
      state: 'invoice asset_0',
      assets: { asset_0: { format: 'png', data_base64: 'AAEC' } },
      fields: { total: { type: 'number' } },
      reference_date: '2026-12-31',
      provider: { verified_zdr: true, zdr: 'verified' },
    });
    expect(ext.id).toBe('ex_1');
    const extReq = seen.find((s) => s.url === '/v1/extractions' && s.method === 'POST');
    expect(JSON.parse(extReq!.body).provider).toEqual({
      verified_zdr: true,
      zdr: 'verified',
    });
    await client.extractions.create({
      model: 'e1',
      state: 'invoice',
      fields: { total: { type: 'number' } },
      provider: { verifiedZdr: true, dataCollection: 'deny', zdr: true },
    });
    await client.extractions.create({
      model: 'e1',
      state: 'invoice',
      fields: { total: { type: 'number' } },
      provider: null,
    });
    await client.extractions.create({
      model: 'e1',
      state: 'invoice',
      fields: { total: { type: 'number' } },
      provider: {
        verifiedZdr: true,
        zdr: true,
        enforceDistillableText: true,
        maxPrice: { prompt: '1' },
        max_price: { prompt: '1' },
        preferredMaxLatency: 2,
        preferredMinThroughput: 10,
        requireParameters: true,
        options: {
          oneai: { region: 'us' },
          blackForestLabs: { steps: 4 },
          customVendor: { flag: true },
        },
      },
    });
    const extReqs = seen.filter((s) => s.url === '/v1/extractions' && s.method === 'POST');
    expect(JSON.parse(extReqs[1]!.body).provider).toEqual({
      verified_zdr: true,
      data_collection: 'deny',
      zdr: true,
    });
    expect(JSON.parse(extReqs[2]!.body).provider).toBeNull();
    expect(JSON.parse(extReqs[3]!.body).provider).toEqual({
      verified_zdr: true,
      zdr: true,
      enforce_distillable_text: true,
      max_price: { prompt: '1' },
      preferred_max_latency: 2,
      preferred_min_throughput: 10,
      require_parameters: true,
      options: {
        '01ai': { region: 'us' },
        'black-forest-labs': { steps: 4 },
        customVendor: { flag: true },
      },
    });
    await expect(
      client.extractions.create({
        model: 'e1',
        state: 'x',
        fields: { a: {} },
        provider: 'bad' as never,
      }),
    ).rejects.toThrow();
    await expect(
      client.extractions.create({
        model: 'e1',
        state: 'x',
        fields: { a: {} },
        provider: { verified_zdr: 'true' },
      }),
    ).rejects.toThrow();
    await expect(
      client.extractions.create({
        model: 'e1',
        state: 'x',
        fields: { a: {} },
        provider: { verifiedZdr: 'true' } as never,
      }),
    ).rejects.toThrow();
    await expect(
      client.extractions.create({
        model: 'e1',
        state: 'x',
        fields: { a: {} },
        provider: { verified_zdr: 1 },
      }),
    ).rejects.toThrow();
    await expect(
      client.extractions.create({
        model: 'e1',
        state: 'x',
        fields: { a: {} },
        provider: { zdr: 1 },
      }),
    ).rejects.toThrow();
    await expect(
      client.extractions.create({
        model: 'e1',
        state: 'x',
        fields: { a: {} },
        provider: { zdr: 'true' },
      }),
    ).rejects.toThrow();
    await expect(
      client.extractions.create({
        model: 'e1',
        state: 'x',
        fields: { a: {} },
        provider: { zdr: 'other' },
      }),
    ).rejects.toThrow();
    await expect(
      client.extractions.create({
        model: 'e1',
        state: 'x',
        fields: { a: {} },
        provider: { verifiedZdr: true, verified_zdr: false },
      }),
    ).rejects.toThrow();
    await expect(
      client.extractions.create({
        model: 'e1',
        state: 'x',
        fields: { a: {} },
        provider: { maxPrice: { prompt: '1' }, max_price: { prompt: '2' } },
      }),
    ).rejects.toThrow();
    await expect(
      client.extractions.create({
        model: 'e1',
        state: 'x',
        fields: { a: {} },
        provider: { options: { oneai: { a: 1 }, '01ai': { a: 2 } } },
      }),
    ).rejects.toThrow();
    await expect(
      client.extractions.create({
        model: 'e1',
        state: '   ',
        fields: { a: {} },
      }),
    ).rejects.toThrow();
    await expect(
      client.extractions.create({
        model: 'e1',
        state: 'x',
        fields: { a: {} },
        reference_date: '2026-02-30',
      }),
    ).rejects.toThrow();
    await expect(
      client.extractions.create({
        model: 'e1',
        state: 'x',
        fields: { a: {} },
        assets: { a0: { format: 'png', data_base64: '==' } },
      }),
    ).rejects.toThrow();
    await expect(
      client.extractions.create({
        model: 'e1',
        state: 'x',
        fields: { a: {} },
        assets: { a0: { format: 'png', data: 'AAEC' } } as never,
      }),
    ).rejects.toThrow();
    await expect(
      client.extractions.create({
        model: 'e1',
        state: 'x',
        fields: { a: {} },
        questions: {},
      } as never),
    ).rejects.toThrow();

    expect(await client.responses.compact({ model: 'm1', input: 'hello' })).toMatchObject({ output: [{ type: 'compaction' }] });
    const msg = await client.messages.create({ model: 'm1', max_tokens: 32, messages: [{ role: 'user', content: 'hi' }] });
    expect(msg.usage?.total_tokens).toBeUndefined();
    const stream = await client.messages.create({ model: 'm1', max_tokens: 32, stream: true, messages: [{ role: 'user', content: 'hi' }] });
    const streamText = await new Response(stream).text();
    expect(streamText).toContain('message_start');

    const gen = await client.generations.get('req_1');
    expect(gen.inputTokens).toBe(10);
    expect(gen.currency).toBe('USD');

    const toolsList = await client.tools.list({ offset: 0, limit: 10 });
    expect(toolsList.total_count).toBe(1);
    const redirected = await client.tools.get('alias-search');
    expect(redirected.data.id).toBe('web_search');
    const customPrefixClient = new Melara({
      apiKey: 'test-key',
      serverURL: apiV1BaseUrl,
      retryConfig: { strategy: 'none' },
    });
    expect((await customPrefixClient.tools.get('alias-search')).data.id).toBe('web_search');
    await expect(client.tools.get('evil-alias')).rejects.toBeInstanceOf(ResponseValidationError);

    const opaqueAllowedClient = new Melara({
      apiKey: 'test-key',
      serverURL: baseUrl,
      retryConfig: { strategy: 'none' },
      httpClient: new HTTPClient({
        fetcher: async (input) => {
          const redirectMode = input instanceof Request ? input.redirect : 'follow';
          if (redirectMode === 'manual') {
            return {
              type: 'opaqueredirect',
              status: 0,
              ok: false,
              headers: new Headers(),
              url: '',
              body: null,
            } as unknown as Response;
          }
          const finalResp = new Response(
            JSON.stringify({ data: { id: 'web_search', name: 'Web Search' } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
          Object.defineProperty(finalResp, 'url', { value: `${baseUrl}/tools/web_search` });
          return finalResp;
        },
      }),
    });
    expect((await opaqueAllowedClient.tools.get('alias-search')).data.id).toBe('web_search');

    const opaqueEvilClient = new Melara({
      apiKey: 'test-key',
      serverURL: baseUrl,
      retryConfig: { strategy: 'none' },
      httpClient: new HTTPClient({
        fetcher: async (input) => {
          const redirectMode = input instanceof Request ? input.redirect : 'follow';
          if (redirectMode === 'manual') {
            return {
              type: 'opaqueredirect',
              status: 0,
              ok: false,
              headers: new Headers(),
              url: '',
              body: null,
            } as unknown as Response;
          }
          const finalResp = new Response(
            JSON.stringify({ data: { id: 'evil' } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
          Object.defineProperty(finalResp, 'url', { value: `${otherOrigin}/v1/tools/web_search` });
          return finalResp;
        },
      }),
    });
    await expect(opaqueEvilClient.tools.get('alias-search')).rejects.toBeInstanceOf(
      ResponseValidationError,
    );
    await expect(client.tools.get('..')).rejects.toThrow();
    await expect(client.tools.get('   ')).rejects.toThrow();

    await client.chat.send({
      chatRequest: {
        model: 'm1',
        messages: [{ role: 'user', content: 'hi' }],
        provider: { verified_zdr: true },
      },
    });
    const chatReq = seen.find((s) => s.url === '/v1/chat/completions' && s.method === 'POST');
    expect(JSON.parse(chatReq!.body).provider).toEqual({ verified_zdr: true });

    const seenStart = seen.length;
    await client.extractions.create({
      model: 'e1',
      state: 'invoice',
      fields: { total: { type: 'number' } },
      provider: { zdr: null, verified_zdr: null, data_collection: 'deny' },
    });
    await client.extractions.create({
      model: 'e1',
      state: 'invoice',
      fields: { total: { type: 'number' } },
      provider: { verifiedZdr: null, zdr: 'verified' } as never,
    });
    const extNullReqs = seen.slice(seenStart);
    expect(JSON.parse(extNullReqs[0]!.body).provider).toEqual({ data_collection: 'deny' });
    expect('zdr' in JSON.parse(extNullReqs[0]!.body).provider).toBe(false);
    expect('verified_zdr' in JSON.parse(extNullReqs[0]!.body).provider).toBe(false);
    expect(JSON.parse(extNullReqs[1]!.body).provider).toEqual({ zdr: 'verified' });
    expect('verified_zdr' in JSON.parse(extNullReqs[1]!.body).provider).toBe(false);

    const passStart = seen.length;
    const normProv = { verifiedZdr: true, zdr: null };
    const conflictProv = { verifiedZdr: true, verified_zdr: false };
    await client.messages.create({
      model: 'm1',
      max_tokens: 16,
      messages: [{ role: 'user', content: 'hi' }],
      provider: normProv,
    });
    await client.messages.create({
      model: 'm1',
      max_tokens: 16,
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
      provider: normProv,
    });
    await client.decisions.create({
      model: 'd1',
      input: 'hi',
      questions: [{ type: 'predicate' }],
      provider: normProv,
    });
    await client.decisions.systemOne({
      model: 'd1',
      state: 's',
      questions: { ok: { type: 'noul' } },
      provider: normProv,
    });
    await client.rerank.create({
      model: 'r1',
      query: 'q',
      documents: ['a'],
      provider: normProv,
    });
    await client.videos.create({ model: 'v1', prompt: 'sunset', provider: normProv });
    await client.videos.create({
      model: 'v1',
      input_reference: new Blob([new Uint8Array([1, 2])], { type: 'image/png' }),
      provider: normProv,
    });
    await client.images.edit({
      model: 'img-1',
      images: [{ image_url: 'data:image/png;base64,AAEC' }],
      provider: normProv,
    });
    await client.images.edit({
      model: 'img-1',
      image: new Blob([new Uint8Array([1, 2])], { type: 'image/png' }),
      provider: normProv,
    });
    await client.responses.compact({ model: 'm1', input: 'hello', provider: normProv });

    const passReqs = seen.slice(passStart);
    expect(passReqs).toHaveLength(10);
    for (const r of passReqs) {
      if (r.contentType.includes('multipart/form-data')) {
        expect(r.body).toContain('name="provider"');
        expect(r.body).toContain('{"verified_zdr":true}');
      } else {
        expect(JSON.parse(r.body).provider).toEqual({ verified_zdr: true });
      }
    }

    await expect(
      client.messages.create({
        model: 'm1',
        max_tokens: 16,
        messages: [{ role: 'user', content: 'hi' }],
        provider: conflictProv,
      }),
    ).rejects.toThrow();
    await expect(
      client.decisions.create({
        model: 'd1',
        input: 'hi',
        questions: [{ type: 'predicate' }],
        provider: conflictProv,
      }),
    ).rejects.toThrow();
    await expect(
      client.decisions.systemOne({
        model: 'd1',
        state: 's',
        questions: { ok: { type: 'noul' } },
        provider: conflictProv,
      }),
    ).rejects.toThrow();
    await expect(
      client.rerank.create({
        model: 'r1',
        query: 'q',
        documents: ['a'],
        provider: conflictProv,
      }),
    ).rejects.toThrow();
    await expect(
      client.videos.create({ model: 'v1', prompt: 'sunset', provider: conflictProv }),
    ).rejects.toThrow();
    await expect(
      client.images.edit({
        model: 'img-1',
        images: [{ image_url: 'data:image/png;base64,AAEC' }],
        provider: conflictProv,
      }),
    ).rejects.toThrow();
    await expect(
      client.responses.compact({ model: 'm1', input: 'hello', provider: conflictProv }),
    ).rejects.toThrow();

    await client.search.create({
      query: 'melara',
      includeDomains: ['example.com'],
      excludeDomains: ['spam.example'],
    });
    const searchReq = seen.find((s) => s.url === '/v1/search');
    expect(JSON.parse(searchReq!.body)).toMatchObject({
      include_domains: ['example.com'],
      exclude_domains: ['spam.example'],
    });
  });

  it('parses and serializes Wave 2 fields accurately', () => {
    expect(ProviderPreferences$outboundSchema.parse({ zdr: true })).toEqual({
      zdr: true,
    });
    expect(
      ProviderPreferences$outboundSchema.parse({
        zdr: 'verified',
        verifiedZdr: true,
      }),
    ).toEqual({
      zdr: 'verified',
      verified_zdr: true,
    });
    expect(
      ProviderPreferences$outboundSchema.parse({ verified_zdr: true }),
    ).toEqual({
      verified_zdr: true,
    });
    expect(
      ProviderPreferences$outboundSchema.parse({
        verifiedZdr: true,
        verified_zdr: true,
      }),
    ).toEqual({
      verified_zdr: true,
    });
    expect(() =>
      ProviderPreferences$outboundSchema.parse({
        verifiedZdr: true,
        verified_zdr: false,
      }),
    ).toThrow();
    expect(ProviderPreferences$outboundSchema.parse({ zdr: null })).toEqual({});
    expect(() =>
      ProviderPreferences$outboundSchema.parse({ verifiedZdr: null as never }),
    ).toThrow();
    expect(() =>
      ProviderPreferences$outboundSchema.parse({ zdr: 'true' as never }),
    ).toThrow();
    expect(() =>
      ProviderPreferences$outboundSchema.parse({ zdr: 'invalid' as never }),
    ).toThrow();
    expect(() =>
      ProviderPreferences$outboundSchema.parse({ verifiedZdr: 'true' as never }),
    ).toThrow();
    expect(ImageGenerationResponse$inboundSchema.parse({
      created: 1,
      expires_at: 1999999999,
      data: [{ url: 'https://cdn.example/a.png', media_type: 'image/png' }],
    })).toMatchObject({
      expiresAt: 1999999999,
      data: [{ url: 'https://cdn.example/a.png', mediaType: 'image/png' }],
    });
    expect(ChatUsage$inboundSchema.parse({
      prompt_tokens: 1,
      completion_tokens: 2,
      total_tokens: 3,
      prompt_tokens_details: {
        cache_write_tokens: 3,
        cache_write_tokens_details: { ttl_30m_tokens: 2, ttl_12h_tokens: 1 },
      },
      server_tool_use_details: { web_fetch_requests: 5 },
    })).toMatchObject({
      promptTokensDetails: {
        cacheWriteTokensDetails: { ttl30mTokens: 2, ttl12hTokens: 1 },
      },
      serverToolUseDetails: { webFetchRequests: 5 },
    });
    expect(InputTokensDetails$inboundSchema.parse({
      cached_tokens: 1,
      cache_write_tokens_details: { ttl_30m_tokens: 4, ttl_12h_tokens: 2 },
    })).toMatchObject({
      cacheWriteTokensDetails: { ttl30mTokens: 4, ttl12hTokens: 2 },
    });
    expect(InputVideo$outboundSchema.parse({
      type: 'input_video',
      videoUrl: 'https://example.com/v.mp4',
      videoMetadata: { fps: 2, startOffset: '0s', endOffset: '5s' },
    })).toMatchObject({
      video_metadata: { fps: 2, start_offset: '0s', end_offset: '5s' },
    });
    expect(InputAudio$outboundSchema.parse({
      type: 'input_audio',
      inputAudio: { audioUrl: 'https://example.com/a.wav' },
    })).toMatchObject({
      input_audio: { audio_url: 'https://example.com/a.wav' },
    });
    expect(SpeechRequest$outboundSchema.parse({
      model: 'tts-1',
      input: 'hello',
      outputDelivery: 'url',
    })).toMatchObject({
      output_delivery: 'url',
    });
  });
});
