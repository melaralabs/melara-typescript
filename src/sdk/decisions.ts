import { en } from "../locales/en.js";
import { BaseResource, isPlainObject, normalizeProviderInBody } from "../lib/sdk-request.js";
import type { RequestOptions } from "../lib/sdks.js";
import { InvalidRequestError } from "../models/errors/httpclienterrors.js";

export type DecisionRequest = {
  model: string;
  input: string | Array<Record<string, unknown>>;
  questions: Array<Record<string, unknown>>;
  safety_identifier?: string | undefined;
  audio?: Array<Record<string, unknown>> | undefined;
  videos?: Array<Record<string, unknown>> | undefined;
  [key: string]: unknown;
};

export type DecisionResponse = {
  model: string;
  answers: Array<Record<string, unknown>>;
  usage?: Record<string, unknown> | null | undefined;
};

export type SystemOneRequest = {
  model: string;
  state: unknown;
  questions: Record<string, Record<string, unknown>>;
  images?: Array<Record<string, unknown>> | undefined;
  assets?: Record<string, unknown> | undefined;
  audio?: Array<Record<string, unknown>> | undefined;
  videos?: Array<Record<string, unknown>> | undefined;
  [key: string]: unknown;
};

export type SystemOneResponse = {
  model?: string | null | undefined;
  answers: Record<string, Record<string, unknown>>;
  usage?: Record<string, unknown> | null | undefined;
};

export class Decisions extends BaseResource {
  async create(
    request: DecisionRequest,
    options?: RequestOptions,
  ): Promise<DecisionResponse> {
    if (
      !isPlainObject(request)
      || typeof request.model !== "string"
      || !request.model
      || !Array.isArray(request.questions)
      || request.questions.length === 0
    ) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    const payload = normalizeProviderInBody(request);
    return this.sendJson<DecisionResponse>(
      {
        operationID: "createDecision",
        method: "POST",
        path: "decisions",
        contentType: "application/json",
        body: JSON.stringify(payload),
      },
      options,
    );
  }

  async systemOne(
    request: SystemOneRequest,
    options?: RequestOptions,
  ): Promise<SystemOneResponse> {
    if (
      !isPlainObject(request)
      || typeof request.model !== "string"
      || !request.model.trim()
      || !isPlainObject(request.questions)
      || Object.keys(request.questions).length === 0
    ) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    if ("stream" in request && request["stream"] === true) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    const payload = normalizeProviderInBody(request);
    return this.sendJson<SystemOneResponse>(
      {
        operationID: "createSystemOneDecision",
        method: "POST",
        path: "systemone",
        contentType: "application/json",
        body: JSON.stringify(payload),
      },
      options,
    );
  }
}
