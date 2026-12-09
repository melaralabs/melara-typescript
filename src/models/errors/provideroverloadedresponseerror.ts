import * as z from "zod/v4";
import { en } from "../../locales/en.js";
import { remap as remap$ } from "../../lib/primitives.js";
import * as models from "../index.js";
import { MelaraError } from "./melaraerror.js";

/**
 * Provider Overloaded - Provider is temporarily overloaded
 */
export type ProviderOverloadedResponseErrorData = {
  /**
   * Error data for ProviderOverloadedResponse
   */
  error: models.ProviderOverloadedResponseErrorData;
  melaraMetadata?: { [k: string]: any } | null | undefined;
  userId?: string | null | undefined;
};

/**
 * Provider Overloaded - Provider is temporarily overloaded
 */
export class ProviderOverloadedResponseError extends MelaraError {
  /**
   * Error data for ProviderOverloadedResponse
   */
  error: models.ProviderOverloadedResponseErrorData;
  melaraMetadata?: { [k: string]: any } | null | undefined;
  userId?: string | null | undefined;

  /** The original data that was passed to this error instance. */
  data$: ProviderOverloadedResponseErrorData;

  constructor(
    err: ProviderOverloadedResponseErrorData,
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

    this.name = "ProviderOverloadedResponseError";
  }
}

/** @internal */
export const ProviderOverloadedResponseError$inboundSchema: z.ZodType<
  ProviderOverloadedResponseError,
  unknown
> = z.object({
  error: models.ProviderOverloadedResponseErrorData$inboundSchema,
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

    return new ProviderOverloadedResponseError(remapped, {
      request: v.request$,
      response: v.response$,
      body: v.body$,
    });
  });
