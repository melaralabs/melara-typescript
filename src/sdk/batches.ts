import { en } from "../locales/en.js";
import { BaseResource, isPlainObject } from "../lib/sdk-request.js";
import type { RequestOptions } from "../lib/sdks.js";
import { pathToFunc } from "../lib/url.js";
import { InvalidRequestError } from "../models/errors/httpclienterrors.js";

export type BatchObject = {
  id: string;
  object?: string | undefined;
  status?: string | undefined;
  endpoint?: string | undefined;
  input_file_id?: string | undefined;
  completion_window?: string | undefined;
  [key: string]: unknown;
};

export type BatchListResponse = {
  object?: string | undefined;
  data: Array<BatchObject>;
  first_id?: string | null | undefined;
  last_id?: string | null | undefined;
  has_more?: boolean | undefined;
};

export type BatchResultsPageResponse = {
  object: "list";
  data: Array<Record<string, unknown>>;
  has_more: boolean;
  next_cursor: string | null;
};

export type BatchDeleteResponse = {
  id: string;
  object: "batch";
  deleted: boolean;
};

export type BatchResultsParams = {
  limit?: number | undefined;
  cursor?: string | undefined;
};

const BATCH_CURSOR_RE = /^[A-Za-z0-9_-]{32}$/;
const batchPath = pathToFunc("batches/{batch_id}");
const batchResultsPath = pathToFunc("batches/{batch_id}/results");
const batchCancelPath = pathToFunc("batches/{batch_id}/cancel");

export class Batches extends BaseResource {
  async create(
    request: Record<string, unknown>,
    options?: RequestOptions,
  ): Promise<BatchObject> {
    if (!isPlainObject(request)) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    return this.sendJson<BatchObject>(
      {
        operationID: "createBatch",
        method: "POST",
        path: "batches",
        contentType: "application/json",
        body: JSON.stringify(request),
      },
      options,
    );
  }

  async list(
    params?: { limit?: number | undefined; after?: string | undefined },
    options?: RequestOptions,
  ): Promise<BatchListResponse> {
    const qs = new URLSearchParams();
    if (params?.limit !== undefined) {
      qs.set("limit", String(params.limit));
    }
    if (params?.after !== undefined) {
      qs.set("after", params.after);
    }
    return this.sendJson<BatchListResponse>(
      {
        operationID: "listBatches",
        method: "GET",
        path: "batches",
        query: qs.toString() || undefined,
      },
      options,
    );
  }

  async get(batchId: string, options?: RequestOptions): Promise<BatchObject> {
    if (typeof batchId !== "string" || !batchId.trim()) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    return this.sendJson<BatchObject>(
      {
        operationID: "getBatch",
        method: "GET",
        path: batchPath({ batch_id: batchId }),
      },
      options,
    );
  }

  async cancel(batchId: string, options?: RequestOptions): Promise<BatchObject> {
    if (typeof batchId !== "string" || !batchId.trim()) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    return this.sendJson<BatchObject>(
      {
        operationID: "cancelBatch",
        method: "POST",
        path: batchCancelPath({ batch_id: batchId }),
      },
      options,
    );
  }

  async delete(
    batchId: string,
    options?: RequestOptions,
  ): Promise<BatchDeleteResponse> {
    if (typeof batchId !== "string" || !batchId.trim()) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    return this.sendJson<BatchDeleteResponse>(
      {
        operationID: "deleteBatch",
        method: "DELETE",
        path: batchPath({ batch_id: batchId }),
      },
      options,
    );
  }

  async results(
    batchId: string,
    params?: BatchResultsParams,
    options?: RequestOptions,
  ): Promise<BatchResultsPageResponse> {
    if (typeof batchId !== "string" || !batchId.trim()) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    const qs = new URLSearchParams();
    if (params?.limit !== undefined) {
      if (
        !Number.isInteger(params.limit)
        || params.limit < 1
        || params.limit > 1000
      ) {
        throw new InvalidRequestError(en.inputValidationFailed);
      }
      qs.set("limit", String(params.limit));
    }
    if (params?.cursor !== undefined) {
      if (!BATCH_CURSOR_RE.test(params.cursor)) {
        throw new InvalidRequestError(en.inputValidationFailed);
      }
      qs.set("cursor", params.cursor);
    }
    return this.sendJson<BatchResultsPageResponse>(
      {
        operationID: "getBatchResults",
        method: "GET",
        path: batchResultsPath({ batch_id: batchId }),
        query: qs.toString() || undefined,
      },
      options,
    );
  }
}
