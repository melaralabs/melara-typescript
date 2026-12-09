import * as z from "zod/v4";
import { en } from "../../locales/en.js";
import { remap as remap$ } from "../../lib/primitives.js";
import * as models from "../index.js";
import { MelaraError } from "./melaraerror.js";

/**
 * Infrastructure Timeout - Provider request timed out at edge network
 */
export type EdgeNetworkTimeoutResponseErrorData = {
  /**
   * Error data for EdgeNetworkTimeoutResponse
   */
  error: models.EdgeNetworkTimeoutResponseErrorData;
  melaraMetadata?: { [k: string]: any } | null | undefined;
  userId?: string | null | undefined;
};

/**
 * Infrastructure Timeout - Provider request timed out at edge network
 */
export class EdgeNetworkTimeoutResponseError extends MelaraError {
  /**
   * Error data for EdgeNetworkTimeoutResponse
   */
  error: models.EdgeNetworkTimeoutResponseErrorData;
  melaraMetadata?: { [k: string]: any } | null | undefined;
  userId?: string | null | undefined;

  /** The original data that was passed to this error instance. */
  data$: EdgeNetworkTimeoutResponseErrorData;

  constructor(
    err: EdgeNetworkTimeoutResponseErrorData,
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

    this.name = "EdgeNetworkTimeoutResponseError";
  }
}

/** @internal */
export const EdgeNetworkTimeoutResponseError$inboundSchema: z.ZodType<
  EdgeNetworkTimeoutResponseError,
  unknown
> = z.object({
  error: models.EdgeNetworkTimeoutResponseErrorData$inboundSchema,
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

    return new EdgeNetworkTimeoutResponseError(remapped, {
      request: v.request$,
      response: v.response$,
      body: v.body$,
    });
  });
