import * as z from "zod/v4";
import { remap } from "../lib/primitives.js";

export type ListedModel = { id: string; object: "model"; created: number; ownedBy: string; mode?: string | undefined; maxInputTokens?: number | undefined; maxOutputTokens?: number | undefined; metadata?: { fallbacks: string[] } | undefined };
export type ModelsListResponse = { object: "list"; data: ListedModel[] };
export const ListedModel$inboundSchema: z.ZodType<ListedModel, unknown> = z.object({
  id: z.string(), object: z.literal("model"), created: z.int(), owned_by: z.string(),
  mode: z.string().optional(), max_input_tokens: z.int().optional(), max_output_tokens: z.int().optional(), metadata: z.object({ fallbacks: z.array(z.string()) }).optional(),
}).transform(v => remap(v, { owned_by: "ownedBy", max_input_tokens: "maxInputTokens", max_output_tokens: "maxOutputTokens" }));
export const ModelsListResponse$inboundSchema: z.ZodType<ModelsListResponse, unknown> = z.object({ object: z.literal("list"), data: z.array(ListedModel$inboundSchema) });
