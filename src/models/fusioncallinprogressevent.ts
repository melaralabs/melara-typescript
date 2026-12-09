import { en } from "../locales/en.js";
import * as z from "zod/v4";
import { remap as remap$ } from "../lib/primitives.js";
import { safeParse } from "../lib/schemas.js";
import { Result as SafeParseResult } from "../types/fp.js";
import { SDKValidationError } from "./errors/sdkvalidationerror.js";

/**
 * Provider-specific metadata. Support depends on the selected model.
 */
export type FusionCallInProgressEvent = {
  itemId: string;
  outputIndex: number;
  sequenceNumber: number;
  type: "response.fusion_call.in_progress";
};

/** @internal */
export const FusionCallInProgressEvent$inboundSchema: z.ZodType<
  FusionCallInProgressEvent,
  unknown
> = z.object({
  item_id: z.string(),
  output_index: z.int(),
  sequence_number: z.int(),
  type: z.literal("response.fusion_call.in_progress"),
}).transform((v) => {
  return remap$(v, {
    "item_id": "itemId",
    "output_index": "outputIndex",
    "sequence_number": "sequenceNumber",
  });
});

export function fusionCallInProgressEventFromJSON(
  jsonString: string,
): SafeParseResult<FusionCallInProgressEvent, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) => FusionCallInProgressEvent$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("FusionCallInProgressEvent"),
  );
}
