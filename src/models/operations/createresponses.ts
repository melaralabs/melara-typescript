import { en } from "../../locales/en.js";
import * as z from "zod/v4";
import { EventStream } from "../../lib/event-streams.js";
import { getResponseAbortSignal } from "../../lib/sdks.js";
import { remap as remap$ } from "../../lib/primitives.js";
import { safeParse } from "../../lib/schemas.js";
import { Result as SafeParseResult } from "../../types/fp.js";
import { SDKValidationError } from "../errors/sdkvalidationerror.js";
import { BadRequestResponseError$inboundSchema } from "../errors/badrequestresponseerror.js";
import { MelaraError } from "../errors/melaraerror.js";
import { PaymentRequiredResponseError$inboundSchema } from "../errors/paymentrequiredresponseerror.js";
import { ForbiddenResponseError$inboundSchema } from "../errors/forbiddenresponseerror.js";
import { InternalServerResponseError$inboundSchema } from "../errors/internalserverresponseerror.js";
import { ServiceUnavailableResponseError$inboundSchema } from "../errors/serviceunavailableresponseerror.js";
import { TooManyRequestsResponseError$inboundSchema } from "../errors/toomanyrequestsresponseerror.js";
import { UnauthorizedResponseError$inboundSchema } from "../errors/unauthorizedresponseerror.js";
import * as models from "../index.js";

export type CreateResponsesGlobals = {
  /**
   * The app identifier should be your app's URL and is used as the primary identifier for rankings.
   *
   * @remarks
   * This is used to track API usage per application.
   */
  httpReferer?: string | undefined;
  /**
   * The app display name allows you to customize how your app appears in Melara's dashboard.
   *
   * @remarks
   */
  appTitle?: string | undefined;
  /**
   * Comma-separated list of app categories (e.g. "cli-agent,cloud-agent"). Used for marketplace rankings.
   *
   * @remarks
   */
  appCategories?: string | undefined;
};

export type CreateResponsesRequest = {
  /**
   * The app identifier should be your app's URL and is used as the primary identifier for rankings.
   *
   * @remarks
   * This is used to track API usage per application.
   */
  httpReferer?: string | undefined;
  /**
   * The app display name allows you to customize how your app appears in Melara's dashboard.
   *
   * @remarks
   */
  appTitle?: string | undefined;
  /**
   * Comma-separated list of app categories (e.g. "cli-agent,cloud-agent"). Used for marketplace rankings.
   *
   * @remarks
   */
  appCategories?: string | undefined;
  /**
   * Opt-in to surface routing metadata on the response under `melara_metadata`. Defaults to `disabled`. The legacy header `X-Melara-Experimental-Metadata` is also accepted for backward compatibility.
   */
  xMelaraMetadata?: models.MetadataLevel | undefined;
  responsesRequest: models.ResponsesRequest;
};

export type CreateResponsesResponse =
  | models.OpenResponsesResult
  | EventStream<models.StreamEvents>;

/** @internal */
export type CreateResponsesRequest$Outbound = {
  "HTTP-Referer"?: string | undefined;
  appTitle?: string | undefined;
  appCategories?: string | undefined;
  "X-Melara-Metadata"?: string | undefined;
  ResponsesRequest: models.ResponsesRequest$Outbound;
};

/** @internal */
export const CreateResponsesRequest$outboundSchema: z.ZodType<
  CreateResponsesRequest$Outbound,
  CreateResponsesRequest
> = z.object({
  httpReferer: z.string().optional(),
  appTitle: z.string().optional(),
  appCategories: z.string().optional(),
  xMelaraMetadata: models.MetadataLevel$outboundSchema.optional(),
  responsesRequest: models.ResponsesRequest$outboundSchema,
}).transform((v) => {
  return remap$(v, {
    httpReferer: "HTTP-Referer",
    xMelaraMetadata: "X-Melara-Metadata",
    responsesRequest: "ResponsesRequest",
  });
});

export function createResponsesRequestToJSON(
  createResponsesRequest: CreateResponsesRequest,
): string {
  return JSON.stringify(
    CreateResponsesRequest$outboundSchema.parse(createResponsesRequest),
  );
}

/** @internal */
export function createResponsesResponseSchema(
  httpMeta?: { response: Response; request: Request },
): z.ZodType<
  CreateResponsesResponse,
  unknown
> {
  return z.union([
    models.OpenResponsesResult$inboundSchema,
    z.custom<ReadableStream<Uint8Array>>(x => x instanceof ReadableStream)
      .transform(stream => {
        const signal = httpMeta ? getResponseAbortSignal(httpMeta.response) : undefined;
        return new EventStream(stream, rawEvent => {
          if (rawEvent.data === "[DONE]") return { done: true, value: undefined };
          const decoded = safeParse(
            rawEvent.data,
            value => JSON.parse(value ?? "null"),
            en.responseValidationFailed,
          );
          if (decoded.ok) {
            const payload = decoded.value;
            const isRecord = (v: unknown): v is Record<string, unknown> =>
              typeof v === "object" && v !== null && !Array.isArray(v);
            const errorHolder = isRecord(payload) && isRecord(payload["error"])
              ? payload
              : isRecord(payload) && isRecord(payload["detail"]) && isRecord(payload["detail"]["error"])
              ? payload["detail"]
              : null;
            if (errorHolder && httpMeta) {
              const errObj = errorHolder["error"] as Record<string, unknown>;
              const code = errObj["code"];
              const schema = ["no_credits", "credits_exhausted", 402, "402"].includes(code as string | number)
                ? PaymentRequiredResponseError$inboundSchema
                : ["files_disabled", "route_not_allowed", "guardrail_blocked", 403, "403"].includes(code as string | number)
                ? ForbiddenResponseError$inboundSchema
                : [429, "429", "rate_limit_exceeded"].includes(code as string | number)
                ? TooManyRequestsResponseError$inboundSchema
                : [401, "401", "unauthorized"].includes(code as string | number)
                ? UnauthorizedResponseError$inboundSchema
                : [400, "400", "invalid_request"].includes(code as string | number)
                ? BadRequestResponseError$inboundSchema
                : [503, "503", "service_unavailable"].includes(code as string | number)
                ? ServiceUnavailableResponseError$inboundSchema
                : InternalServerResponseError$inboundSchema;
              const parsedErr = schema.safeParse({
                ...errorHolder,
                request$: httpMeta.request,
                response$: httpMeta.response,
                body$: rawEvent.data,
              });
              if (parsedErr.success) {
                throw parsedErr.data;
              }
              throw new MelaraError(en.apiError, {
                request: httpMeta.request,
                response: httpMeta.response,
                body: rawEvent.data ?? "",
              });
            }
          }
          return {
            done: false,
            value: models.ResponsesStreamingResponse$inboundSchema.parse(
              decoded.ok ? { ...rawEvent, data: decoded.value } : rawEvent,
            )?.data,
          };
        }, signal ? { signal } : undefined);
      }),
  ]);
}

/** @internal */
export const CreateResponsesResponse$inboundSchema: z.ZodType<
  CreateResponsesResponse,
  unknown
> = createResponsesResponseSchema();

export function createResponsesResponseFromJSON(
  jsonString: string,
): SafeParseResult<CreateResponsesResponse, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) => CreateResponsesResponse$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("CreateResponsesResponse"),
  );
}
