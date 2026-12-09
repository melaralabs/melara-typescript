import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Melara } from "../../src/index.js";
import {
  BadRequestResponseError,
  ForbiddenResponseError,
  MelaraError,
  NotFoundResponseError,
  PaymentRequiredResponseError,
  RequestAbortedError,
  ServiceUnavailableResponseError,
  TooManyRequestsResponseError,
  UnauthorizedResponseError,
} from "../../src/models/errors/index.js";
import { connectRealtime } from "../../src/lib/realtime.js";

function writeWsTextFrame(socket: import("node:net").Socket, text: string): void {
  const payload = Buffer.from(text, "utf8");
  let header: Buffer;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  socket.write(Buffer.concat([header, payload]));
}

function readWsTextFrame(buf: Buffer): { text: string; consumed: number } | null {
  if (buf.length < 2) return null;
  if ((buf[0]! & 0x0f) !== 0x1) return null;
  const masked = (buf[1]! & 0x80) !== 0;
  let len = buf[1]! & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    offset = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    len = Number(buf.readBigUInt64BE(2));
    offset = 10;
  }
  const maskLen = masked ? 4 : 0;
  if (buf.length < offset + maskLen + len) return null;
  const payload = Buffer.alloc(len);
  if (masked) {
    const mask = buf.subarray(offset, offset + 4);
    const data = buf.subarray(offset + 4, offset + 4 + len);
    for (let i = 0; i < len; i++) {
      payload[i] = data[i]! ^ mask[i % 4]!;
    }
  } else {
    buf.copy(payload, 0, offset, offset + len);
  }
  return { text: payload.toString("utf8"), consumed: offset + maskLen + len };
}

async function drainAsyncIterable(stream: AsyncIterable<unknown>): Promise<number> {
  let count = 0;
  for await (const _item of stream) {
    count += 1;
  }
  return count;
}

