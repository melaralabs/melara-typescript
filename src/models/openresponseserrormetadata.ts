import { en } from "../locales/en.js";
import * as z from "zod/v4";
import { safeParse } from "../lib/schemas.js";
import { Result as SafeParseResult } from "../types/fp.js";
import {
  AlignmentCallRecord,
  AlignmentCallRecord$inboundSchema,
} from "./alignmentcallrecord.js";
import {
  AlignmentRejected,
  AlignmentRejected$inboundSchema,
} from "./alignmentrejected.js";
import { SDKValidationError } from "./errors/sdkvalidationerror.js";

/**
 * Beta. The result of the alignment plugin for this request; the shape may change.
 */
export type OpenResponsesErrorMetadataAlignment = {
  /**
   * One record per evaluated assistant message of the request, in the order the messages were produced.
   */
  calls: Array<AlignmentCallRecord>;
  rejected?: AlignmentRejected | undefined;
};

/**
 * Melara-specific details of a failed response, such as the alignment object of an alignment error.
 */
export type OpenResponsesErrorMetadata = {
  /**
   * Beta. The result of the alignment plugin for this request; the shape may change.
   */
  alignment?: OpenResponsesErrorMetadataAlignment | undefined;
};

/** @internal */
export const OpenResponsesErrorMetadataAlignment$inboundSchema: z.ZodType<
  OpenResponsesErrorMetadataAlignment,
  unknown
> = z.object({
  calls: z.array(AlignmentCallRecord$inboundSchema),
  rejected: AlignmentRejected$inboundSchema.optional(),
});

export function openResponsesErrorMetadataAlignmentFromJSON(
  jsonString: string,
): SafeParseResult<OpenResponsesErrorMetadataAlignment, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) =>
      OpenResponsesErrorMetadataAlignment$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("OpenResponsesErrorMetadataAlignment"),
  );
}

/** @internal */
export const OpenResponsesErrorMetadata$inboundSchema: z.ZodType<
  OpenResponsesErrorMetadata,
  unknown
> = z.object({
  alignment: z.lazy(() => OpenResponsesErrorMetadataAlignment$inboundSchema)
    .optional(),
});

export function openResponsesErrorMetadataFromJSON(
  jsonString: string,
): SafeParseResult<OpenResponsesErrorMetadata, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) => OpenResponsesErrorMetadata$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("OpenResponsesErrorMetadata"),
  );
}
