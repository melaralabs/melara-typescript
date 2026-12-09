import { en } from "../locales/en.js";
import { SDK_METADATA, type SDKOptions, serverURLFromOptions } from "./config.js";
import { HTTPClient } from "./http.js";
import { combineSignals } from "./primitives.js";
import { defaultRetryConfig, retry, RETRY_STATUS_CODES, type RetryConfig } from "./retries.js";
import { extractSecurity, resolveGlobalSecurity } from "./security.js";

/** One Realtime protocol event. Its fields depend on the selected model and protocol version. */
export type RealtimeEvent = { type: string; [field: string]: unknown };

type RealtimeSocket = {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
};

/** A WebSocket constructor. Server connections need one that accepts `{ headers, protocols }`, as Node's does. */
export type RealtimeWebSocketConstructor = new (
  url: string,
  protocols?: string | string[] | { headers?: Record<string, string>; protocols?: string[] },
) => RealtimeSocket;

export type RealtimeConnectOptions = {
  model: string;
  signal?: AbortSignal;
  WebSocket?: RealtimeWebSocketConstructor;
};

export type RealtimeClientSecretOptions = {
  model: string;
  /** Seconds until the secret can no longer open a session. The gateway applies its own bounds. */
  expiresAfterSeconds?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  retries?: RetryConfig;
  headers?: Record<string, string>;
};

export type RealtimeClientSecret = {
  value: string;
  /** Unix time in seconds. */
  expiresAt?: number;
  /** The WebSocket address to open with this secret. */
  url: string;
};

export type RealtimeBrowserConnectOptions = {
  url: string;
  clientSecret: string;
  signal?: AbortSignal;
  WebSocket?: RealtimeWebSocketConstructor;
};

export class RealtimeError extends Error {
  constructor(message: string, readonly code?: number, readonly reason?: string) {
    super(message);
    this.name = "RealtimeError";
  }
}

const OPEN = 1;
const NORMAL_CLOSURES: ReadonlySet<number> = new Set([1000, 1005]);
/** Unread events a connection holds; past this it ends the session rather than let memory grow without bound. */
export const REALTIME_QUEUE_LIMIT = 4096;
const QUEUE_FULL_CLOSE = 4008;

/** An open Realtime session. Iterate it for server events; it ends when the socket closes. */
export class RealtimeConnection implements AsyncIterable<RealtimeEvent> {
  readonly #socket: RealtimeSocket;
  readonly #queue: RealtimeEvent[] = [];
  readonly #waiters: Array<(result: IteratorResult<RealtimeEvent>) => void> = [];
  #failure: RealtimeError | undefined;
  #ended = false;

