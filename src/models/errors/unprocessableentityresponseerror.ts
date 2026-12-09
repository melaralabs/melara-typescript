import * as z from "zod/v4";
import { en } from "../../locales/en.js";
import { remap as remap$ } from "../../lib/primitives.js";
import * as models from "../index.js";
import { MelaraError } from "./melaraerror.js";

/**
 * Unprocessable Entity - Semantic validation failure
 */
export type UnprocessableEntityResponseErrorData = {
  /**
   * Error data for UnprocessableEntityResponse
   */
  error: models.UnprocessableEntityResponseErrorData;
  melaraMetadata?: { [k: string]: any } | null | undefined;
  userId?: string | null | undefined;
};

/**
 * Unprocessable Entity - Semantic validation failure
 */
export class UnprocessableEntityResponseError extends MelaraError {
  /**
   * Error data for UnprocessableEntityResponse
   */
  error: models.UnprocessableEntityResponseErrorData;
  melaraMetadata?: { [k: string]: any } | null | undefined;
  userId?: string | null | undefined;

  /** The original data that was passed to this error instance. */
  data$: UnprocessableEntityResponseErrorData;

  constructor(
    err: UnprocessableEntityResponseErrorData,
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

    this.name = "UnprocessableEntityResponseError";
  }
}

/** @internal */
export const UnprocessableEntityResponseError$inboundSchema: z.ZodType<
  UnprocessableEntityResponseError,
  unknown
> = z.object({
  error: models.UnprocessableEntityResponseErrorData$inboundSchema,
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

    return new UnprocessableEntityResponseError(remapped, {
      request: v.request$,
      response: v.response$,
      body: v.body$,
    });
  });
