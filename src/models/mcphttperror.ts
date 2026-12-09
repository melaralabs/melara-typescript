import * as z from "zod/v4";
import { ClosedEnum } from "../types/enums.js";

export const McpHttpErrorType = {
  HttpError: "http_error",
} as const;
export type McpHttpErrorType = ClosedEnum<typeof McpHttpErrorType>;

/**
 * The MCP server request failed at the HTTP layer
 */
export type McpHttpError = {
  code: number | string;
  message: string;
  type: McpHttpErrorType;
};

/** @internal */
export const McpHttpErrorType$outboundSchema: z.ZodEnum<
  typeof McpHttpErrorType
> = z.enum(McpHttpErrorType);

/** @internal */
export type McpHttpError$Outbound = {
  code: number | string;
  message: string;
  type: string;
};

/** @internal */
export const McpHttpError$outboundSchema: z.ZodType<
  McpHttpError$Outbound,
  McpHttpError
> = z.object({
  code: z.union([z.int(), z.string()]),
  message: z.string(),
  type: McpHttpErrorType$outboundSchema,
});

export function mcpHttpErrorToJSON(mcpHttpError: McpHttpError): string {
  return JSON.stringify(McpHttpError$outboundSchema.parse(mcpHttpError));
}
