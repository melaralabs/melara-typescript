import { en } from "../locales/en.js";
import * as z from "zod/v4";
import { remap as remap$ } from "../lib/primitives.js";
import { safeParse } from "../lib/schemas.js";
import { Result as SafeParseResult } from "../types/fp.js";
import { SDKValidationError } from "./errors/sdkvalidationerror.js";
import { StreamLogprob, StreamLogprob$inboundSchema } from "./streamlogprob.js";

/**
 * Event emitted when text streaming is complete
 */
export type TextDoneEvent = {
  contentIndex: number;
  itemId: string;
  logprobs?: Array<StreamLogprob> | null | undefined;
  outputIndex: number;
  sequenceNumber?: number | undefined;
  text: string;
  type: "response.output_text.done";
};

/** @internal */
export const TextDoneEvent$inboundSchema: z.ZodType<TextDoneEvent, unknown> = z
  .object({
    content_index: z.int(),
    item_id: z.string(),
    logprobs: z.array(StreamLogprob$inboundSchema).nullish(),
    output_index: z.int(),
    sequence_number: z.int().optional(),
    text: z.string(),
    type: z.literal("response.output_text.done"),
  }).transform((v) => {
    return remap$(v, {
      "content_index": "contentIndex",
      "item_id": "itemId",
      "output_index": "outputIndex",
      "sequence_number": "sequenceNumber",
    });
  });

export function textDoneEventFromJSON(
  jsonString: string,
): SafeParseResult<TextDoneEvent, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) => TextDoneEvent$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("TextDoneEvent"),
  );
}
