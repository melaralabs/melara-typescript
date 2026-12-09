import { en } from "../locales/en.js";
import * as z from "zod/v4";
import { safeParse } from "../lib/schemas.js";
import { ClosedEnum } from "../types/enums.js";
import { Result as SafeParseResult } from "../types/fp.js";
import { SDKValidationError } from "./errors/sdkvalidationerror.js";
import {
  ToolCallStatus,
  ToolCallStatus$inboundSchema,
  ToolCallStatus$outboundSchema,
} from "./toolcallstatus.js";

export const OutputWebSearchServerToolItemTypeURL = {
  Url: "url",
} as const;
export type OutputWebSearchServerToolItemTypeURL = ClosedEnum<
  typeof OutputWebSearchServerToolItemTypeURL
>;

export type OutputWebSearchServerToolItemSource = {
  type: OutputWebSearchServerToolItemTypeURL;
  url: string;
};

export const OutputWebSearchServerToolItemTypeSearch = {
  Search: "search",
} as const;
export type OutputWebSearchServerToolItemTypeSearch = ClosedEnum<
  typeof OutputWebSearchServerToolItemTypeSearch
>;

/**
 * The search action performed, matching OpenAI web_search_call.action shape. Includes the query the model issued and optional source URLs returned by the search provider.
 */
export type OutputWebSearchServerToolItemAction = {
  query: string;
  sources?: Array<OutputWebSearchServerToolItemSource> | undefined;
  type: OutputWebSearchServerToolItemTypeSearch;
};

export const OutputWebSearchServerToolItemTypeMelaraWebSearch = {
  MelaraWebSearch: "melara:web_search",
} as const;
export type OutputWebSearchServerToolItemTypeMelaraWebSearch = ClosedEnum<
  typeof OutputWebSearchServerToolItemTypeMelaraWebSearch
>;

/**
 * An melara:web_search server tool output item
 */
export type OutputWebSearchServerToolItem = {
  /**
   * The search action performed, matching OpenAI web_search_call.action shape. Includes the query the model issued and optional source URLs returned by the search provider.
   */
  action?: OutputWebSearchServerToolItemAction | undefined;
  id?: string | undefined;
  status: ToolCallStatus;
  type: OutputWebSearchServerToolItemTypeMelaraWebSearch;
};

/** @internal */
export const OutputWebSearchServerToolItemTypeURL$inboundSchema: z.ZodEnum<
  typeof OutputWebSearchServerToolItemTypeURL
> = z.enum(OutputWebSearchServerToolItemTypeURL);
/** @internal */
export const OutputWebSearchServerToolItemTypeURL$outboundSchema: z.ZodEnum<
  typeof OutputWebSearchServerToolItemTypeURL
> = OutputWebSearchServerToolItemTypeURL$inboundSchema;

/** @internal */
export const OutputWebSearchServerToolItemSource$inboundSchema: z.ZodType<
  OutputWebSearchServerToolItemSource,
  unknown
> = z.object({
  type: OutputWebSearchServerToolItemTypeURL$inboundSchema,
  url: z.string(),
});
/** @internal */
export type OutputWebSearchServerToolItemSource$Outbound = {
  type: string;
  url: string;
};

/** @internal */
export const OutputWebSearchServerToolItemSource$outboundSchema: z.ZodType<
  OutputWebSearchServerToolItemSource$Outbound,
  OutputWebSearchServerToolItemSource
> = z.object({
  type: OutputWebSearchServerToolItemTypeURL$outboundSchema,
  url: z.string(),
});

export function outputWebSearchServerToolItemSourceToJSON(
  outputWebSearchServerToolItemSource: OutputWebSearchServerToolItemSource,
): string {
  return JSON.stringify(
    OutputWebSearchServerToolItemSource$outboundSchema.parse(
      outputWebSearchServerToolItemSource,
    ),
  );
}
export function outputWebSearchServerToolItemSourceFromJSON(
  jsonString: string,
): SafeParseResult<OutputWebSearchServerToolItemSource, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) =>
      OutputWebSearchServerToolItemSource$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("OutputWebSearchServerToolItemSource"),
  );
}

/** @internal */
export const OutputWebSearchServerToolItemTypeSearch$inboundSchema: z.ZodEnum<
  typeof OutputWebSearchServerToolItemTypeSearch
