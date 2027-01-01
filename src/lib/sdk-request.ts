import { en } from "../locales/en.js";
import { matchStatusCode } from "./http.js";
import { defaultRetryConfig, RETRY_STATUS_CODES } from "./retries.js";
import { ClientSDK, getResponseAbortSignal, type RequestOptions } from "./sdks.js";
import { extractSecurity, resolveGlobalSecurity } from "./security.js";
import { mapStatusError } from "./status-errors.js";
import { InvalidRequestError, RequestAbortedError, RequestTimeoutError } from "../models/errors/httpclienterrors.js";
import { ResponseValidationError } from "../models/errors/responsevalidationerror.js";
import { PROVIDER_OPTIONS_KEY_REMAP } from "../models/provideroptions.js";

const ignoreStreamCancelError = (err: unknown): void => {
  void err;
};

export async function readBodyWithSignal<T>(
  response: Response,
  read: () => Promise<T>,
): Promise<T> {
  const signal = getResponseAbortSignal(response);
  if (!signal) {
    return read();
  }
  if (signal.aborted) {
    void response.body?.cancel().catch(ignoreStreamCancelError);
    const isTimeout = signal.reason instanceof Error && signal.reason.name === "TimeoutError";
    throw isTimeout
      ? new RequestTimeoutError(en.requestTimedOut, { cause: signal.reason })
      : new RequestAbortedError(en.requestAbortedByClient, { cause: signal.reason });
  }
  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<never>((_, reject) => {
    onAbort = () => {
      void response.body?.cancel().catch(ignoreStreamCancelError);
      const isTimeout = signal.reason instanceof Error && signal.reason.name === "TimeoutError";
      reject(
        isTimeout
          ? new RequestTimeoutError(en.requestTimedOut, { cause: signal.reason })
          : new RequestAbortedError(en.requestAbortedByClient, { cause: signal.reason }),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const work = read();
    work.catch(ignoreStreamCancelError);
    return await Promise.race([work, abortPromise]);
  } finally {
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

export type RequestSpec = {
  operationID: string;
  method: "GET" | "POST" | "DELETE";
  path: string;
  query?: string | undefined;
  body?: RequestInit["body"] | undefined;
  contentType?: string | undefined;
  accept?: string | undefined;
  followAliasRedirect?: boolean | undefined;
  headers?: Record<string, string> | undefined;
};

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const MAX_COMPARE_DEPTH = 32;
const PROVIDER_CAMEL_TO_SNAKE: ReadonlyArray<readonly [string, string]> = [
  ["dataCollection", "data_collection"],
  ["enforceDistillableText", "enforce_distillable_text"],
  ["maxPrice", "max_price"],
  ["preferredMaxLatency", "preferred_max_latency"],
  ["preferredMinThroughput", "preferred_min_throughput"],
  ["requireParameters", "require_parameters"],
  ["verifiedZdr", "verified_zdr"],
];
const PROVIDER_OPTIONS_SLUG_PAIRS: ReadonlyArray<readonly [string, string]> =
  Object.entries(PROVIDER_OPTIONS_KEY_REMAP);

function deepEqualBounded(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (depth > MAX_COMPARE_DEPTH) {
    return false;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, idx) => deepEqualBounded(item, b[idx], depth + 1));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    return (
      aKeys.length === bKeys.length
      && aKeys.every((key) => Object.hasOwn(b, key) && deepEqualBounded(a[key], b[key], depth + 1))
    );
  }
  return false;
}

function remapCamelPairs(
  source: Record<string, unknown>,
  pairs: ReadonlyArray<readonly [string, string]>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...source };
  for (const [camelKey, snakeKey] of pairs) {
    if (!Object.hasOwn(source, camelKey)) {
      continue;
    }
    const camelVal = source[camelKey];
    const hasSnake = Object.hasOwn(source, snakeKey);
    const snakeVal = hasSnake ? source[snakeKey] : undefined;
    if (
      hasSnake
      && snakeVal !== undefined
      && camelVal !== undefined
      && !deepEqualBounded(snakeVal, camelVal)
    ) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    delete next[camelKey];
    if (snakeVal === undefined && camelVal !== undefined) {
      next[snakeKey] = camelVal;
    }
  }
  return next;
}

export function normalizeProviderObject(provider: unknown): unknown {
  if (provider === undefined || provider === null) {
    return provider;
  }
  if (!isPlainObject(provider)) {
    throw new InvalidRequestError(en.inputValidationFailed);
  }
  const normalized = remapCamelPairs(provider, PROVIDER_CAMEL_TO_SNAKE);
  if (isPlainObject(normalized["options"])) {
    normalized["options"] = remapCamelPairs(normalized["options"], PROVIDER_OPTIONS_SLUG_PAIRS);
  }
  const verifiedVal = normalized["verified_zdr"];
  if (verifiedVal !== undefined && verifiedVal !== null && typeof verifiedVal !== "boolean") {
    throw new InvalidRequestError(en.inputValidationFailed);
  }
  const zdrValue = normalized["zdr"];
  if (
    zdrValue !== undefined
    && zdrValue !== null
    && typeof zdrValue !== "boolean"
    && zdrValue !== "verified"
  ) {
    throw new InvalidRequestError(en.inputValidationFailed);
  }
  if (Object.hasOwn(normalized, "verified_zdr") && (verifiedVal === null || verifiedVal === undefined)) {
    delete normalized["verified_zdr"];
  }
  if (Object.hasOwn(normalized, "zdr") && (zdrValue === null || zdrValue === undefined)) {
    delete normalized["zdr"];
  }
  return normalized;
}

export function normalizeProviderInBody(
  body: Record<string, unknown>,
): Record<string, unknown> {
  if (!Object.hasOwn(body, "provider")) {
    return body;
  }
  const provider = body["provider"];
  if (provider === undefined || provider === null) {
    return body;
  }
  return { ...body, provider: normalizeProviderObject(provider) };
}

export function extensionForMime(mimeType: string): string {
  const mime = mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/webp") return "webp";
  if (mime === "image/gif") return "gif";
  if (mime === "video/mp4") return "mp4";
  if (mime === "video/webm") return "webm";
  if (mime === "video/quicktime") return "mov";
  return "png";
}

async function cancelBodyQuietly(
  body: ReadableStream<Uint8Array> | null,
): Promise<void> {
  if (!body) {
    return;
  }
  try {
    await body.cancel();
  } catch (cancelErr) {
    void cancelErr;
  }
}

export function assertEmptyQuery(options?: RequestOptions): void {
  if (!options?.serverURL) {
    return;
  }
  const url = typeof options.serverURL === "string"
    ? new URL(options.serverURL)
    : options.serverURL;
  if (url.search) {
    throw new InvalidRequestError(en.inputValidationFailed);
  }
}

export class BaseResource extends ClientSDK {
  protected async sendRaw(
    spec: RequestSpec,
    options?: RequestOptions,
  ): Promise<{ request: Request; response: Response }> {
    const base = options?.serverURL ?? this._baseURL ?? undefined;
    if (!base) {
      throw new InvalidRequestError(en.noBaseUrlProvidedForOperation);
    }

    const security = await extractSecurity(this._options.apiKey);
    const resolved = resolveGlobalSecurity(
      security == null ? {} : { apiKey: security },
    );
    const context = {
      options: this._options,
      baseURL: base.toString(),
      operationID: spec.operationID,
      oAuth2Scopes: null,
      resolvedSecurity: resolved,
      securitySource: this._options.apiKey,
      retryConfig: options?.retries
        || this._options.retryConfig
        || defaultRetryConfig(),
      retryCodes: options?.retryCodes
        ?? (spec.method === "POST" ? ["429"] : RETRY_STATUS_CODES),
    };

    const headers = new Headers();
    if (spec.accept) {
      headers.set("Accept", spec.accept);
    }
    if (spec.contentType) {
      headers.set("Content-Type", spec.contentType);
    }
    if (this._options.httpReferer) {
      headers.set("X-Melara-App-Url", this._options.httpReferer);
    }
    if (this._options.appTitle) {
      headers.set("X-Melara-App-Name", this._options.appTitle);
    }
    if (spec.headers) {
      for (const [k, v] of Object.entries(spec.headers)) {
        headers.set(k, v);
      }
    }

    const reqOptions = spec.followAliasRedirect
      ? { ...options, redirect: "manual" as const }
      : options;

    const buildAndSend = async (
      path: string,
      query?: string,
      method: RequestSpec["method"] = spec.method,
      body: RequestInit["body"] | undefined = spec.body,
      redirectMode?: RequestRedirect,
    ): Promise<{ request: Request; response: Response }> => {
      const effectiveOptions = redirectMode
        ? { ...options, redirect: redirectMode }
        : reqOptions;
      const built = this._createRequest(
        context,
        {
          security: resolved,
          method,
          baseURL: base,
          path,
          ...(query !== undefined && { query }),
          headers,
          ...(body !== undefined && { body }),
          ...(this._options.userAgent !== undefined && {
            userAgent: this._options.userAgent,
          }),
          timeoutMs: options?.timeoutMs ?? this._options.timeoutMs ?? -1,
        },
        effectiveOptions,
      );
      if (!built.ok) {
        throw built.error;
      }
      const sent = await this._do(built.value, {
        context,
        isErrorStatusCode: (status: number) =>
          matchStatusCode({ status } as Response, ["4XX", "5XX"]),
        retryConfig: context.retryConfig,
        retryCodes: context.retryCodes,
      });
      if (!sent.ok) {
        throw sent.error;
      }
      return { request: built.value, response: sent.value };
    };

    const resolveAllowedToolTarget = (
      rawUrl: string,
      requestUrl: string,
    ): URL | null => {
      const baseUrl = new URL(base.toString());
      const basePrefix = baseUrl.pathname.replace(/\/+$/, "");
      const toolsPrefix = `${basePrefix}/tools/`;
      const origin = new URL(requestUrl).origin;
      const target = new URL(rawUrl, requestUrl);
      if (target.origin !== origin || !target.pathname.startsWith(toolsPrefix)) {
        return null;
      }
      return target;
    };

    const throwInvalidRedirect = async (
      response: Response,
      request: Request,
      rawValue: string,
    ): Promise<never> => {
      await cancelBodyQuietly(response.body);
      throw new ResponseValidationError(en.responseValidationFailed, {
        response,
        request,
        body: "",
        cause: new Error(en.responseValidationFailed),
        rawValue,
        rawMessage: en.responseValidationFailed,
      });
    };

    let result = await buildAndSend(spec.path, spec.query);
    if (
      spec.followAliasRedirect
      && (result.response.type === "opaqueredirect" || result.response.status === 0)
    ) {
      await cancelBodyQuietly(result.response.body);
      result = await buildAndSend(
        spec.path,
        spec.query,
        spec.method,
        spec.body,
        "follow",
      );
      const finalUrl = result.response.url;
      if (!finalUrl || !resolveAllowedToolTarget(finalUrl, result.request.url)) {
        return throwInvalidRedirect(result.response, result.request, finalUrl);
      }
    } else if (spec.followAliasRedirect && result.response.status === 308) {
      const location = result.response.headers.get("location");
      if (location) {
        const baseUrl = new URL(base.toString());
        const basePrefix = baseUrl.pathname.replace(/\/+$/, "");
        const target = resolveAllowedToolTarget(location, result.request.url);
        if (!target) {
          return throwInvalidRedirect(result.response, result.request, location);
        }
        await cancelBodyQuietly(result.response.body);
        const nextPath = target.pathname.slice(basePrefix.length).replace(/^\/+/, "");
        result = await buildAndSend(nextPath, target.search.slice(1) || undefined);
      }
    }
    return result;
  }

  protected async sendJson<T = Record<string, unknown>>(
    spec: RequestSpec,
    options?: RequestOptions,
    validate?: (parsed: unknown) => T | null,
  ): Promise<T> {
    const { request, response } = await this.sendRaw(
      { accept: "application/json", ...spec },
      options,
    );
    const text = await readBodyWithSignal(response, () => response.text());
    if (!response.ok) {
      throw mapStatusError(response, request, text);
    }
    if (response.status === 204 || text.trim() === "") {
      return undefined as T;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new ResponseValidationError(en.responseValidationFailed, {
        response,
        request,
        body: text,
        cause: err,
        rawValue: text,
        rawMessage: en.responseValidationFailed,
      });
    }
    if (validate) {
      const validated = validate(parsed);
      if (validated === null) {
        throw new ResponseValidationError(en.responseValidationFailed, {
          response,
          request,
          body: text,
          cause: new Error(en.responseValidationFailed),
          rawValue: parsed,
          rawMessage: en.responseValidationFailed,
        });
      }
      return validated;
    }
    return parsed as T;
  }

  protected async sendSse(
    spec: RequestSpec,
    options?: RequestOptions,
  ): Promise<ReadableStream<Uint8Array>> {
    const { request, response } = await this.sendRaw(
      { accept: "text/event-stream", ...spec },
      options,
    );
    if (!response.ok) {
      const text = await readBodyWithSignal(response, () => response.text());
      throw mapStatusError(response, request, text);
    }
    if (!response.body) {
      throw new InvalidRequestError(en.responseNotAvailable);
    }
    return response.body;
  }

  protected async sendBinary(
    spec: RequestSpec,
    options?: RequestOptions,
  ): Promise<{ data: Uint8Array; contentType: string | null }> {
    const { request, response } = await this.sendRaw(spec, options);
    if (!response.ok) {
      const text = await readBodyWithSignal(response, () => response.text());
      throw mapStatusError(response, request, text);
    }
    const buffer = new Uint8Array(
      await readBodyWithSignal(response, () => response.arrayBuffer()),
    );
    return {
      data: buffer,
      contentType: response.headers.get("content-type"),
    };
  }
}
