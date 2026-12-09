import { en } from "../locales/en.js";
import * as z from "zod/v4";
import { safeParse } from "../lib/schemas.js";
import { Result as SafeParseResult } from "../types/fp.js";
import {
  AlignmentCallRecord,
  AlignmentCallRecord$inboundSchema,
} from "./alignmentcallrecord.js";
import { SDKValidationError } from "./errors/sdkvalidationerror.js";

/**
 * Beta. The result of the alignment plugin for this request; the shape may change.
 */
export type Alignment = {
  /**
   * One record per evaluated assistant message of the request, in the order the messages were produced.
   */
  calls: Array<AlignmentCallRecord>;
};

/** @internal */
export const Alignment$inboundSchema: z.ZodType<Alignment, unknown> = z.object({
  calls: z.array(AlignmentCallRecord$inboundSchema),
});

export function alignmentFromJSON(
  jsonString: string,
): SafeParseResult<Alignment, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) => Alignment$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("Alignment"),
  );
}
