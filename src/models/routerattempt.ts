import { en } from "../locales/en.js";
import * as z from "zod/v4";
import { safeParse } from "../lib/schemas.js";
import { Result as SafeParseResult } from "../types/fp.js";
import { SDKValidationError } from "./errors/sdkvalidationerror.js";

export type RouterAttempt = {
  model: string;
  provider: string;
  status: number;
};

/** @internal */
export const RouterAttempt$inboundSchema: z.ZodType<RouterAttempt, unknown> = z
  .object({
    model: z.string(),
    provider: z.string(),
    status: z.int(),
  });

export function routerAttemptFromJSON(
  jsonString: string,
): SafeParseResult<RouterAttempt, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) => RouterAttempt$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("RouterAttempt"),
  );
}