> = z.enum(OutputWebSearchServerToolItemTypeSearch);
/** @internal */
export const OutputWebSearchServerToolItemTypeSearch$outboundSchema: z.ZodEnum<
  typeof OutputWebSearchServerToolItemTypeSearch
> = OutputWebSearchServerToolItemTypeSearch$inboundSchema;

/** @internal */
export const OutputWebSearchServerToolItemAction$inboundSchema: z.ZodType<
  OutputWebSearchServerToolItemAction,
  unknown
> = z.object({
  query: z.string(),
  sources: z.array(
    z.lazy(() => OutputWebSearchServerToolItemSource$inboundSchema),
  ).optional(),
  type: OutputWebSearchServerToolItemTypeSearch$inboundSchema,
});
/** @internal */
export type OutputWebSearchServerToolItemAction$Outbound = {
  query: string;
  sources?: Array<OutputWebSearchServerToolItemSource$Outbound> | undefined;
  type: string;
};

/** @internal */
export const OutputWebSearchServerToolItemAction$outboundSchema: z.ZodType<
  OutputWebSearchServerToolItemAction$Outbound,
  OutputWebSearchServerToolItemAction
> = z.object({
  query: z.string(),
  sources: z.array(
    z.lazy(() => OutputWebSearchServerToolItemSource$outboundSchema),
  ).optional(),
  type: OutputWebSearchServerToolItemTypeSearch$outboundSchema,
});

export function outputWebSearchServerToolItemActionToJSON(
  outputWebSearchServerToolItemAction: OutputWebSearchServerToolItemAction,
): string {
  return JSON.stringify(
    OutputWebSearchServerToolItemAction$outboundSchema.parse(
      outputWebSearchServerToolItemAction,
    ),
  );
}
export function outputWebSearchServerToolItemActionFromJSON(
  jsonString: string,
): SafeParseResult<OutputWebSearchServerToolItemAction, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) =>
      OutputWebSearchServerToolItemAction$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("OutputWebSearchServerToolItemAction"),
  );
}

/** @internal */
export const OutputWebSearchServerToolItemTypeMelaraWebSearch$inboundSchema:
  z.ZodEnum<typeof OutputWebSearchServerToolItemTypeMelaraWebSearch> = z
    .enum(OutputWebSearchServerToolItemTypeMelaraWebSearch);
/** @internal */
export const OutputWebSearchServerToolItemTypeMelaraWebSearch$outboundSchema:
  z.ZodEnum<typeof OutputWebSearchServerToolItemTypeMelaraWebSearch> =
    OutputWebSearchServerToolItemTypeMelaraWebSearch$inboundSchema;

/** @internal */
export const OutputWebSearchServerToolItem$inboundSchema: z.ZodType<
  OutputWebSearchServerToolItem,
  unknown
> = z.object({
  action: z.lazy(() => OutputWebSearchServerToolItemAction$inboundSchema)
    .optional(),
  id: z.string().optional(),
  status: ToolCallStatus$inboundSchema,
  type: OutputWebSearchServerToolItemTypeMelaraWebSearch$inboundSchema,
});
/** @internal */
export type OutputWebSearchServerToolItem$Outbound = {
  action?: OutputWebSearchServerToolItemAction$Outbound | undefined;
  id?: string | undefined;
  status: string;
  type: string;
};

/** @internal */
export const OutputWebSearchServerToolItem$outboundSchema: z.ZodType<
  OutputWebSearchServerToolItem$Outbound,
  OutputWebSearchServerToolItem
> = z.object({
  action: z.lazy(() => OutputWebSearchServerToolItemAction$outboundSchema)
    .optional(),
  id: z.string().optional(),
  status: ToolCallStatus$outboundSchema,
  type: OutputWebSearchServerToolItemTypeMelaraWebSearch$outboundSchema,
});

export function outputWebSearchServerToolItemToJSON(
  outputWebSearchServerToolItem: OutputWebSearchServerToolItem,
): string {
  return JSON.stringify(
    OutputWebSearchServerToolItem$outboundSchema.parse(
      outputWebSearchServerToolItem,
    ),
  );
}
export function outputWebSearchServerToolItemFromJSON(
  jsonString: string,
): SafeParseResult<OutputWebSearchServerToolItem, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) => OutputWebSearchServerToolItem$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("OutputWebSearchServerToolItem"),
  );
}
