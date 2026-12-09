import * as z from "zod/v4";
import { remap as remap$ } from "../lib/primitives.js";
import * as openEnums from "../types/enums.js";
import { OpenEnum } from "../types/enums.js";

/**
 * Provider-specific metadata. Support depends on the selected model.
 */
export const PresetEnum = {
  GeneralHigh: "general-high",
  GeneralBudget: "general-budget",
  GeneralFast: "general-fast",
} as const;
/**
 * Provider-specific metadata. Support depends on the selected model.
 */
export type PresetEnum = OpenEnum<typeof PresetEnum>;

export type Parameters2 = string | number | boolean;

export type Parameters1 = string | number | boolean;

export type Parameters3 =
  | string
  | number
  | boolean
  | Array<string | number | boolean | null>
  | { [k: string]: string | number | boolean | null };

export type FusionPluginTool = {
  /**
   * Optional configuration forwarded as the tool's `parameters` object.
   */
  parameters?: {
    [k: string]:
      | string
      | number
      | boolean
      | Array<string | number | boolean | null>
      | { [k: string]: string | number | boolean | null }
      | null;
  } | undefined;
  /**
   * Provider-specific metadata. Support depends on the selected model.
   */
  type: string;
};

export type FusionPlugin = {
  /**
   * Provider-specific metadata. Support depends on the selected model.
   */
  analysisModels?: Array<string> | undefined;
  /**
   * Provider-specific metadata. Support depends on the selected model.
   */
  enabled?: boolean | undefined;
  id: "fusion";
  /**
   * Provider-specific metadata. Support depends on the selected model.
   */
  maxToolCalls?: number | undefined;
  /**
   * Provider-specific metadata. Support depends on the selected model.
   */
  model?: string | undefined;
  /**
   * Provider-specific metadata. Support depends on the selected model.
   */
  preset?: PresetEnum | undefined;
  /**
   * Provider-specific metadata. Support depends on the selected model.
   */
  tools?: Array<FusionPluginTool> | undefined;
};

/** @internal */
export const PresetEnum$outboundSchema: z.ZodType<string, PresetEnum> =
  openEnums.outboundSchema(PresetEnum);

/** @internal */
export type Parameters2$Outbound = string | number | boolean;

/** @internal */
export const Parameters2$outboundSchema: z.ZodType<
  Parameters2$Outbound,
  Parameters2
> = z.union([z.string(), z.number(), z.boolean()]);

export function parameters2ToJSON(parameters2: Parameters2): string {
  return JSON.stringify(Parameters2$outboundSchema.parse(parameters2));
}

/** @internal */
export type Parameters1$Outbound = string | number | boolean;

/** @internal */
export const Parameters1$outboundSchema: z.ZodType<
  Parameters1$Outbound,
  Parameters1
> = z.union([z.string(), z.number(), z.boolean()]);

export function parameters1ToJSON(parameters1: Parameters1): string {
  return JSON.stringify(Parameters1$outboundSchema.parse(parameters1));
}

/** @internal */
export type Parameters3$Outbound =
  | string
  | number
  | boolean
  | Array<string | number | boolean | null>
  | { [k: string]: string | number | boolean | null };

/** @internal */
export const Parameters3$outboundSchema: z.ZodType<
  Parameters3$Outbound,
  Parameters3
> = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.nullable(z.union([z.string(), z.number(), z.boolean()]))),
  z.record(
    z.string(),
    z.nullable(z.union([z.string(), z.number(), z.boolean()])),
  ),
]);

export function parameters3ToJSON(parameters3: Parameters3): string {
  return JSON.stringify(Parameters3$outboundSchema.parse(parameters3));
}

/** @internal */
export type FusionPluginTool$Outbound = {
  parameters?: {
    [k: string]:
      | string
      | number
      | boolean
      | Array<string | number | boolean | null>
      | { [k: string]: string | number | boolean | null }
      | null;
  } | undefined;
  type: string;
};

/** @internal */
export const FusionPluginTool$outboundSchema: z.ZodType<
  FusionPluginTool$Outbound,
  FusionPluginTool
> = z.object({
  parameters: z.record(
    z.string(),
    z.nullable(
      z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.array(z.nullable(z.union([z.string(), z.number(), z.boolean()]))),
        z.record(
          z.string(),
          z.nullable(z.union([z.string(), z.number(), z.boolean()])),
        ),
      ]),
    ),
  ).optional(),
  type: z.string(),
});

export function fusionPluginToolToJSON(
  fusionPluginTool: FusionPluginTool,
): string {
  return JSON.stringify(
    FusionPluginTool$outboundSchema.parse(fusionPluginTool),
  );
}

/** @internal */
export type FusionPlugin$Outbound = {
  analysis_models?: Array<string> | undefined;
  enabled?: boolean | undefined;
  id: "fusion";
  max_tool_calls?: number | undefined;
  model?: string | undefined;
  preset?: string | undefined;
  tools?: Array<FusionPluginTool$Outbound> | undefined;
};

/** @internal */
export const FusionPlugin$outboundSchema: z.ZodType<
  FusionPlugin$Outbound,
  FusionPlugin
> = z.object({
  analysisModels: z.array(z.string()).optional(),
  enabled: z.boolean().optional(),
  id: z.literal("fusion"),
  maxToolCalls: z.int().optional(),
  model: z.string().optional(),
  preset: PresetEnum$outboundSchema.optional(),
  tools: z.array(z.lazy(() => FusionPluginTool$outboundSchema)).optional(),
}).transform((v) => {
  return remap$(v, {
    analysisModels: "analysis_models",
    maxToolCalls: "max_tool_calls",
  });
});

export function fusionPluginToJSON(fusionPlugin: FusionPlugin): string {
  return JSON.stringify(FusionPlugin$outboundSchema.parse(fusionPlugin));
}
