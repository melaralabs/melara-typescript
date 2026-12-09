import { createHash } from 'node:crypto';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectRealtime, HTTPClient, REALTIME_QUEUE_LIMIT, RealtimeError, realtimeURL, ServerList } from '../../src/index.js';
import { Melara } from '../../src/sdk/sdk.js';

const KEY = ['test', 'realtime', 'key'].join('-');

class FakeSocket {
  static last: FakeSocket | undefined;
  readyState = 0;
  sent: string[] = [];
  closedWith: [number | undefined, string | undefined] | undefined;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  constructor(readonly url: string, readonly init: unknown) {
    FakeSocket.last = this;
  }
  send(data: string) {
    this.sent.push(data);
  }
  close(code?: number, reason?: string) {
    this.closedWith = [code, reason];
    this.finish(code ?? 1000, reason ?? '');
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  receive(data: unknown) {
    this.onmessage?.({ data });
  }
  finish(code: number, reason = '') {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

function client(options: ConstructorParameters<typeof Melara>[0] = {}) {
  return new Melara({ apiKey: KEY, appTitle: 'Example', httpReferer: 'https://example.com', ...options });
}

async function nextSocket(before: FakeSocket | undefined): Promise<FakeSocket> {
  await vi.waitFor(() => expect(FakeSocket.last).not.toBe(before));
  return FakeSocket.last;
}

async function connected(options: ConstructorParameters<typeof Melara>[0] = {}) {
  const before = FakeSocket.last;
  const pending = client(options).realtime.connect({ model: 'voice-model', WebSocket: FakeSocket as never });
  const socket = await nextSocket(before);
  socket.open();
  return [await pending, socket] as const;
}

describe('Realtime', () => {
  it('opens the default host with the key in a header, never in the address', async () => {
    const [, socket] = await connected();
    const url = new URL(socket.url);
    expect(`${url.protocol}//${url.host}${url.pathname}`).toBe(realtimeURL(ServerList.production, 'x').split('?')[0]);
    expect(url.protocol).toBe('wss:');
    expect(url.pathname).toBe('/v1/realtime');
    expect(url.searchParams.get('model')).toBe('voice-model');
    expect(socket.url).not.toContain(KEY);
    expect(socket.init).toEqual({
      protocols: ['realtime'],
      headers: {
        Authorization: `Bearer ${KEY}`,
        'User-Agent': expect.stringContaining('@melara/sdk/'),
        'X-Melara-App-Name': 'Example',
        'X-Melara-App-Url': 'https://example.com',
      },
    });
  });

  it('follows an explicit server URL and keeps plain HTTP bases on ws', async () => {
    const [, socket] = await connected({ serverURL: 'http://127.0.0.1:4300/v1/' });
    expect(socket.url).toBe('ws://127.0.0.1:4300/v1/realtime?model=voice-model');
  });

  it('refuses to connect without a key', async () => {
    const pending = new Melara({ serverURL: 'http://127.0.0.1:9/v1' }).realtime.connect({
      model: 'voice-model',
      WebSocket: FakeSocket as never,
    });
    await expect(pending).rejects.toBeInstanceOf(RealtimeError);
  });

  it('streams JSON events, sends JSON and ends on a normal close', async () => {
    const [session, socket] = await connected();
    session.send({ type: 'session.update', session: { instructions: 'Be brief.' } });
    expect(JSON.parse(socket.sent[0]!)).toEqual({ type: 'session.update', session: { instructions: 'Be brief.' } });
    socket.receive('{"type":"session.created"}');
    socket.receive('not json');
    socket.receive('{"no":"type"}');
    socket.receive(new Uint8Array([1, 2]));
    socket.receive('{"type":"response.done","response":{"status":"completed"}}');
    socket.finish(1000);
    const events = [];
    for await (const event of session) events.push(event.type);
    expect(events).toEqual(['session.created', 'response.done']);
    expect(session.error).toBeUndefined();
    expect(() => session.send({ type: 'response.create' })).toThrow(RealtimeError);
  });

  it('ends a session the caller stops reading instead of queueing events without bound', async () => {
    const [session, socket] = await connected();
    for (let index = 0; index <= REALTIME_QUEUE_LIMIT; index += 1) socket.receive('{"type":"response.output_audio.delta"}');
    expect(socket.closedWith?.[0]).toBe(4008);
    let read = 0;
    const draining = (async () => {
      for await (const _event of session) read += 1;
    })();
    await expect(draining).rejects.toMatchObject({ name: 'RealtimeError', code: 4008 });
    expect(read).toBe(REALTIME_QUEUE_LIMIT);
  });

  it('surfaces a policy close with its code and reason', async () => {
    const [session, socket] = await connected();
    const reading = session.next();
    socket.finish(1008, 'credential_withdrawn');
    await expect(reading).rejects.toMatchObject({ name: 'RealtimeError', code: 1008, reason: 'credential_withdrawn' });
  });

  it('rejects when the server refuses the upgrade', async () => {
    const before = FakeSocket.last;
    const pending = client().realtime.connect({ model: 'voice-model', WebSocket: FakeSocket as never });
    (await nextSocket(before)).finish(1006);
    await expect(pending).rejects.toMatchObject({ code: 1006 });
  });

  it('closes the socket when the caller aborts while connecting', async () => {
    const before = FakeSocket.last;
    const controller = new AbortController();
    const pending = client().realtime.connect({ model: 'voice-model', WebSocket: FakeSocket as never, signal: controller.signal });
    const socket = await nextSocket(before);
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(RealtimeError);
    expect(socket.closedWith?.[0]).toBe(1000);
  });

  it('does not open a socket for an already aborted signal', async () => {
    const before = FakeSocket.last;
    const pending = client().realtime.connect({ model: 'voice-model', WebSocket: FakeSocket as never, signal: AbortSignal.abort() });
    await expect(pending).rejects.toBeInstanceOf(RealtimeError);
    expect(FakeSocket.last).toBe(before);
  });

  it('creates a client secret through the client transport', async () => {
    const requests: Request[] = [];
    const secret = await client({
      serverURL: 'https://gateway.example/v1',
      httpClient: new HTTPClient({
        fetcher: async input => {
          requests.push(input as Request);
          return Response.json({ value: 'short-lived', expires_at: 1_900_000_000, session: { model: 'voice-model' } });
        },
      }),
    }).realtime.clientSecrets.create({ model: 'voice-model', expiresAfterSeconds: 120 });
    expect(secret).toEqual({
      value: 'short-lived',
      expiresAt: 1_900_000_000,
      url: 'wss://gateway.example/v1/realtime?model=voice-model',
    });
    expect(requests[0]!.url).toBe('https://gateway.example/v1/realtime/client_secrets');
    expect(requests[0]!.headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(await requests[0]!.json()).toEqual({
      session: { type: 'realtime', model: 'voice-model' },
      expires_after: { anchor: 'created_at', seconds: 120 },
    });
  });

  it('reports a refused client secret with its status', async () => {
    const pending = client({
      httpClient: new HTTPClient({ fetcher: async () => Response.json({ error: { code: 'plan_key' } }, { status: 403 }) }),
    }).realtime.clientSecrets.create({ model: 'voice-model' });
    await expect(pending).rejects.toMatchObject({ name: 'RealtimeError', code: 403 });
  });

  it('opens a browser session with the secret as a subprotocol and no headers', async () => {
    const before = FakeSocket.last;
    const pending = connectRealtime({
      url: 'wss://gateway.example/v1/realtime?model=voice-model',
      clientSecret: 'short-lived',
      WebSocket: FakeSocket as never,
    });
    const socket = await nextSocket(before);
    socket.open();
    await pending;
    expect(socket.url).toBe('wss://gateway.example/v1/realtime?model=voice-model');
    expect(socket.init).toEqual(['realtime', 'openai-insecure-api-key.short-lived']);
  });
});

describe('Realtime over a real socket', () => {
  let close: (() => void) | undefined;
  afterEach(() => close?.());

  function textFrame(text: string): Buffer {
    const body = Buffer.from(text);
    return Buffer.concat([Buffer.from([0x81, body.length]), body]);
  }

  function readClientText(chunk: Buffer): string {
    const length = chunk[1]! & 0x7f;
    const mask = chunk.subarray(2, 6);
    return Buffer.from(chunk.subarray(6, 6 + length).map((byte, index) => byte ^ mask[index % 4]!)).toString();
  }

  it('sends the key header through the runtime WebSocket and exchanges frames', async () => {
    const seen: { headers?: IncomingHttpHeaders; url?: string; received?: string } = {};
    const server = createServer();
    server.on('upgrade', (request, socket: Socket) => {
      seen.headers = request.headers;
      seen.url = request.url;
      const accept = createHash('sha1')
        .update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: realtime\r\n\r\n`,
      );
      socket.write(textFrame('{"type":"session.created"}'));
      socket.once('data', chunk => {
        seen.received = readClientText(chunk);
        socket.write(Buffer.from([0x88, 0x02, 0x03, 0xe8]));
        socket.end();
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    close = () => server.close();
    const { port } = server.address() as AddressInfo;
    const session = await client({ serverURL: `http://127.0.0.1:${port}/v1` }).realtime.connect({ model: 'voice-model' });
    const events = [];
    for await (const event of session) {
      events.push(event.type);
      session.send({ type: 'response.create' });
    }
    expect(seen.url).toBe('/v1/realtime?model=voice-model');
    expect(seen.headers?.authorization).toBe(`Bearer ${KEY}`);
    expect(seen.headers?.['sec-websocket-protocol']).toBe('realtime');
    expect(seen.headers?.['x-melara-app-name']).toBe('Example');
    expect(JSON.parse(seen.received!)).toEqual({ type: 'response.create' });
    expect(events).toEqual(['session.created']);
  });
});
