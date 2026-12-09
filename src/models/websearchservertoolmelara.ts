import * as z from "zod/v4";
import { ClosedEnum } from "../types/enums.js";
import {
  WebSearchServerToolConfig,
  WebSearchServerToolConfig$Outbound,
  WebSearchServerToolConfig$outboundSchema,
} from "./websearchservertoolconfig.js";

export const WebSearchServerToolMelaraType = {
  MelaraWebSearch: "melara:web_search",
} as const;
export type WebSearchServerToolMelaraType = ClosedEnum<
  typeof WebSearchServerToolMelaraType
>;

/**
 * Melara built-in server tool: searches the web for current information
 */
export type WebSearchServerToolMelara = {
  /**
   * Configuration for the melara:web_search server tool
   */
  parameters?: WebSearchServerToolConfig | undefined;
  type: WebSearchServerToolMelaraType;
};

/** @internal */
export const WebSearchServerToolMelaraType$outboundSchema: z.ZodEnum<
  typeof WebSearchServerToolMelaraType
> = z.enum(WebSearchServerToolMelaraType);

/** @internal */
export type WebSearchServerToolMelara$Outbound = {
  parameters?: WebSearchServerToolConfig$Outbound | undefined;
  type: string;
};

/** @internal */
export const WebSearchServerToolMelara$outboundSchema: z.ZodType<
  WebSearchServerToolMelara$Outbound,
  WebSearchServerToolMelara
> = z.object({
  parameters: WebSearchServerToolConfig$outboundSchema.optional(),
  type: WebSearchServerToolMelaraType$outboundSchema,
});

export function webSearchServerToolMelaraToJSON(
  webSearchServerToolMelara: WebSearchServerToolMelara,
): string {
  return JSON.stringify(
    WebSearchServerToolMelara$outboundSchema.parse(
      webSearchServerToolMelara,
    ),
  );
}
