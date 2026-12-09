import * as z from "zod/v4";
import { en } from "../locales/en.js";
import { safeParse } from "../lib/schemas.js";
import { Result as SafeParseResult } from "../types/fp.js";
import { SDKValidationError } from "./errors/sdkvalidationerror.js";

/**
 * Error data for GatewayTimeoutResponse
 */
export type GatewayTimeoutResponseErrorData = {
  code: number | string;
  message: string;
  metadata?: { [k: string]: any } | null | undefined;
};

/** @internal */
export const GatewayTimeoutResponseErrorData$inboundSchema: z.ZodType<
  GatewayTimeoutResponseErrorData,
  unknown
> = z.object({
  code: z.union([z.int(), z.string()]),
  message: z.string().default(en.apiError),
  metadata: z.nullable(z.record(z.string(), z.any())).optional(),
});

export function gatewayTimeoutResponseErrorDataFromJSON(
  jsonString: string,
): SafeParseResult<GatewayTimeoutResponseErrorData, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) => GatewayTimeoutResponseErrorData$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("GatewayTimeoutResponseErrorData"),
  );
}
