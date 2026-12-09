import { en } from "../locales/en.js";
import { matchStatusCode } from "../lib/http.js";
import { defaultRetryConfig, RETRY_STATUS_CODES } from "../lib/retries.js";
import { ClientSDK, RequestOptions } from "../lib/sdks.js";
import { extractSecurity, resolveGlobalSecurity } from "../lib/security.js";
import { mapStatusError } from "../lib/status-errors.js";
import { InvalidRequestError } from "../models/errors/httpclienterrors.js";
import { ResponseValidationError } from "../models/errors/responsevalidationerror.js";

export type SearchTimeRange = "day" | "week" | "month" | "year";
export type SearchTopic = "general" | "news" | "finance";
export type SearchDepth = "basic" | "deep";

export type SearchRequest = {
  query: string | Array<string>;
  maxResults?: number | undefined;
  includeDomains?: Array<string> | undefined;
  searchDomainFilter?: Array<string> | undefined;
  excludeDomains?: Array<string> | undefined;
  country?: string | undefined;
  recency?: SearchTimeRange | undefined;
  timeRange?: SearchTimeRange | undefined;
  topic?: SearchTopic | undefined;
  searchDepth?: SearchDepth | undefined;
  includeContent?: boolean | undefined;
  maxContentChars?: number | undefined;
};

export type SearchResult = {
  title: string;
  url: string;
  snippet: string;
  date?: string | null | undefined;
  lastUpdated?: string | null | undefined;
  content?: string | null | undefined;
  queryIndex?: number | null | undefined;
};

export type SearchUsage = {
  queries: number;
  contentPages: number;
  cost: number;
};

export type SearchResponse = {
  object: "search";
  id: string;
  results: Array<SearchResult>;
  usage: SearchUsage;
};

const TIME_RANGES = new Set<string>(["day", "week", "month", "year"]);
const TOPICS = new Set<string>(["general", "news", "finance"]);
const DEPTHS = new Set<string>(["basic", "deep"]);
const MAX_QUERIES = 5;
const MAX_QUERY_CHARS = 2048;
const MAX_DOMAINS = 20;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateQuery(query: unknown): string | Array<string> {
  if (typeof query === "string") {
    const trimmed = query.trim();
    if (!trimmed || Array.from(trimmed).length > MAX_QUERY_CHARS) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    return trimmed;
  }
  if (!Array.isArray(query) || query.length === 0 || query.length > MAX_QUERIES) {
    throw new InvalidRequestError(en.inputValidationFailed);
  }
  const cleaned: Array<string> = [];
  for (let i = 0; i < query.length; i++) {
    const item: unknown = query[i];
    if (typeof item !== "string") {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    const trimmed = item.trim();
    if (!trimmed || Array.from(trimmed).length > MAX_QUERY_CHARS) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    cleaned.push(trimmed);
  }
  return cleaned;
}

function validateDomains(value: unknown): Array<string> {
  if (!Array.isArray(value) || value.length > MAX_DOMAINS) {
    throw new InvalidRequestError(en.inputValidationFailed);
  }
  const cleaned: Array<string> = [];
  for (let i = 0; i < value.length; i++) {
    const item: unknown = value[i];
    if (typeof item !== "string" || !item.trim()) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    cleaned.push(item.trim());
  }
  return cleaned;
}

function validateInt(value: unknown, low: number, high: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < low || value > high) {
    throw new InvalidRequestError(en.inputValidationFailed);
  }
  return value;
}

