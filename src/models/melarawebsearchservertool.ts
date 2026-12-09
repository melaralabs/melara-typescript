import * as z from "zod/v4";
import { ClosedEnum } from "../types/enums.js";
import {
  WebSearchConfig,
  WebSearchConfig$Outbound,
  WebSearchConfig$outboundSchema,
} from "./websearchconfig.js";

export const MelaraWebSearchServerToolType = {
  MelaraWebSearch: "melara:web_search",
} as const;
export type MelaraWebSearchServerToolType = ClosedEnum<
  typeof MelaraWebSearchServerToolType
>;

/**
 * Melara built-in server tool: searches the web for current information
 */
export type MelaraWebSearchServerTool = {
  parameters?: WebSearchConfig | undefined;
  type: MelaraWebSearchServerToolType;
};

/** @internal */
export const MelaraWebSearchServerToolType$outboundSchema: z.ZodEnum<
  typeof MelaraWebSearchServerToolType
> = z.enum(MelaraWebSearchServerToolType);

/** @internal */
export type MelaraWebSearchServerTool$Outbound = {
  parameters?: WebSearchConfig$Outbound | undefined;
  type: string;
};

/** @internal */
export const MelaraWebSearchServerTool$outboundSchema: z.ZodType<
  MelaraWebSearchServerTool$Outbound,
  MelaraWebSearchServerTool
> = z.object({
  parameters: WebSearchConfig$outboundSchema.optional(),
  type: MelaraWebSearchServerToolType$outboundSchema,
});

export function melaraWebSearchServerToolToJSON(
  melaraWebSearchServerTool: MelaraWebSearchServerTool,
): string {
  return JSON.stringify(
    MelaraWebSearchServerTool$outboundSchema.parse(
      melaraWebSearchServerTool,
    ),
  );
}
