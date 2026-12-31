import { en } from "../locales/en.js";
import * as z from "zod/v4";
import { MelaraCore } from "../core.js";
import { encodeJSON, encodeSimple } from "../lib/encodings.js";
import { matchStatusCode } from "../lib/http.js";
import * as M from "../lib/matchers.js";
import { compactMap } from "../lib/primitives.js";
import { defaultRetryConfig, RETRY_STATUS_CODES } from "../lib/retries.js";
import { safeParse } from "../lib/schemas.js";
import { RequestOptions } from "../lib/sdks.js";
import { extractSecurity, resolveGlobalSecurity } from "../lib/security.js";
import { pathToFunc } from "../lib/url.js";
import {
  ConnectionError,
  InvalidRequestError,
  RequestAbortedError,
  RequestTimeoutError,
  UnexpectedClientError,
} from "../models/errors/httpclienterrors.js";
import * as errors from "../models/errors/index.js";
import { MelaraError } from "../models/errors/melaraerror.js";
import { ResponseValidationError } from "../models/errors/responsevalidationerror.js";
import { SDKValidationError } from "../models/errors/sdkvalidationerror.js";
import * as operations from "../models/operations/index.js";
import { APICall, APIPromise } from "../types/async.js";
import { Result } from "../types/fp.js";

/**
 * Create speech
 *
 * @remarks
 * Synthesizes audio from the input text. Returns a raw audio bytestream in the requested format (e.g. mp3, pcm, wav).
 */
export type SpeechUrlResponse = {
  url: string;
  expiresAt: number;
  mediaType: string;
};

const SpeechUrlResponse$inboundSchema: z.ZodType<SpeechUrlResponse, unknown> = z
  .object({
    url: z.string(),
    expires_at: z.number(),
    media_type: z.string(),
  })
  .transform((v) => ({
    url: v.url,
    expiresAt: v.expires_at,
    mediaType: v.media_type,
  }));

type TtsCreateSpeechError =
  | errors.BadRequestResponseError
  | errors.UnauthorizedResponseError
  | errors.PaymentRequiredResponseError
  | errors.ForbiddenResponseError
  | errors.NotFoundResponseError
  | errors.PayloadTooLargeResponseError
  | errors.TooManyRequestsResponseError
  | errors.InternalServerResponseError
  | errors.BadGatewayResponseError
  | errors.ServiceUnavailableResponseError
  | errors.EdgeNetworkTimeoutResponseError
  | errors.ProviderOverloadedResponseError
  | MelaraError
  | ResponseValidationError
  | ConnectionError
  | RequestAbortedError
  | RequestTimeoutError
  | InvalidRequestError
  | UnexpectedClientError
  | SDKValidationError;

export function ttsCreateSpeech(
  client: MelaraCore,
  request: operations.CreateAudioSpeechRequest & {
    speechRequest: { outputDelivery: "url" };
  },
  options?: RequestOptions,
): APIPromise<
  Result<SpeechUrlResponse | ReadableStream<Uint8Array>, TtsCreateSpeechError>
>;
export function ttsCreateSpeech(
  client: MelaraCore,
  request: operations.CreateAudioSpeechRequest & {
    speechRequest: { outputDelivery?: "stream" | undefined };
  },
  options?: RequestOptions,
): APIPromise<Result<ReadableStream<Uint8Array>, TtsCreateSpeechError>>;
export function ttsCreateSpeech(
  client: MelaraCore,
  request: operations.CreateAudioSpeechRequest,
  options?: RequestOptions,
): APIPromise<
  Result<ReadableStream<Uint8Array> | SpeechUrlResponse, TtsCreateSpeechError>
>;
export function ttsCreateSpeech(
  client: MelaraCore,
  request: operations.CreateAudioSpeechRequest,
  options?: RequestOptions,
): APIPromise<
  Result<ReadableStream<Uint8Array> | SpeechUrlResponse, TtsCreateSpeechError>
> {
  return new APIPromise($do(
    client,
    request,
    options,
  ));
}

async function $do(
  client: MelaraCore,
  request: operations.CreateAudioSpeechRequest,
  options?: RequestOptions,
): Promise<
  [
    Result<
      ReadableStream<Uint8Array> | SpeechUrlResponse,
      | errors.BadRequestResponseError
      | errors.UnauthorizedResponseError
      | errors.PaymentRequiredResponseError
      | errors.ForbiddenResponseError
      | errors.NotFoundResponseError
      | errors.PayloadTooLargeResponseError
      | errors.TooManyRequestsResponseError
      | errors.InternalServerResponseError
      | errors.BadGatewayResponseError
      | errors.ServiceUnavailableResponseError
      | errors.EdgeNetworkTimeoutResponseError
      | errors.ProviderOverloadedResponseError
      | MelaraError
      | ResponseValidationError
      | ConnectionError
      | RequestAbortedError
      | RequestTimeoutError
      | InvalidRequestError
      | UnexpectedClientError
      | SDKValidationError
    >,
    APICall,
  ]
