import * as z from "zod/v4";
import { ClosedEnum } from "../types/enums.js";

export const McpProtocolErrorType = {
  McpProtocolError: "mcp_protocol_error",
} as const;
export type McpProtocolErrorType = ClosedEnum<typeof McpProtocolErrorType>;

/**
 * The MCP server returned a protocol-level error
 */
export type McpProtocolError = {
  code: number | string;
  message: string;
  type: McpProtocolErrorType;
};

/** @internal */
export const McpProtocolErrorType$outboundSchema: z.ZodEnum<
  typeof McpProtocolErrorType
> = z.enum(McpProtocolErrorType);

/** @internal */
export type McpProtocolError$Outbound = {
  code: number | string;
  message: string;
  type: string;
};

/** @internal */
export const McpProtocolError$outboundSchema: z.ZodType<
  McpProtocolError$Outbound,
  McpProtocolError
> = z.object({
  code: z.union([z.int(), z.string()]),
  message: z.string(),
  type: McpProtocolErrorType$outboundSchema,
});

export function mcpProtocolErrorToJSON(
  mcpProtocolError: McpProtocolError,
): string {
  return JSON.stringify(
    McpProtocolError$outboundSchema.parse(mcpProtocolError),
  );
}
