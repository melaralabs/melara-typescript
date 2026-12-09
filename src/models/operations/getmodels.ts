import * as z from "zod/v4";
import { remap } from "../../lib/primitives.js";
import { ModelsListResponse, ModelsListResponse$inboundSchema } from "../modelslistresponse.js";

export type GetModelsRequest = { includeMetadata?: boolean | undefined; httpReferer?: string | undefined; appTitle?: string | undefined };
export type GetModelsRequest$Outbound = { include_metadata?: boolean | undefined; "HTTP-Referer"?: string | undefined; appTitle?: string | undefined };
export type GetModelsResponse = { result: ModelsListResponse };
export const GetModelsRequest$outboundSchema: z.ZodType<GetModelsRequest$Outbound, GetModelsRequest> = z.object({
  includeMetadata: z.boolean().optional(), httpReferer: z.string().optional(), appTitle: z.string().optional(),
}).transform(v => remap(v, { includeMetadata: "include_metadata", httpReferer: "HTTP-Referer" }));
export const GetModelsResponse$inboundSchema: z.ZodType<GetModelsResponse, unknown> = z.object({ Result: ModelsListResponse$inboundSchema }).transform(v => ({ result: v.Result }));
