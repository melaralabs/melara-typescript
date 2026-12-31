import * as z from "zod/v4";

export type ChatDynamicServerToolType =
  | "melara:web_search"
  | "melara:web_fetch"
  | "melara:advisor"
  | "melara:subagent"
  | "melara:fusion"
  | "melara:apply_patch"
  | "melara:files"
  | "melara:image_generation"
  | "melara:datetime"
  | "melara:docs_search"
  | "melara:tool_search"
  | "melara:search_models";

/**
 * Melara server tool configuration.
 */
export type ChatDynamicServerTool = {
  parameters?: { [k: string]: any } | undefined;
  type: ChatDynamicServerToolType;
};

/** @internal */
export type ChatDynamicServerTool$Outbound = {
  parameters?: { [k: string]: any } | undefined;
  type: ChatDynamicServerToolType;
};

/** @internal */
export const ChatDynamicServerTool$outboundSchema: z.ZodType<
  ChatDynamicServerTool$Outbound,
  ChatDynamicServerTool
> = z.object({
  parameters: z.record(z.string(), z.any()).optional(),
  type: z.enum([
    "melara:web_search",
    "melara:web_fetch",
    "melara:advisor",
    "melara:subagent",
    "melara:fusion",
    "melara:apply_patch",
    "melara:files",
    "melara:image_generation",
    "melara:datetime",
    "melara:docs_search",
    "melara:tool_search",
    "melara:search_models",
  ]),
});

export function chatDynamicServerToolToJSON(
  chatDynamicServerTool: ChatDynamicServerTool,
): string {
  return JSON.stringify(
    ChatDynamicServerTool$outboundSchema.parse(chatDynamicServerTool),
  );
}
