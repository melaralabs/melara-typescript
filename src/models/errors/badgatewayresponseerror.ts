import * as z from "zod/v4";
import { en } from "../../locales/en.js";
import { remap as remap$ } from "../../lib/primitives.js";
import * as models from "../index.js";
import { MelaraError } from "./melaraerror.js";

/**
 * Bad Gateway - Provider/upstream API failure
 */
export type BadGatewayResponseErrorData = {
  /**
   * Error data for BadGatewayResponse
   */
  error: models.BadGatewayResponseErrorData;
  melaraMetadata?: { [k: string]: any } | null | undefined;
  userId?: string | null | undefined;
};

/**
 * Bad Gateway - Provider/upstream API failure
 */
export class BadGatewayResponseError extends MelaraError {
  /**
   * Error data for BadGatewayResponse
   */
  error: models.BadGatewayResponseErrorData;
  melaraMetadata?: { [k: string]: any } | null | undefined;
  userId?: string | null | undefined;

  /** The original data that was passed to this error instance. */
  data$: BadGatewayResponseErrorData;

  constructor(
    err: BadGatewayResponseErrorData,
    httpMeta: { response: Response; request: Request; body: string },
  ) {
    const message = en.apiError;
    super(message, httpMeta);
    this.data$ = err;
    this.error = err.error;
    if (err.melaraMetadata != null) {
      this.melaraMetadata = err.melaraMetadata;
    }
    if (err.userId != null) this.userId = err.userId;

    this.name = "BadGatewayResponseError";
  }
}

/** @internal */
export const BadGatewayResponseError$inboundSchema: z.ZodType<
  BadGatewayResponseError,
  unknown
> = z.object({
  error: models.BadGatewayResponseErrorData$inboundSchema,
  melara_metadata: z.nullable(z.record(z.string(), z.any())).optional(),
  user_id: z.nullable(z.string()).optional(),
  request$: z.custom<Request>(x => x instanceof Request),
  response$: z.custom<Response>(x => x instanceof Response),
  body$: z.string(),
})
  .transform((v) => {
    const remapped = remap$(v, {
      "melara_metadata": "melaraMetadata",
      "user_id": "userId",
    });

    return new BadGatewayResponseError(remapped, {
      request: v.request$,
      response: v.response$,
      body: v.body$,
    });
  });
