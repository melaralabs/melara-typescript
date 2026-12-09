import * as z from "zod/v4";
import { en } from "../locales/en.js";
import { safeParse } from "../lib/schemas.js";
import { Result as SafeParseResult } from "../types/fp.js";
import { SDKValidationError } from "./errors/sdkvalidationerror.js";

/**
 * Error data for UnauthorizedResponse
 */
export type UnauthorizedResponseErrorData = {
  code: number | string;
  message: string;
  metadata?: { [k: string]: any } | null | undefined;
};

/** @internal */
export const UnauthorizedResponseErrorData$inboundSchema: z.ZodType<
  UnauthorizedResponseErrorData,
  unknown
> = z.object({
  code: z.union([z.int(), z.string()]),
  message: z.string().default(en.apiError),
  metadata: z.nullable(z.record(z.string(), z.any())).optional(),
});

export function unauthorizedResponseErrorDataFromJSON(
  jsonString: string,
): SafeParseResult<UnauthorizedResponseErrorData, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) => UnauthorizedResponseErrorData$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("UnauthorizedResponseErrorData"),
  );
}
