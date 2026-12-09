import { en } from "../locales/en.js";
import * as z from "zod/v4";
import { safeParse } from "../lib/schemas.js";
import { Result as SafeParseResult } from "../types/fp.js";
import { SDKValidationError } from "./errors/sdkvalidationerror.js";

export type CodeInterpreterLogsOutput = {
  logs: string;
  type: "logs";
};

/** @internal */
export const CodeInterpreterLogsOutput$inboundSchema: z.ZodType<
  CodeInterpreterLogsOutput,
  unknown
> = z.object({
  logs: z.string(),
  type: z.literal("logs"),
});
/** @internal */
export type CodeInterpreterLogsOutput$Outbound = {
  logs: string;
  type: "logs";
};

/** @internal */
export const CodeInterpreterLogsOutput$outboundSchema: z.ZodType<
  CodeInterpreterLogsOutput$Outbound,
  CodeInterpreterLogsOutput
> = z.object({
  logs: z.string(),
  type: z.literal("logs"),
});

export function codeInterpreterLogsOutputToJSON(
  codeInterpreterLogsOutput: CodeInterpreterLogsOutput,
): string {
  return JSON.stringify(
    CodeInterpreterLogsOutput$outboundSchema.parse(codeInterpreterLogsOutput),
  );
}
export function codeInterpreterLogsOutputFromJSON(
  jsonString: string,
): SafeParseResult<CodeInterpreterLogsOutput, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) => CodeInterpreterLogsOutput$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("CodeInterpreterLogsOutput"),
  );
}
