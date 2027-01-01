import { en } from "../locales/en.js";
import { BaseResource, isPlainObject, normalizeProviderInBody } from "../lib/sdk-request.js";
import type { RequestOptions } from "../lib/sdks.js";
import { InvalidRequestError } from "../models/errors/httpclienterrors.js";

export type RerankRequest = {
  model: string;
  query: string;
  documents: Array<string | Record<string, unknown>>;
  top_n?: number | undefined;
  return_documents?: boolean | undefined;
  [key: string]: unknown;
};

export type RerankResult = {
  index: number;
  relevance_score: number;
  document?: unknown;
  [key: string]: unknown;
};

export type RerankResponse = {
  id?: string | undefined;
  model?: string | undefined;
  results: Array<RerankResult>;
  meta?: Record<string, unknown> | undefined;
  [key: string]: unknown;
};

export class Rerank extends BaseResource {
  async create(
    request: RerankRequest,
    options?: RequestOptions,
  ): Promise<RerankResponse> {
    if (
      !isPlainObject(request)
      || typeof request.model !== "string"
      || !request.model
      || typeof request.query !== "string"
      || !Array.isArray(request.documents)
    ) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    const payload = normalizeProviderInBody(request);
    return this.sendJson<RerankResponse>(
      {
        operationID: "createRerank",
        method: "POST",
        path: "rerank",
        contentType: "application/json",
        body: JSON.stringify(payload),
      },
      options,
    );
  }
}
