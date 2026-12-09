import * as z from "zod/v4";
import * as openEnums from "../types/enums.js";
import { OpenEnum } from "../types/enums.js";

/**
 * Opt-in level for surfacing routing metadata on the response under `melara_metadata`.
 */
export const MetadataLevel = {
  Disabled: "disabled",
  Enabled: "enabled",
} as const;
/**
 * Opt-in level for surfacing routing metadata on the response under `melara_metadata`.
 */
export type MetadataLevel = OpenEnum<typeof MetadataLevel>;

/** @internal */
export const MetadataLevel$outboundSchema: z.ZodType<string, MetadataLevel> =
  openEnums.outboundSchema(MetadataLevel);
