import { en } from "../locales/en.js";
import * as z from "zod/v4";
import { remap as remap$ } from "../lib/primitives.js";
import { safeParse } from "../lib/schemas.js";
import { Result as SafeParseResult } from "../types/fp.js";
import { SDKValidationError } from "./errors/sdkvalidationerror.js";

/**
 * Provider-specific metadata. Support depends on the selected model.
 */
export type FusionCallCompletedEvent = {
  itemId: string;
  outputIndex: number;
  sequenceNumber: number;
  type: "response.fusion_call.completed";
};

/** @internal */
export const FusionCallCompletedEvent$inboundSchema: z.ZodType<
  FusionCallCompletedEvent,
  unknown
> = z.object({
  item_id: z.string(),
  output_index: z.int(),
  sequence_number: z.int(),
  type: z.literal("response.fusion_call.completed"),
}).transform((v) => {
  return remap$(v, {
    "item_id": "itemId",
    "output_index": "outputIndex",
    "sequence_number": "sequenceNumber",
  });
});

export function fusionCallCompletedEventFromJSON(
  jsonString: string,
): SafeParseResult<FusionCallCompletedEvent, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) => FusionCallCompletedEvent$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("FusionCallCompletedEvent"),
  );
}
