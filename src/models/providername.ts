import * as z from "zod/v4";
import * as openEnums from "../types/enums.js";
import { OpenEnum } from "../types/enums.js";

export const ProviderName = {
  Melara: "Melara",
} as const;
export type ProviderName = OpenEnum<typeof ProviderName>;

/** @internal */
export const ProviderName$inboundSchema: z.ZodType<ProviderName, unknown> =
  openEnums.inboundSchema(ProviderName);
/** @internal */
export const ProviderName$outboundSchema: z.ZodType<string, ProviderName> =
  openEnums.outboundSchema(ProviderName);
