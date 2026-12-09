import * as z from "zod/v4";
import { en } from "../locales/en.js";
import { safeParse } from "../lib/schemas.js";
import { Result as SafeParseResult } from "../types/fp.js";
import { SDKValidationError } from "./errors/sdkvalidationerror.js";

/**
 * Error data for ServiceUnavailableResponse
 */
export type ServiceUnavailableResponseErrorData = {
  code: number | string;
  message: string;
  metadata?: { [k: string]: any } | null | undefined;
};

/** @internal */
export const ServiceUnavailableResponseErrorData$inboundSchema: z.ZodType<
  ServiceUnavailableResponseErrorData,
  unknown
> = z.object({
  code: z.union([z.int(), z.string()]),
  message: z.string().default(en.apiError),
  metadata: z.nullable(z.record(z.string(), z.any())).optional(),
});

export function serviceUnavailableResponseErrorDataFromJSON(
  jsonString: string,
): SafeParseResult<ServiceUnavailableResponseErrorData, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) =>
      ServiceUnavailableResponseErrorData$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("ServiceUnavailableResponseErrorData"),
  );
}