describe("TypeScript SDK real-TCP HTTP, SSE, and Realtime wire contract", () => {
  let server: http.Server;
  let baseUrl = "";
  const counts = new Map<string, number>();
  const wsProtocolsSeen: string[] = [];
  const openSockets = new Set<import("node:net").Socket>();
  let onRetryAbortSent: (() => void) | null = null;

  beforeAll(async () => {
    queueMicrotask(() => {
      server.on("connection", (s) => {
        openSockets.add(s);
        s.on("close", () => openSockets.delete(s));
      });
    });
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const key = `${req.method} ${url.pathname}`;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);

      const chunks: Buffer[] = [];
      for await (const c of req) {
        chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      }
      const rawBody = Buffer.concat(chunks).toString("utf8");

      const sendJson = (status: number, body: unknown, headers: Record<string, string> = {}) => {
        const text = JSON.stringify(body);
        res.writeHead(status, {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(text)),
          ...headers,
        });
        res.end(text);
      };

      const sendOneByteSse = (payload: Buffer) => {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
        });
        let idx = 0;
        const pump = () => {
          if (idx >= payload.length) {
            res.end();
            return;
          }
          res.write(payload.subarray(idx, idx + 1));
          idx += 1;
          setImmediate(pump);
        };
        pump();
      };

      if (url.pathname === "/v1/chat/completions") {
        const parsed = JSON.parse(rawBody) as { model?: string; messages?: Array<{ content?: string }> };
        const model = parsed.model ?? "";
        if (model === "sse-1byte-crlf-bom-eof") {
          const c1 = JSON.stringify({
            id: "cmpl-ts-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model,
            choices: [{ index: 0, delta: { content: "Привет " }, finish_reason: null }],
          });
          const c2 = JSON.stringify({
            id: "cmpl-ts-1",
            object: "chat.completion.chunk",
            created: 1700000000,
            model,
            choices: [{ index: 0, delta: { content: "мир!" }, finish_reason: "stop" }],
          });
          const raw = Buffer.concat([
            Buffer.from([0xef, 0xbb, 0xbf]),
            Buffer.from(`data: ${c1}\r\n\r\ndata: ${c2}`, "utf8"),
          ]);
          sendOneByteSse(raw);
          return;
        }
        if (model === "sse-inline-rate-limit") {
          const frame = JSON.stringify({
            error: { code: "rate_limit_exceeded", message: "slow down" },
          });
          sendOneByteSse(Buffer.from(`data: ${frame}\r\n\r\n`, "utf8"));
          return;
        }
        if (model === "sse-inline-detail-403") {
          const frame = JSON.stringify({
            detail: { error: { code: "route_not_allowed", message: "forbidden" } },
          });
          sendOneByteSse(Buffer.from(`data: ${frame}\r\n\r\n`, "utf8"));
          return;
        }
        if (model === "sse-inline-400") {
          const frame = JSON.stringify({ error: { code: "invalid_request", message: "bad" } });
          sendOneByteSse(Buffer.from(`data: ${frame}\r\n\r\n`, "utf8"));
          return;
        }
        if (model === "sse-inline-401") {
          const frame = JSON.stringify({ error: { code: "unauthorized", message: "denied" } });
          sendOneByteSse(Buffer.from(`data: ${frame}\r\n\r\n`, "utf8"));
          return;
        }
        if (model === "sse-inline-503") {
          const frame = JSON.stringify({ error: { code: "service_unavailable", message: "busy" } });
          sendOneByteSse(Buffer.from(`data: ${frame}\r\n\r\n`, "utf8"));
          return;
        }
        if (model === "sse-inline-null-code") {
          const frame = JSON.stringify({ error: { code: null, message: "generic" } });
          sendOneByteSse(Buffer.from(`data: ${frame}\r\n\r\n`, "utf8"));
          return;
        }
        if (model === "retry-late-wakeup") {
          sendJson(503, { error: { code: 503, message: "late wakeup readable" } }, { "retry-after": "0.06" });
          return;
        }
        if (model === "retry-fractional") {
          if (count === 1) {
            sendJson(429, { error: { code: 429, message: "busy" } }, { "retry-after": "0.05" });
            return;
          }
          sendJson(200, {
            id: "cmpl-retry-ok",
            object: "chat.completion",
            created: 1700000000,
            model,
            choices: [{ index: 0, message: { role: "assistant", content: "retried-ok" }, finish_reason: "stop" }],
          });
          return;
        }
        if (model === "retry-abort-backoff") {
          sendJson(503, { error: { code: 503, message: "slow retry" } }, { "retry-after": "3" });
          onRetryAbortSent?.();
          return;
        }
        if (model === "final-invalid") {
          sendJson(502, { error: { code: "invalid_response", message: "final" } });
          return;
        }
        if (model.startsWith("err-")) {
          const status = Number(model.slice(4));
          sendJson(status, { error: { code: status, message: `err ${status}` } });
          return;
        }
        if (model === "large-echo") {
          const msg = parsed.messages?.[0]?.content ?? "";
          sendJson(200, {
            id: "cmpl-large",
            object: "chat.completion",
            created: 1700000000,
            model,
            choices: [{ index: 0, message: { role: "assistant", content: `len=${msg.length}` }, finish_reason: "stop" }],
          });
          return;
        }
      }

      if (url.pathname === "/v1/responses") {
        const parsed = JSON.parse(rawBody) as { model?: string };
        if (parsed.model === "responses-sse-inline-402") {
          const frame = JSON.stringify({ error: { code: "no_credits", message: "empty" } });
          sendOneByteSse(Buffer.from(`data: ${frame}\r\n\r\n`, "utf8"));
          return;
        }
        if (parsed.model === "responses-fusion-panel-failed") {
          const frame = JSON.stringify({
            type: "response.fusion_call.panel.failed",
            sequence_number: 1,
            item_id: "fc_panel_1",
            output_index: 0,
            model: "panel-a",
            error: "provider timed out",
          });
          sendOneByteSse(Buffer.from(`data: ${frame}\r\n\r\ndata: [DONE]\r\n\r\n`, "utf8"));
          return;
        }
      }

      if (url.pathname === "/v1/search") {
        const parsed = JSON.parse(rawBody) as { query?: string };
        sendJson(200, {
          id: "srch_ts_wire_1",
          object: "search",
          results: [
            {
              title: `Поиск ${parsed.query ?? ""}`,
              url: "https://пример.рф/page",
              snippet: "Кириллица",
            },
          ],
          usage: { queries: 1, content_pages: 0, cost: 0.01 },
        });
        return;
      }

      if (url.pathname === "/v1/realtime/client_secrets") {
        sendJson(200, { value: "ek_ts_wire_1", expires_at: 1800000000 });
        return;
      }

      sendJson(404, { error: { code: "not_found", message: "missing" } });
    });

    server.on("upgrade", (req, socket) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.searchParams.get("model") === "refuse-403") {
        socket.write("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
        socket.destroy();
        return;
      }
      const key = req.headers["sec-websocket-key"];
      const proto = String(req.headers["sec-websocket-protocol"] ?? "");
      wsProtocolsSeen.push(proto);
      const accept = crypto
        .createHash("sha1")
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64");
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Accept: ${accept}\r\n` +
          "Sec-WebSocket-Protocol: realtime\r\n\r\n",
      );
      let acc = Buffer.alloc(0);
      socket.on("data", (chunk: Buffer) => {
        acc = Buffer.concat([acc, chunk]);
        const frame = readWsTextFrame(acc);
        if (!frame) return;
        acc = acc.subarray(frame.consumed);
        const parsed = JSON.parse(frame.text) as { type?: string; text?: string };
        if (parsed.type === "drop") {
          socket.destroy();
          return;
        }
        writeWsTextFrame(socket, JSON.stringify({ type: "echo", text: parsed.text ?? "" }));
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}/v1`;
  });

  afterAll(async () => {
    for (const s of openSockets) {
      s.destroy();
    }
    openSockets.clear();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("streams 1-byte CRLF SSE with split BOM + unterminated EOF event and maps inline errors", async () => {
    const logged: string[] = [];
    const secret = "melara-ts-wire-bearer-4433";
    const client = new Melara({
      apiKey: secret,
      serverURL: baseUrl,
      debugLogger: {
        log: (...args: unknown[]) => logged.push(args.map(String).join(" ")),
        group: (...args: unknown[]) => logged.push(args.map(String).join(" ")),
        groupEnd: () => {},
      },
    });

    const stream = await client.chat.send({
      chatRequest: {
        model: "sse-1byte-crlf-bom-eof",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      },
    });
    const parts: string[] = [];
    for await (const chunk of stream) {
      const content = chunk.choices?.[0]?.delta?.content;
      if (typeof content === "string") parts.push(content);
    }
    expect(parts.join("")).toBe("Привет мир!");
    expect(logged.join("\n")).not.toContain(secret);
    expect(logged.join("\n")).toContain("[secure]");

    const rlStream = await client.chat.send({
      chatRequest: {
        model: "sse-inline-rate-limit",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      },
    });
    await expect(drainAsyncIterable(rlStream)).rejects.toBeInstanceOf(
      TooManyRequestsResponseError,
    );

    const detailStream = await client.chat.send({
      chatRequest: {
        model: "sse-inline-detail-403",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      },
    });
    await expect(drainAsyncIterable(detailStream)).rejects.toBeInstanceOf(
      ForbiddenResponseError,
    );

    for (const [m, ErrCls] of [
      ["sse-inline-400", BadRequestResponseError],
      ["sse-inline-401", UnauthorizedResponseError],
      ["sse-inline-503", ServiceUnavailableResponseError],
      ["sse-inline-null-code", MelaraError],
    ] as const) {
      const errStream = await client.chat.send({
        chatRequest: {
          model: m,
          messages: [{ role: "user", content: "hi" }],
          stream: true,
        },
      });
      await expect(drainAsyncIterable(errStream)).rejects.toBeInstanceOf(ErrCls);
    }

    const respStream = await client.responses.send({
      responsesRequest: {
        model: "responses-sse-inline-402",
        input: "hi",
        stream: true,
      },
    });
    if (Symbol.asyncIterator in respStream) {
      await expect(drainAsyncIterable(respStream)).rejects.toBeInstanceOf(
        PaymentRequiredResponseError,
      );
    } else {
      throw new Error("expected EventStream from responses.send");
    }

    const fusionStream = await client.responses.send({
      responsesRequest: {
        model: "responses-fusion-panel-failed",
        input: "hi",
        stream: true,
      },
    });
    if (Symbol.asyncIterator in fusionStream) {
      const seenEvents: Array<Record<string, unknown>> = [];
      for await (const ev of fusionStream) {
        seenEvents.push(ev as unknown as Record<string, unknown>);
      }
      expect(seenEvents.length).toBe(1);
      expect(seenEvents[0]?.["type"]).toBe("response.fusion_call.panel.failed");
      expect(seenEvents[0]?.["error"]).toBe("provider timed out");
    } else {
      throw new Error("expected EventStream from responses.send");
    }
  });

  it("handles fractional Retry-After, AbortSignal during backoff, error matrix, large payloads, and IDN search", async () => {
    const client = new Melara({
      apiKey: "melara-ts-retry-bearer",
      serverURL: baseUrl,
      retryConfig: {
        strategy: "backoff",
        backoff: { initialInterval: 10, maxInterval: 100, exponent: 2, maxElapsedTime: 5000 },
        retryConnectionErrors: true,
      },
    });

    counts.clear();
    const retried = await client.chat.send({
      chatRequest: {
        model: "retry-fractional",
        messages: [{ role: "user", content: "hi" }],
      },
    });
    expect(retried.choices?.[0]?.message?.content).toBe("retried-ok");
    expect(counts.get("POST /v1/chat/completions")).toBe(2);

    counts.clear();
    const controller = new AbortController();
    onRetryAbortSent = () => {
      setTimeout(() => controller.abort(), 30);
    };
    const started = Date.now();
    try {
      await expect(
        client.chat.send(
          {
            chatRequest: {
              model: "retry-abort-backoff",
              messages: [{ role: "user", content: "hi" }],
            },
          },
          { signal: controller.signal },
        ),
      ).rejects.toBeInstanceOf(RequestAbortedError);
    } finally {
      onRetryAbortSent = null;
    }
    expect(counts.get("POST /v1/chat/completions")).toBe(1);
    expect(Date.now() - started).toBeLessThan(1200);

    await expect(
      client.chat.send(
        {
          chatRequest: {
            model: "retry-late-wakeup",
            messages: [{ role: "user", content: "hi" }],
          },
        },
        {
          retries: {
            strategy: "backoff",
            backoff: { initialInterval: 10, maxInterval: 100, exponent: 2, maxElapsedTime: 65 },
            retryConnectionErrors: true,
          },
        },
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableResponseError);

    counts.clear();
    await expect(
      client.chat.send({
        chatRequest: {
          model: "final-invalid",
          messages: [{ role: "user", content: "hi" }],
        },
      }),
    ).rejects.toThrow();
    expect(counts.get("POST /v1/chat/completions")).toBe(1);

    const matrix: Array<[number, new (...args: never[]) => Error]> = [
      [400, BadRequestResponseError],
      [401, UnauthorizedResponseError],
      [402, PaymentRequiredResponseError],
      [403, ForbiddenResponseError],
      [404, NotFoundResponseError],
      [429, TooManyRequestsResponseError],
      [503, ServiceUnavailableResponseError],
    ];
    for (const [status, ErrClass] of matrix) {
      await expect(
        client.chat.send(
          {
            chatRequest: {
              model: `err-${status}`,
              messages: [{ role: "user", content: "hi" }],
            },
          },
          { retries: { strategy: "none" } },
        ),
      ).rejects.toBeInstanceOf(ErrClass);
    }

    const large = "B".repeat(1_500_000);
    const largeRes = await client.chat.send({
      chatRequest: {
        model: "large-echo",
        messages: [{ role: "user", content: large }],
      },
    });
    expect(largeRes.choices?.[0]?.message?.content).toBe(`len=${large.length}`);

    const searchRes = await client.search.create({
      query: "тест поиска",
      includeDomains: ["пример.рф"],
    });
    expect(searchRes.results[0]?.url).toBe("https://пример.рф/page");
  });

  it("connects Realtime WS over real socket with client secret, UTF-8 frames, and upgrade refusal", async () => {
    const client = new Melara({ apiKey: "melara-ts-rt-bearer", serverURL: baseUrl });
    const secret = await client.realtime.clientSecrets.create({ model: "melara/live" });
    expect(secret.value).toBe("ek_ts_wire_1");

    const session = await connectRealtime({
      clientSecret: secret.value,
      url: secret.url,
    });
    const cyrillicPayload = "Привет-".repeat(1000);
    session.send({ type: "msg", text: cyrillicPayload });
    const received = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const iter = session[Symbol.asyncIterator]();
      iter.next().then(
        (res) => resolve((res.value ?? {}) as Record<string, unknown>),
        reject,
      );
    });
    expect(received["text"]).toBe(cyrillicPayload);
    session.close();
    expect(wsProtocolsSeen.some((p) => p.includes("openai-insecure-api-key.ek_ts_wire_1"))).toBe(true);

    const dropSession = await connectRealtime({
      clientSecret: secret.value,
      url: secret.url,
    });
    dropSession.send({ type: "drop" });
    const dropIter = dropSession[Symbol.asyncIterator]();
    await expect(dropIter.next()).rejects.toThrow(/1006/);

    await expect(
      connectRealtime({
        clientSecret: secret.value,
        url: secret.url.replace("melara%2Flive", "refuse-403"),
      }),
    ).rejects.toThrow();
  });
});