function serializeRequest(request: SearchRequest): Record<string, unknown> {
  if (!isPlainObject(request)) {
    throw new InvalidRequestError(en.inputValidationFailed);
  }
  const body: Record<string, unknown> = {
    query: validateQuery(request.query),
  };

  if (request.includeDomains !== undefined && request.searchDomainFilter !== undefined) {
    throw new InvalidRequestError(en.inputValidationFailed);
  }
  if (request.recency !== undefined && request.timeRange !== undefined) {
    throw new InvalidRequestError(en.inputValidationFailed);
  }

  if (request.maxResults !== undefined) {
    body["max_results"] = validateInt(request.maxResults, 1, 20);
  }
  if (request.includeDomains !== undefined) {
    body["include_domains"] = validateDomains(request.includeDomains);
  }
  if (request.searchDomainFilter !== undefined) {
    body["search_domain_filter"] = validateDomains(request.searchDomainFilter);
  }
  if (request.excludeDomains !== undefined) {
    body["exclude_domains"] = validateDomains(request.excludeDomains);
  }
  if (request.country !== undefined) {
    if (typeof request.country !== "string" || !/^[A-Za-z]{2}$/.test(request.country)) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    body["country"] = request.country.toUpperCase();
  }
  if (request.recency !== undefined) {
    if (typeof request.recency !== "string" || !TIME_RANGES.has(request.recency)) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    body["recency"] = request.recency;
  }
  if (request.timeRange !== undefined) {
    if (typeof request.timeRange !== "string" || !TIME_RANGES.has(request.timeRange)) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    body["time_range"] = request.timeRange;
  }
  if (request.topic !== undefined) {
    if (typeof request.topic !== "string" || !TOPICS.has(request.topic)) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    body["topic"] = request.topic;
  }
  if (request.searchDepth !== undefined) {
    if (typeof request.searchDepth !== "string" || !DEPTHS.has(request.searchDepth)) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    body["search_depth"] = request.searchDepth;
  }
  if (request.includeContent !== undefined) {
    if (typeof request.includeContent !== "boolean") {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    body["include_content"] = request.includeContent;
  }
  if (request.maxContentChars !== undefined) {
    body["max_content_chars"] = validateInt(request.maxContentChars, 200, 16000);
  }

  return body;
}

function parseSearchResult(item: unknown): SearchResult | null {
  if (!isPlainObject(item)) {
    return null;
  }
  const title = item["title"];
  const url = item["url"];
  const snippet = item["snippet"];
  if (typeof title !== "string" || typeof url !== "string" || typeof snippet !== "string") {
    return null;
  }
  const result: SearchResult = { title, url, snippet };
  if ("date" in item) {
    const val = item["date"];
    if (val !== null && typeof val !== "string") {
      return null;
    }
    result.date = val;
  }
  if ("last_updated" in item) {
    const val = item["last_updated"];
    if (val !== null && typeof val !== "string") {
      return null;
    }
    result.lastUpdated = val;
  }
  if ("content" in item) {
    const val = item["content"];
    if (val !== null && typeof val !== "string") {
      return null;
    }
    result.content = val;
  }
  if ("query_index" in item) {
    const val = item["query_index"];
    if (val !== null && (typeof val !== "number" || !Number.isInteger(val))) {
      return null;
    }
    result.queryIndex = val;
  }
  return result;
}

function parseSearchResponse(parsed: unknown): SearchResponse | null {
  if (!isPlainObject(parsed)) {
    return null;
  }
  if (parsed["object"] !== "search") {
    return null;
  }
  const id = parsed["id"];
  if (typeof id !== "string" || !id) {
    return null;
  }
  const rawResults = parsed["results"];
  if (!Array.isArray(rawResults)) {
    return null;
  }
  const results: Array<SearchResult> = [];
  for (let i = 0; i < rawResults.length; i++) {
    const converted = parseSearchResult(rawResults[i]);
    if (!converted) {
      return null;
    }
    results.push(converted);
  }
  const rawUsage = parsed["usage"];
  if (!isPlainObject(rawUsage)) {
    return null;
  }
  const queries = rawUsage["queries"];
  const contentPages = rawUsage["content_pages"];
  const cost = rawUsage["cost"];
  if (
    typeof queries !== "number"
    || !Number.isInteger(queries)
    || typeof contentPages !== "number"
    || !Number.isInteger(contentPages)
    || typeof cost !== "number"
    || !Number.isFinite(cost)
  ) {
    return null;
  }
  return {
    object: "search",
    id,
    results,
    usage: { queries, contentPages, cost },
  };
}

/** Paid web search endpoint (`POST /v1/search`). */
export class Search extends ClientSDK {
  async create(
    request: SearchRequest,
    options?: RequestOptions,
  ): Promise<SearchResponse> {
    const payload = serializeRequest(request);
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
      operationID: "createSearch",
      oAuth2Scopes: null,
      resolvedSecurity: resolved,
      securitySource: this._options.apiKey,
      retryConfig: options?.retries
        || this._options.retryConfig
        || defaultRetryConfig(),
      retryCodes: options?.retryCodes || RETRY_STATUS_CODES,
    };

    const headers = new Headers({
      Accept: "application/json",
      "Content-Type": "application/json",
    });
    if (this._options.httpReferer) {
      headers.set("X-Melara-App-Url", this._options.httpReferer);
    }
    if (this._options.appTitle) {
      headers.set("X-Melara-App-Name", this._options.appTitle);
    }

    const built = this._createRequest(context, {
      security: resolved,
      method: "POST",
      baseURL: base,
      path: "search",
      headers,
      body: JSON.stringify(payload),
      userAgent: this._options.userAgent,
      timeoutMs: options?.timeoutMs ?? this._options.timeoutMs ?? -1,
    }, options);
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

    const response = sent.value;
    const text = await response.text();
    if (!response.ok) {
      throw mapStatusError(response, built.value, text);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new ResponseValidationError(en.responseValidationFailed, {
        response,
        request: built.value,
        body: text,
        cause: err,
        rawValue: text,
        rawMessage: en.responseValidationFailed,
      });
    }
    const validated = parseSearchResponse(parsed);
    if (!validated) {
      throw new ResponseValidationError(en.responseValidationFailed, {
        response,
        request: built.value,
        body: text,
        cause: new Error(en.responseValidationFailed),
        rawValue: parsed,
        rawMessage: en.responseValidationFailed,
      });
    }

    return validated;
  }
}
