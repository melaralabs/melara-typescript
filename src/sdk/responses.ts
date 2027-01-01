import { en } from "../locales/en.js";
import { responsesSend } from "../funcs/responsesSend.js";
import { BaseResource, isPlainObject, normalizeProviderInBody } from "../lib/sdk-request.js";
import type { RequestOptions } from "../lib/sdks.js";
import { InvalidRequestError } from "../models/errors/httpclienterrors.js";
import * as operations from "../models/operations/index.js";
import { unwrapAsync } from "../types/fp.js";

export class Responses extends BaseResource {
  /**
   * Create a response
   *
   * @remarks
   * Creates a streaming or non-streaming response using OpenResponses API format
   */
  async send(
    request: operations.CreateResponsesRequest & {
      responsesRequest: { stream?: false | undefined };
    },
    options?: RequestOptions,
  ): Promise<operations.CreateResponsesResponse>;
  async send(
    request: operations.CreateResponsesRequest & {
      responsesRequest: { stream: true };
    },
    options?: RequestOptions,
  ): Promise<operations.CreateResponsesResponse>;
  async send(
    request: operations.CreateResponsesRequest,
    options?: RequestOptions,
  ): Promise<operations.CreateResponsesResponse>;
  async send(
    request: operations.CreateResponsesRequest,
    options?: RequestOptions,
  ): Promise<operations.CreateResponsesResponse> {
    return unwrapAsync(responsesSend(
      this,
      request,
      options,
    ));
  }

  async compact(
    request: Record<string, unknown>,
    options?: RequestOptions,
  ): Promise<Record<string, unknown>> {
    if (!isPlainObject(request)) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    const payload = normalizeProviderInBody(request);
    return this.sendJson<Record<string, unknown>>(
      {
        operationID: "compactResponses",
        method: "POST",
        path: "responses/compact",
        contentType: "application/json",
        body: JSON.stringify(payload),
      },
      options,
    );
  }
}
