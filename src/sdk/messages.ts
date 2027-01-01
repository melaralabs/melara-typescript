import { en } from "../locales/en.js";
import {
  BaseResource,
  isPlainObject,
  normalizeProviderInBody,
  readBodyWithSignal,
} from "../lib/sdk-request.js";
import type { RequestOptions } from "../lib/sdks.js";
import { mapStatusError } from "../lib/status-errors.js";
import { InvalidRequestError } from "../models/errors/httpclienterrors.js";

export type MessagesRequest = {
  model: string;
  messages: Array<Record<string, unknown>>;
  max_tokens: number;
  stream?: boolean | undefined;
  [key: string]: unknown;
};

export type MessagesUsage = {
  input_tokens?: number | undefined;
  output_tokens?: number | undefined;
  total_tokens?: number | undefined;
  [key: string]: unknown;
};

export type MessagesResponse = {
  id?: string | undefined;
  type?: string | undefined;
  role?: string | undefined;
  model?: string | undefined;
  content?: Array<Record<string, unknown>> | undefined;
  stop_reason?: string | null | undefined;
  usage?: MessagesUsage | undefined;
  [key: string]: unknown;
};

export class Messages extends BaseResource {
  async create(
    request: MessagesRequest & { stream: true },
    options?: RequestOptions,
  ): Promise<ReadableStream<Uint8Array>>;
  async create(
    request: MessagesRequest & { stream?: false | undefined },
    options?: RequestOptions,
  ): Promise<MessagesResponse>;
  async create(
    request: MessagesRequest,
    options?: RequestOptions,
  ): Promise<MessagesResponse | ReadableStream<Uint8Array>>;
  async create(
    request: MessagesRequest,
    options?: RequestOptions,
  ): Promise<MessagesResponse | ReadableStream<Uint8Array>> {
    if (
      !isPlainObject(request)
      || typeof request.model !== "string"
      || !request.model
      || !Array.isArray(request.messages)
    ) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }

    const payload = normalizeProviderInBody(request);
    if (request.stream === true) {
      const { request: builtReq, response } = await this.sendRaw(
        {
          operationID: "createMessageStream",
          method: "POST",
          path: "messages",
          accept: "text/event-stream",
          contentType: "application/json",
          body: JSON.stringify(payload),
        },
        options,
      );
      if (!response.ok) {
        const text = await readBodyWithSignal(response, () => response.text());
        throw mapStatusError(response, builtReq, text);
      }
      if (!response.body) {
        throw new InvalidRequestError(en.responseNotAvailable);
      }
      return response.body;
    }

    return this.sendJson<MessagesResponse>(
      {
        operationID: "createMessage",
        method: "POST",
        path: "messages",
        contentType: "application/json",
        body: JSON.stringify(payload),
      },
      options,
    );
  }
}
