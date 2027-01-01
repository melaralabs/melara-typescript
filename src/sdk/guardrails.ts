import { en } from "../locales/en.js";
import { matchStatusCode } from "../lib/http.js";
import { defaultRetryConfig, RETRY_STATUS_CODES } from "../lib/retries.js";
import { ClientSDK, RequestOptions } from "../lib/sdks.js";
import { extractSecurity, resolveGlobalSecurity } from "../lib/security.js";
import { mapStatusError } from "../lib/status-errors.js";
import { InvalidRequestError } from "../models/errors/httpclienterrors.js";
import { ResponseValidationError } from "../models/errors/responsevalidationerror.js";

export type GuardrailAction = "off" | "flag" | "redact" | "block";

export type GuardrailPattern = {
  id?: string | undefined;
  name: string;
  pattern: string;
  action: "redact" | "block";
};

export type DeleteGuard = {
  action?: "flag" | "block" | undefined;
  remoteFolders?: Array<string> | undefined;
  shellTools?: Array<string> | undefined;
};

export type CommentGuard = {
  action?: "flag" | "keep" | "drop" | "refuse" | undefined;
  maxLines?: number | undefined;
  maxLineChars?: number | undefined;
  minComplexity?: number | undefined;
  writeTools?: Array<string> | undefined;
  editTools?: Array<string> | undefined;
  patchTools?: Array<string> | undefined;
};

export type GuardrailFields = {
  name?: string | undefined;
  description?: string | null | undefined;
  status?: "active" | "disabled" | undefined;
  budget?:
    | { limitCredits: string; resetInterval: "daily" | "weekly" | "monthly" }
    | null
    | undefined;
  allowedModels?: Array<string> | null | undefined;
  blockedModels?: Array<string> | null | undefined;
  requireZdr?: boolean | undefined;
  requireVerifiedZdr?: boolean | undefined;
  allowSafetyRetention?: boolean | undefined;
  allowTraining?: boolean | undefined;
  applyToAll?: boolean | undefined;
  contentFilterBuiltins?:
    | Array<{ id: string; action: GuardrailAction }>
    | null
    | undefined;
  contentFilters?: Array<GuardrailPattern> | null | undefined;
  contentFilterCategories?:
    | Array<{ id: string; action: "off" | "flag" | "mask" | "block" }>
    | null
    | undefined;
  contentFilterCompetitors?:
    | { brandName?: string | undefined; names?: Array<string> | undefined }
    | null
    | undefined;
  contentFilterLanguages?: Array<string> | null | undefined;
  deleteGuard?: DeleteGuard | null | undefined;
  commentGuard?: CommentGuard | null | undefined;
  shellTools?: Array<string> | undefined;
};

