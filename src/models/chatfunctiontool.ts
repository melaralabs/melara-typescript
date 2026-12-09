import * as z from "zod/v4";
import { remap as remap$ } from "../lib/primitives.js";
import { ClosedEnum } from "../types/enums.js";
import {
  ChatContentCacheControl,
  ChatContentCacheControl$Outbound,
  ChatContentCacheControl$outboundSchema,
} from "./chatcontentcachecontrol.js";
import {
  ChatDynamicServerTool,
  ChatDynamicServerTool$Outbound,
  ChatDynamicServerTool$outboundSchema,
} from "./chatdynamicservertool.js";
import {
  ChatWebSearchShorthand,
  ChatWebSearchShorthand$Outbound,
  ChatWebSearchShorthand$outboundSchema,
} from "./chatwebsearchshorthand.js";
import {
  MelaraWebSearchServerTool,
  MelaraWebSearchServerTool$Outbound,
  MelaraWebSearchServerTool$outboundSchema,
} from "./melarawebsearchservertool.js";

/**
 * Function definition for tool calling
 */
export type ChatFunctionToolFunctionFunction = {
  /**
   * Function description for the model
   */
  description?: string | undefined;
  /**
   * Function name (a-z, A-Z, 0-9, underscores, dashes, max 64 chars)
   */
  name: string;
  /**
   * Function parameters as JSON Schema object
   */
  parameters?: { [k: string]: any } | undefined;
  /**
   * Enable strict schema adherence
   */
  strict?: boolean | null | undefined;
};

export const ChatFunctionToolType = {
  Function: "function",
} as const;
export type ChatFunctionToolType = ClosedEnum<typeof ChatFunctionToolType>;

export type ChatFunctionToolFunction = {
  /**
   * Anthropic-style cache breakpoint for the content part. Interchangeable with the OpenAI-style `prompt_cache_breakpoint` marker: Melara converts between the two based on the provider serving the request.
   */
  cacheControl?: ChatContentCacheControl | undefined;
  /**
   * Function definition for tool calling
   */
  function: ChatFunctionToolFunctionFunction;
  type: ChatFunctionToolType;
};

/**
 * Tool definition for function calling (regular function or Melara built-in server tool)
 */
export type ChatFunctionTool =
  | ChatFunctionToolFunction
  | MelaraWebSearchServerTool
  | ChatWebSearchShorthand
  | ChatDynamicServerTool;

/** @internal */
export type ChatFunctionToolFunctionFunction$Outbound = {
  description?: string | undefined;
  name: string;
  parameters?: { [k: string]: any } | undefined;
  strict?: boolean | null | undefined;
};

/** @internal */
export const ChatFunctionToolFunctionFunction$outboundSchema: z.ZodType<
  ChatFunctionToolFunctionFunction$Outbound,
  ChatFunctionToolFunctionFunction
> = z.object({
  description: z.string().optional(),
  name: z.string(),
  parameters: z.record(z.string(), z.any()).optional(),
  strict: z.nullable(z.boolean()).optional(),
});

export function chatFunctionToolFunctionFunctionToJSON(
  chatFunctionToolFunctionFunction: ChatFunctionToolFunctionFunction,
): string {
  return JSON.stringify(
    ChatFunctionToolFunctionFunction$outboundSchema.parse(
      chatFunctionToolFunctionFunction,
    ),
  );
}

/** @internal */
export const ChatFunctionToolType$outboundSchema: z.ZodEnum<
  typeof ChatFunctionToolType
> = z.enum(ChatFunctionToolType);

/** @internal */
export type ChatFunctionToolFunction$Outbound = {
  cache_control?: ChatContentCacheControl$Outbound | undefined;
  function: ChatFunctionToolFunctionFunction$Outbound;
  type: string;
};

/** @internal */
export const ChatFunctionToolFunction$outboundSchema: z.ZodType<
  ChatFunctionToolFunction$Outbound,
  ChatFunctionToolFunction
> = z.object({
  cacheControl: ChatContentCacheControl$outboundSchema.optional(),
  function: z.lazy(() => ChatFunctionToolFunctionFunction$outboundSchema),
  type: ChatFunctionToolType$outboundSchema,
}).transform((v) => {
  return remap$(v, {
    cacheControl: "cache_control",
  });
});

export function chatFunctionToolFunctionToJSON(
  chatFunctionToolFunction: ChatFunctionToolFunction,
): string {
  return JSON.stringify(
    ChatFunctionToolFunction$outboundSchema.parse(chatFunctionToolFunction),
  );
}

/** @internal */
export type ChatFunctionTool$Outbound =
  | ChatFunctionToolFunction$Outbound
  | MelaraWebSearchServerTool$Outbound
  | ChatWebSearchShorthand$Outbound
  | ChatDynamicServerTool$Outbound;

/** @internal */
export const ChatFunctionTool$outboundSchema: z.ZodType<
  ChatFunctionTool$Outbound,
  ChatFunctionTool
> = z.union([
  z.lazy(() => ChatFunctionToolFunction$outboundSchema),
  MelaraWebSearchServerTool$outboundSchema,
  ChatWebSearchShorthand$outboundSchema,
  ChatDynamicServerTool$outboundSchema,
]);

export function chatFunctionToolToJSON(
  chatFunctionTool: ChatFunctionTool,
): string {
  return JSON.stringify(
    ChatFunctionTool$outboundSchema.parse(chatFunctionTool),
  );
}
