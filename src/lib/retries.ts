import { en } from "../locales/en.js";
import { isConnectionError, isTimeoutError } from "./http.js";

export type BackoffStrategy = {
  initialInterval: number;
  maxInterval: number;
  exponent: number;
  maxElapsedTime: number;
};

const defaultBackoff: BackoffStrategy = {
  initialInterval: 500,
  maxInterval: 4000,
  exponent: 2,
  maxElapsedTime: 10000,
};

export type RetryConfig =
  | { strategy: "none" }
  | {
      strategy: "backoff";
      backoff?: BackoffStrategy;
      retryConnectionErrors?: boolean;
    };

// One default for every operation: a paid request is never re-sent for an hour.
// A new object per call, because request hooks can edit the one they are handed.
export function defaultRetryConfig(): RetryConfig {
  return {
    strategy: "backoff",
    backoff: { ...defaultBackoff },
    retryConnectionErrors: true,
  };
}

export const RETRY_STATUS_CODES = ["429", "500", "502", "503"];
const FINAL_ERROR_CODES = new Set(["invalid_response"]);
const NOT_SENT_CODES = new Set([
  "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT",
  "ConnectionRefused",
]);

/**
 * PermanentError is an error that is not recoverable. Throwing this error will
 * cause a retry loop to terminate.
 */
export class PermanentError extends Error {
  /** The underlying cause of the error. */
  override readonly cause: unknown;

  constructor(message: string, options?: { cause?: unknown }) {
    let msg = message;
    if (options?.cause) {
      msg += `: ${options.cause}`;
    }

    super(msg, options);
    this.name = "PermanentError";
    // In older runtimes, the cause field would not have been assigned through
    // the super() call.
    if (typeof this.cause === "undefined") {
      this.cause = options?.cause;
    }

    Object.setPrototypeOf(this, PermanentError.prototype);
  }
}

/**
 * TemporaryError is an error is used to signal that an HTTP request can be
 * retried as part of a retry loop. If retry attempts are exhausted and this
 * error is thrown, the response will be returned to the caller.
 */
export class TemporaryError extends Error {
  response: Response;

  constructor(message: string, response: Response) {
    super(message);
    this.response = response;
    this.name = "TemporaryError";

    Object.setPrototypeOf(this, TemporaryError.prototype);
  }
}

export async function retry(
  fetchFn: () => Promise<Response>,
  options: {
    config: RetryConfig;
    statusCodes: string[];
    signal?: AbortSignal | undefined;
  },
): Promise<Response> {
  switch (options.config.strategy) {
    case "backoff":
      return retryBackoff(
        wrapFetcher(fetchFn, {
          statusCodes: options.statusCodes,
          retryConnectionErrors: options.config.retryConnectionErrors ?? true,
        }),
        options.config.backoff ?? defaultBackoff,
        options.signal,
      );
    default:
      return await fetchFn();
  }
}

function wrapFetcher(
  fn: () => Promise<Response>,
  options: {
    statusCodes: string[];
    retryConnectionErrors: boolean;
  },
): () => Promise<Response> {
  return async () => {
    try {
      const res = await fn();
      if (isRetryableResponse(res, options.statusCodes) && !(await isFinal(res))) {
        throw new TemporaryError(
          en.responseFailedWithRetryableStatusCode,
          res,
        );
      }

      return res;
    } catch (err: unknown) {
      if (err instanceof TemporaryError) {
        throw err;
      }

      if (options.retryConnectionErrors && neverSent(err)) {
        throw err;
      }

      throw new PermanentError(en.permanentError, { cause: err });
    }
  };
}

async function isFinal(res: Response): Promise<boolean> {
  let body: unknown;
  try {
    body = await res.clone().json();
  } catch {
    return false;
  }
  if (typeof body !== "object" || body == null) {
    return false;
  }
  const detail = (body as { detail?: unknown }).detail;
  return [body, detail].some((holder) => {
    const error = typeof holder === "object" && holder != null ? (holder as { error?: unknown }).error : undefined;
    const code = typeof error === "object" && error != null ? (error as { code?: unknown }).code : undefined;
    // The image endpoint answers code "502" and names the final code only inside the message.
    const message = typeof error === "object" && error != null ? (error as { message?: unknown }).message : undefined;
    return (typeof code === "string" && FINAL_ERROR_CODES.has(code))
      || (typeof message === "string" && [...FINAL_ERROR_CODES].some((final) => message.includes(`'${final}'`)));
  });
}