> {
  const parsed = safeParse(
    request,
    (value) => operations.CreateAudioSpeechRequest$outboundSchema.parse(value),
    en.inputValidationFailed,
  );
  if (!parsed.ok) {
    return [parsed, { status: "invalid" }];
  }
  const payload = parsed.value;
  const body = encodeJSON("body", payload.SpeechRequest, { explode: true });

  const path = pathToFunc("/audio/speech")();

  const wantsUrl = payload.SpeechRequest.output_delivery === "url";
  const headers = new Headers(compactMap({
    "Content-Type": "application/json",
    Accept: wantsUrl ? "application/json, audio/*" : "audio/*",
    "X-Melara-App-Url": encodeSimple(
      "X-Melara-App-Url",
      payload["HTTP-Referer"] ?? client._options.httpReferer,
      { explode: false, charEncoding: "none" },
    ),
    "X-Melara-App-Name": encodeSimple(
      "X-Melara-App-Name",
      payload.appTitle ?? client._options.appTitle,
      { explode: false, charEncoding: "none" },
    ),
  }));

  const secConfig = await extractSecurity(client._options.apiKey);
  const securityInput = secConfig == null ? {} : { apiKey: secConfig };
  const requestSecurity = resolveGlobalSecurity(securityInput);

  const context = {
    options: client._options,
    baseURL: options?.serverURL ?? client._baseURL ?? "",
    operationID: "createAudioSpeech",
    oAuth2Scopes: null,

    resolvedSecurity: requestSecurity,

    securitySource: client._options.apiKey,
    retryConfig: options?.retries
      || client._options.retryConfig
      || defaultRetryConfig()
      || { strategy: "none" },
    retryCodes: options?.retryCodes || RETRY_STATUS_CODES,
  };

  const requestRes = client._createRequest(context, {
    security: requestSecurity,
    method: "POST",
    baseURL: options?.serverURL,
    path: path,
    headers: headers,
    body: body,
    userAgent: client._options.userAgent,
    timeoutMs: options?.timeoutMs || client._options.timeoutMs || -1,
  }, options);
  if (!requestRes.ok) {
    return [requestRes, { status: "invalid" }];
  }
  const req = requestRes.value;

  const doResult = await client._do(req, {
    context,
    isErrorStatusCode: (statusCode: number) =>
      matchStatusCode({ status: statusCode } as Response, ["4XX", "5XX"]),
    retryConfig: context.retryConfig,
    retryCodes: context.retryCodes,
  });
  if (!doResult.ok) {
    return [doResult, { status: "request-error", request: req }];
  }
  const response = doResult.value;

  const responseFields = {
    HttpMeta: { Response: response, Request: req },
  };

  const [result] = await M.match<
    ReadableStream<Uint8Array> | SpeechUrlResponse,
    | errors.BadRequestResponseError
    | errors.UnauthorizedResponseError
    | errors.PaymentRequiredResponseError
    | errors.ForbiddenResponseError
    | errors.NotFoundResponseError
    | errors.PayloadTooLargeResponseError
    | errors.TooManyRequestsResponseError
    | errors.InternalServerResponseError
    | errors.BadGatewayResponseError
    | errors.ServiceUnavailableResponseError
    | errors.EdgeNetworkTimeoutResponseError
    | errors.ProviderOverloadedResponseError
    | MelaraError
    | ResponseValidationError
    | ConnectionError
    | RequestAbortedError
    | RequestTimeoutError
    | InvalidRequestError
    | UnexpectedClientError
    | SDKValidationError
  >(
    M.stream(
      200,
      z.custom<ReadableStream<Uint8Array>>(x => x instanceof ReadableStream),
      { ctype: "audio/*" },
    ),
    M.json(200, SpeechUrlResponse$inboundSchema),
    M.jsonErr(400, errors.BadRequestResponseError$inboundSchema),
    M.jsonErr(401, errors.UnauthorizedResponseError$inboundSchema),
    M.jsonErr(402, errors.PaymentRequiredResponseError$inboundSchema),
    M.jsonErr(403, errors.ForbiddenResponseError$inboundSchema),
    M.jsonErr(404, errors.NotFoundResponseError$inboundSchema),
    M.jsonErr(413, errors.PayloadTooLargeResponseError$inboundSchema),
    M.jsonErr(429, errors.TooManyRequestsResponseError$inboundSchema),
    M.jsonErr(500, errors.InternalServerResponseError$inboundSchema),
    M.jsonErr(502, errors.BadGatewayResponseError$inboundSchema),
    M.jsonErr(503, errors.ServiceUnavailableResponseError$inboundSchema),
    M.jsonErr(524, errors.EdgeNetworkTimeoutResponseError$inboundSchema),
    M.jsonErr(529, errors.ProviderOverloadedResponseError$inboundSchema),
    M.fail("4XX"),
    M.fail("5XX"),
  )(response, req, { extraFields: responseFields });
  if (!result.ok) {
    return [result, { status: "complete", request: req, response }];
  }

  return [result, { status: "complete", request: req, response }];
}
