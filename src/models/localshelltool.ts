import { en } from "../locales/en.js";
import * as z from "zod/v4";
import { safeParse } from "../lib/schemas.js";
import { ClosedEnum } from "../types/enums.js";
import { Result as SafeParseResult } from "../types/fp.js";
import { SDKValidationError } from "./errors/sdkvalidationerror.js";

export const LocalShellToolType = {
  LocalShell: "local_shell",
} as const;
export type LocalShellToolType = ClosedEnum<
  typeof LocalShellToolType
>;

/**
 * Local shell tool configuration
 */
export type LocalShellTool = {
  type: LocalShellToolType;
};

/** @internal */
export const LocalShellToolType$inboundSchema: z.ZodEnum<
  typeof LocalShellToolType
> = z.enum(LocalShellToolType);
/** @internal */
export const LocalShellToolType$outboundSchema: z.ZodEnum<
  typeof LocalShellToolType
> = LocalShellToolType$inboundSchema;

/** @internal */
export const LocalShellTool$inboundSchema: z.ZodType<
  LocalShellTool,
  unknown
> = z.object({
  type: LocalShellToolType$inboundSchema,
});
/** @internal */
export type LocalShellTool$Outbound = {
  type: string;
};

/** @internal */
export const LocalShellTool$outboundSchema: z.ZodType<
  LocalShellTool$Outbound,
  LocalShellTool
> = z.object({
  type: LocalShellToolType$outboundSchema,
});

export function localShellToolToJSON(
  localShellTool: LocalShellTool,
): string {
  return JSON.stringify(
    LocalShellTool$outboundSchema.parse(localShellTool),
  );
}
export function localShellToolFromJSON(
  jsonString: string,
): SafeParseResult<LocalShellTool, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) => LocalShellTool$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("LocalShellTool"),
  );
}