function neverSent(err: unknown): boolean {
  if (!isConnectionError(err) || isTimeoutError(err)) {
    return false;
  }
  return hasNotSentCode(err) || hasNotSentCode((err as { cause?: unknown }).cause);
}

function hasNotSentCode(value: unknown): boolean {
  if (typeof value !== "object" || value == null) {
    return false;
  }
  const code = (value as { code?: unknown }).code;
  if (typeof code === "string" && NOT_SENT_CODES.has(code)) {
    return true;
  }
  const errors = (value as { errors?: unknown }).errors;
  return Array.isArray(errors) && errors.length > 0 && errors.every(hasNotSentCode);
}

const codeRangeRE = new RegExp("^[0-9]xx$", "i");

function isRetryableResponse(res: Response, statusCodes: string[]): boolean {
  const actual = `${res.status}`;

  return statusCodes.some((code) => {
    if (!codeRangeRE.test(code)) {
      return code === actual;
    }

    const expectFamily = code.charAt(0);
    if (!expectFamily) {
      throw new Error(en.invalidStatusCodeRange);
    }

    const actualFamily = actual.charAt(0);
    if (!actualFamily) {
      throw new Error(en.invalidResponseStatusCode(actual));
    }

    return actualFamily === expectFamily;
  });
}

async function retryBackoff(
  fn: () => Promise<Response>,
  strategy: BackoffStrategy,
  signal?: AbortSignal,
): Promise<Response> {
  const { maxElapsedTime, initialInterval, exponent, maxInterval } = strategy;

  const start = Date.now();
  let x = 0;

  while (true) {
    try {
      const res = await fn();
      return res;
    } catch (err: unknown) {
      if (err instanceof PermanentError) {
        throw err.cause;
      }
      const elapsed = Date.now() - start;
      if (elapsed > maxElapsedTime) {
        if (err instanceof TemporaryError) {
          return err.response;
        }

        throw err;
      }

      let d = err instanceof TemporaryError ? retryIntervalFromResponse(err.response) : 0;
      if (d <= 0) {
        d = Math.min(initialInterval * Math.pow(exponent, x) + Math.random() * 1000, maxInterval);
      }
      if (elapsed + d > maxElapsedTime) {
        if (err instanceof TemporaryError) {
          return err.response;
        }

        throw err;
      }

      try {
        await delay(d, signal);
      } catch (delayErr) {
        if (err instanceof TemporaryError) {
          void err.response.body?.cancel().catch(() => {});
        }
        throw delayErr;
      }
      // A wait can end late: nothing is sent once the time limit has passed.
      if (Date.now() - start > maxElapsedTime) {
        if (err instanceof TemporaryError) {
          return err.response;
        }

        throw err;
      }

      if (err instanceof TemporaryError) {
        void err.response.body?.cancel().catch(() => {});
      }

      x++;
    }
  }
}

function retryIntervalFromResponse(res: Response): number {
  const retryAfterMsVal = res.headers.get("retry-after-ms")?.trim() || "";
  if (retryAfterMsVal) {
    const parsedMs = Number(retryAfterMsVal);
    if (Number.isFinite(parsedMs) && parsedMs >= 0) {
      return parsedMs;
    }
  }

  const retryVal = res.headers.get("retry-after")?.trim() || "";
  if (!retryVal) {
    return 0;
  }

  const parsedNumber = Number(retryVal);
  if (Number.isFinite(parsedNumber) && parsedNumber >= 0) {
    return Math.round(parsedNumber * 1000);
  }

  const parsedDate = Date.parse(retryVal);
  if (Number.isInteger(parsedDate)) {
    const deltaMS = parsedDate - Date.now();
    return deltaMS > 0 ? Math.ceil(deltaMS) : 0;
  }

  return 0;
}

async function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException(en.operationAborted, "AbortError");
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException(en.operationAborted, "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