export type Guardrail = GuardrailFields & {
  id: string;
  revision: number;
  name: string;
  isDefault: boolean;
  keyIds?: Array<string>;
  memberIds?: Array<string>;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type GuardrailList = { guardrails: Array<Guardrail>; totalCount: number };

export type GuardrailCatalog = {
  models: Array<{ id: string; name: string }>;
  contentFilterCategories: Array<{ id: string; supportsMask: boolean }>;
};

export type GuardrailTestResult = {
  blocked: boolean;
  matched: Array<string>;
  output: string | null;
};

type Workspace = { workspaceId: string };
type Named = Workspace & { guardrailId: string };

/** Manage a workspace's guardrails. These calls need a management key, not a model API key. */
export class Guardrails extends ClientSDK {
  list(request: Workspace, options?: RequestOptions): Promise<GuardrailList> {
    return this.send("GET", request.workspaceId, [], undefined, options);
  }

  create(
    request: Workspace & GuardrailFields & { name: string },
    options?: RequestOptions,
  ): Promise<Guardrail> {
    const { workspaceId, ...fields } = request;
    return this.send("POST", workspaceId, [], fields, options);
  }

  catalog(
    request: Workspace,
    options?: RequestOptions,
  ): Promise<GuardrailCatalog> {
    return this.send(
      "GET",
      request.workspaceId,
      ["catalog"],
      undefined,
      options,
    );
  }

  get(request: Named, options?: RequestOptions): Promise<Guardrail> {
    return this.send(
      "GET",
      request.workspaceId,
      [request.guardrailId],
      undefined,
      options,
    );
  }

  update(
    request: Named & GuardrailFields & { expectedRevision?: number },
    options?: RequestOptions,
  ): Promise<Guardrail> {
    const { workspaceId, guardrailId, ...changes } = request;
    return this.send("PATCH", workspaceId, [guardrailId], changes, options);
  }

  delete(
    request: Named,
    options?: RequestOptions,
  ): Promise<{ deleted: boolean }> {
    return this.send(
      "DELETE",
      request.workspaceId,
      [request.guardrailId],
      undefined,
      options,
    );
  }

  setAssignments(
    request: Named & {
      keyIds?: Array<string>;
      memberIds?: Array<string>;
    },
    options?: RequestOptions,
  ): Promise<Guardrail> {
    const { workspaceId, guardrailId, ...assignments } = request;
    return this.send(
      "PATCH",
      workspaceId,
      [guardrailId, "assignments"],
      assignments,
      options,
    );
  }

  addPattern(
    request: Named & Omit<GuardrailPattern, "id">,
    options?: RequestOptions,
  ): Promise<Guardrail> {
    const { workspaceId, guardrailId, ...pattern } = request;
    return this.send(
      "POST",
      workspaceId,
      [guardrailId, "patterns"],
      pattern,
      options,
    );
  }

  removePattern(
    request: Named & { patternId: string },
    options?: RequestOptions,
  ): Promise<Guardrail> {
    return this.send(
      "DELETE",
      request.workspaceId,
      [request.guardrailId, "patterns", request.patternId],
      undefined,
      options,
    );
  }

  test(
    request: Named & { text: string },
    options?: RequestOptions,
  ): Promise<GuardrailTestResult> {
    return this.send(
      "POST",
      request.workspaceId,
      [request.guardrailId, "test"],
      { text: request.text },
      options,
    );
  }

  private async send<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    workspaceId: string,
    rest: Array<string>,
    body: object | undefined,
    options: RequestOptions | undefined,
  ): Promise<T> {
    const path = [
      "account",
      "workspaces",
      segment(workspaceId),
      "guardrails",
      ...rest.map(segment),
    ].join("/");
    const rawBase = options?.serverURL ?? this._baseURL;
    if (!rawBase) {
      throw new InvalidRequestError(en.noBaseUrlProvidedForOperation);
    }
    let base: URL;
    try {
      base = new URL(rawBase);
    } catch {
      throw new InvalidRequestError(en.invalidBaseUrl);
    }
    base.pathname = base.pathname.replace(/\/v1\/?$/, "/");

    const security = await extractSecurity(this._options.apiKey);
    const resolved = resolveGlobalSecurity(
      security == null ? {} : { apiKey: security },
    );
    const context = {
      options: this._options,
      baseURL: base.toString(),
      operationID: "guardrails",
      oAuth2Scopes: null,
      resolvedSecurity: resolved,
      securitySource: this._options.apiKey,
      retryConfig: options?.retries
        || this._options.retryConfig
        || defaultRetryConfig(),
      // A replayed write could save twice; only a rate limit means it did not run.
      retryCodes: options?.retryCodes
        || (method === "POST" ? ["429"] : RETRY_STATUS_CODES),
    };

    const headers = new Headers({ Accept: "application/json" });
    if (body !== undefined) {
      headers.set("Content-Type", "application/json");
    }
    if (this._options.httpReferer) {
      headers.set("X-Melara-App-Url", this._options.httpReferer);
    }
    if (this._options.appTitle) {
      headers.set("X-Melara-App-Name", this._options.appTitle);
    }
    const request = this._createRequest(context, {
      security: resolved,
      method,
      baseURL: base,
      path,
      headers,
      body: body === undefined ? null : JSON.stringify(rename(body, snake)),
      userAgent: this._options.userAgent,
      timeoutMs: options?.timeoutMs ?? this._options.timeoutMs ?? -1,
    }, options);
    if (!request.ok) {
      throw request.error;
    }
    const sent = await this._do(request.value, {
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
      throw mapStatusError(response, request.value, text);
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
        request: request.value,
        body: text,
        cause: err,
        rawValue: text,
        rawMessage: en.responseValidationFailed,
      });
    }
    return rename(parsed, camel) as T;
  }
}

function segment(id: string): string {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    throw new InvalidRequestError(en.inputValidationFailed);
  }
  return id;
}

const snake = (key: string) =>
  key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

const camel = (key: string) =>
  key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());

function rename(value: unknown, to: (key: string) => string): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => rename(item, to));
  }
  // JSON would write these as null, which clears a saved setting.
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new InvalidRequestError(en.inputValidationFailed);
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [to(key), rename(item, to)]),
  );
}
