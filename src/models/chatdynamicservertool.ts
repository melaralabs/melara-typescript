import * as z from "zod/v4";

/**
 * Melara web search tool configuration.
 */
export type ChatDynamicServerTool = {
  parameters?: { [k: string]: any } | undefined;
  type: "melara:web_search";
};

/** @internal */
export type ChatDynamicServerTool$Outbound = {
  parameters?: { [k: string]: any } | undefined;
  type: "melara:web_search";
};

/** @internal */
export const ChatDynamicServerTool$outboundSchema: z.ZodType<
  ChatDynamicServerTool$Outbound,
  ChatDynamicServerTool
> = z.object({
  parameters: z.record(z.string(), z.any()).optional(),
  type: z.literal("melara:web_search"),
});

export function chatDynamicServerToolToJSON(
  chatDynamicServerTool: ChatDynamicServerTool,
): string {
  return JSON.stringify(
    ChatDynamicServerTool$outboundSchema.parse(chatDynamicServerTool),
  );
}
