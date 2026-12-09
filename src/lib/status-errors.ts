import { en } from "../locales/en.js";
import { BadGatewayResponseError } from "../models/errors/badgatewayresponseerror.js";
import { BadRequestResponseError } from "../models/errors/badrequestresponseerror.js";
import { ConflictResponseError } from "../models/errors/conflictresponseerror.js";
import { EdgeNetworkTimeoutResponseError } from "../models/errors/edgenetworktimeoutresponseerror.js";
import { ForbiddenResponseError } from "../models/errors/forbiddenresponseerror.js";
import { GatewayTimeoutResponseError } from "../models/errors/gatewaytimeoutresponseerror.js";
import { GoneResponseError } from "../models/errors/goneresponseerror.js";
import { InternalServerResponseError } from "../models/errors/internalserverresponseerror.js";
import { MelaraDefaultError } from "../models/errors/melaradefaulterror.js";
import { MelaraError } from "../models/errors/melaraerror.js";
import { NotFoundResponseError } from "../models/errors/notfoundresponseerror.js";
import { PayloadTooLargeResponseError } from "../models/errors/payloadtoolargeresponseerror.js";
import { PaymentRequiredResponseError } from "../models/errors/paymentrequiredresponseerror.js";
import { ProviderOverloadedResponseError } from "../models/errors/provideroverloadedresponseerror.js";
import { RequestTimeoutResponseError } from "../models/errors/requesttimeoutresponseerror.js";
import { ServiceUnavailableResponseError } from "../models/errors/serviceunavailableresponseerror.js";
import { TooManyRequestsResponseError } from "../models/errors/toomanyrequestsresponseerror.js";
import { UnauthorizedResponseError } from "../models/errors/unauthorizedresponseerror.js";
import { UnprocessableEntityResponseError } from "../models/errors/unprocessableentityresponseerror.js";

type ErrorPayload = {
  code: number | string;
  message: string;
  metadata?: Record<string, unknown> | null;
};

function extractErrorPayload(body: string, status: number): {
  error: ErrorPayload;
  userId?: string | null;
} | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }
  const root = parsed as Record<string, unknown>;
  const detail = typeof root["detail"] === "object" && root["detail"] !== null
    ? (root["detail"] as Record<string, unknown>)
    : undefined;
  const candidate = detail && typeof detail["error"] === "object" && detail["error"] !== null
    ? detail
    : root;
  const errObj = candidate["error"];
  if (typeof errObj !== "object" || errObj === null) {
    return null;
  }
  const errRec = errObj as Record<string, unknown>;
  const rawCode = errRec["code"];
  const code = typeof rawCode === "string" || typeof rawCode === "number" ? rawCode : status;
  const rawMessage = errRec["message"];
  const message = typeof rawMessage === "string" ? rawMessage : "";
  const metadata = typeof errRec["metadata"] === "object" && errRec["metadata"] !== null
    ? (errRec["metadata"] as Record<string, unknown>)
    : undefined;
  const userId = typeof candidate["user_id"] === "string" ? candidate["user_id"] : undefined;
  return {
    error: { code, message, ...(metadata ? { metadata } : {}) },
    ...(userId !== undefined ? { userId } : {}),
  };
}

export function mapStatusError(
  response: Response,
  request: Request,
  body: string,
): MelaraError {
  const httpMeta = { response, request, body };
  const payload = extractErrorPayload(body, response.status);
  if (!payload) {
    return new MelaraDefaultError(en.apiError, httpMeta);
  }
  const data = payload as never;
  switch (response.status) {
    case 400:
      return new BadRequestResponseError(data, httpMeta);
    case 401:
      return new UnauthorizedResponseError(data, httpMeta);
    case 402:
      return new PaymentRequiredResponseError(data, httpMeta);
    case 403:
      return new ForbiddenResponseError(data, httpMeta);
    case 404:
      return new NotFoundResponseError(data, httpMeta);
    case 408:
      return new RequestTimeoutResponseError(data, httpMeta);
    case 409:
      return new ConflictResponseError(data, httpMeta);
    case 410:
      return new GoneResponseError(data, httpMeta);
    case 413:
      return new PayloadTooLargeResponseError(data, httpMeta);
    case 422:
      return new UnprocessableEntityResponseError(data, httpMeta);
    case 429:
      return new TooManyRequestsResponseError(data, httpMeta);
    case 500:
      return new InternalServerResponseError(data, httpMeta);
    case 502:
      return new BadGatewayResponseError(data, httpMeta);
    case 503:
      return new ServiceUnavailableResponseError(data, httpMeta);
    case 504:
      return new GatewayTimeoutResponseError(data, httpMeta);
    case 524:
      return new EdgeNetworkTimeoutResponseError(data, httpMeta);
    case 529:
      return new ProviderOverloadedResponseError(data, httpMeta);
    default:
      return new MelaraDefaultError(en.apiError, httpMeta);
  }
}