  constructor(socket: RealtimeSocket) {
    this.#socket = socket;
    socket.onmessage = ({ data }) => {
      if (typeof data !== "string") return;
      let event: unknown;
      try {
        event = JSON.parse(data);
      } catch {
        return;
      }
      if (event === null || typeof event !== "object" || typeof (event as RealtimeEvent).type !== "string") return;
      const waiter = this.#waiters.shift();
      if (waiter) waiter({ value: event as RealtimeEvent, done: false });
      else if (this.#queue.length < REALTIME_QUEUE_LIMIT) this.#queue.push(event as RealtimeEvent);
      else if (!this.#failure) {
        this.#failure = new RealtimeError(en.realtimeQueueFull(REALTIME_QUEUE_LIMIT), QUEUE_FULL_CLOSE);
        socket.close(QUEUE_FULL_CLOSE, "event_queue_full");
      }
    };
    socket.onclose = ({ code, reason }) => {
      this.#ended = true;
      if (!NORMAL_CLOSURES.has(code)) this.#failure ??= new RealtimeError(en.realtimeClosed(code, reason), code, reason);
      for (const waiter of this.#waiters.splice(0)) waiter({ value: undefined, done: true });
    };
  }

  /** The close error, once the session ended abnormally. */
  get error(): RealtimeError | undefined {
    return this.#failure;
  }

  send(event: RealtimeEvent): void {
    if (this.#socket.readyState !== OPEN) throw new RealtimeError(en.realtimeNotOpen);
    this.#socket.send(JSON.stringify(event));
  }

  close(code = 1000, reason?: string): void {
    this.#socket.close(code, reason);
  }

  async next(): Promise<IteratorResult<RealtimeEvent>> {
    const queued = this.#queue.shift();
    if (queued) return { value: queued, done: false };
    if (this.#ended) {
      if (this.#failure) throw this.#failure;
      return { value: undefined, done: true };
    }
    const result = await new Promise<IteratorResult<RealtimeEvent>>(resolve => this.#waiters.push(resolve));
    if (result.done && this.#failure) throw this.#failure;
    return result;
  }

  [Symbol.asyncIterator](): AsyncIterator<RealtimeEvent> {
    return {
      next: () => this.next(),
      return: async () => {
        this.close();
        return { value: undefined, done: true };
      },
    };
  }
}

const WS_SUBPROTOCOL_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export function realtimeURL(baseURL: string | URL, model: string): string {
  let url: URL;
  try {
    url = new URL(baseURL);
  } catch {
    throw new RealtimeError(en.invalidRealtimeUrl);
  }
  if (
    url.protocol !== "http:" &&
    url.protocol !== "https:" &&
    url.protocol !== "ws:" &&
    url.protocol !== "wss:"
  ) {
    throw new RealtimeError(en.invalidRealtimeUrl);
  }
  url.protocol = url.protocol === "http:" || url.protocol === "ws:" ? "ws:" : "wss:";
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/realtime`;
  url.search = "";
  url.searchParams.set("model", model);
  return url.toString();
}

function validateRealtimeUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new RealtimeError(en.invalidRealtimeUrl);
  }
  if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
    throw new RealtimeError(en.invalidRealtimeUrl);
  }
  return parsed.toString();
}

function validateClientSecret(secret: string): string {
  if (!secret || !WS_SUBPROTOCOL_TOKEN_RE.test(secret)) {
    throw new RealtimeError(en.invalidClientSecret);
  }
  return secret;
}

function open(
  WebSocketImpl: RealtimeWebSocketConstructor | undefined,
  url: string,
  init: string[] | { headers: Record<string, string>; protocols: string[] },
  signal: AbortSignal | undefined,
): Promise<RealtimeConnection> {
  const Impl = WebSocketImpl ?? (globalThis as { WebSocket?: RealtimeWebSocketConstructor }).WebSocket;
  if (!Impl) return Promise.reject(new RealtimeError(en.realtimeWebSocketUnavailable));
  if (signal?.aborted) return Promise.reject(new RealtimeError(en.requestAbortedByClient));
  return new Promise((resolve, reject) => {
    let settled = false;
    let errorTimer: ReturnType<typeof setTimeout> | undefined;
    const socket = new Impl(url, init);
    const cleanup = () => {
      signal?.removeEventListener("abort", abort);
      if (errorTimer !== undefined) {
        clearTimeout(errorTimer);
        errorTimer = undefined;
      }
    };
    const abort = () => socket.close(1000);
    signal?.addEventListener("abort", abort, { once: true });
    socket.onerror = () => {
      if (settled || errorTimer !== undefined) return;
      errorTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new RealtimeError(signal?.aborted ? en.requestAbortedByClient : en.realtimeConnectionError));
      }, 25);
    };
    socket.onopen = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(new RealtimeConnection(socket));
    };
    socket.onclose = ({ code, reason }) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new RealtimeError(signal?.aborted ? en.requestAbortedByClient : en.realtimeClosed(code, reason), code, reason));
    };
  });
}

async function authorizationHeaders(options: SDKOptions): Promise<Record<string, string>> {
  const key = await extractSecurity(options.apiKey);
  const authorization = resolveGlobalSecurity(key == null ? {} : { apiKey: key })?.headers["Authorization"];
  if (!authorization) throw new RealtimeError(en.apiKeyMissing);
  return Object.fromEntries(
    Object.entries({
      Authorization: authorization,
      "User-Agent": options.userAgent ?? SDK_METADATA.userAgent,
      "X-Melara-App-Name": options.appTitle,
      "X-Melara-App-Url": options.httpReferer,
    }).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""),
  );
}

/** Opens a Realtime session from a trusted server with the client's API key. */
export async function connectRealtimeServer(options: SDKOptions, request: RealtimeConnectOptions): Promise<RealtimeConnection> {
  const baseURL = serverURLFromOptions(options);
  if (!baseURL) throw new RealtimeError(en.noServerUrlConfigured);
  const headers = await authorizationHeaders(options);
  return open(request.WebSocket, realtimeURL(baseURL, request.model), { headers, protocols: ["realtime"] }, request.signal);
}

export function connectRealtime(request: RealtimeBrowserConnectOptions): Promise<RealtimeConnection> {
  let validUrl: string;
  let validSecret: string;
  try {
    validUrl = validateRealtimeUrl(request.url);
    validSecret = validateClientSecret(request.clientSecret);
  } catch (err) {
    return Promise.reject(err);
  }
  return open(request.WebSocket, validUrl, ["realtime", `openai-insecure-api-key.${validSecret}`], request.signal);
}

export async function createRealtimeClientSecret(
  options: SDKOptions,
  request: RealtimeClientSecretOptions,
): Promise<RealtimeClientSecret> {
  const baseURL = serverURLFromOptions(options);
  if (!baseURL) throw new RealtimeError(en.noServerUrlConfigured);
  const endpoint = new URL(`${baseURL.toString().replace(/\/+$/, "")}/realtime/client_secrets`);
  const body = {
    session: { type: "realtime", model: request.model },
    ...(request.expiresAfterSeconds === undefined
      ? {}
      : { expires_after: { anchor: "created_at", seconds: request.expiresAfterSeconds } }),
  };
  const headers = new Headers({
    ...(await authorizationHeaders(options)),
    "Content-Type": "application/json",
    Accept: "application/json",
    ...request.headers,
  });
  const legacyTitle = headers.get("X-Title");
  const legacyReferer = headers.get("HTTP-Referer");
  if (!headers.has("X-Melara-App-Name") && legacyTitle !== null) {
    headers.set("X-Melara-App-Name", legacyTitle);
  }
  if (!headers.has("X-Melara-App-Url") && legacyReferer !== null) {
    headers.set("X-Melara-App-Url", legacyReferer);
  }
  headers.delete("X-Title");
  headers.delete("HTTP-Referer");

  const httpClient = options.httpClient ?? new HTTPClient();
  const timeoutMs = request.timeoutMs ?? options.timeoutMs;
  const retryConfig = request.retries ?? options.retryConfig ?? defaultRetryConfig();
  const bodyText = JSON.stringify(body);
  const response = await retry(
    async () => {
      const timeoutSignal = timeoutMs != null && timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
      const combined = combineSignals(request.signal, timeoutSignal) ?? timeoutSignal ?? request.signal;
      return httpClient.request(new Request(endpoint, {
        method: "POST",
        headers,
        body: bodyText,
        ...(combined ? { signal: combined } : {}),
      }));
    },
    {
      config: retryConfig,
      statusCodes: RETRY_STATUS_CODES,
      signal: request.signal,
    },
  );
  const text = await response.text();
  if (!response.ok) throw new RealtimeError(en.realtimeClientSecretFailed(response.status), response.status, text);
  let payload: { value?: unknown; expires_at?: unknown };
  try {
    payload = JSON.parse(text);
  } catch {
    throw new RealtimeError(en.unexpectedResponseTypeFromApi, response.status);
  }
  if (typeof payload.value !== "string" || payload.value === "") throw new RealtimeError(en.unexpectedResponseTypeFromApi, response.status);
  return {
    value: payload.value,
    ...(typeof payload.expires_at === "number" ? { expiresAt: payload.expires_at } : {}),
    url: realtimeURL(baseURL, request.model),
  };
}
