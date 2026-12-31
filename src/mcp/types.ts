import type { Tool } from "../lib/tool-types.js";

export interface McpToolAnnotations {
  readOnlyHint?: boolean | undefined;
  destructiveHint?: boolean | undefined;
  idempotentHint?: boolean | undefined;
  openWorldHint?: boolean | undefined;
}

export type MCPContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | {
      type: "resource";
      resource: { uri: string; text?: string | undefined; blob?: string | undefined; mimeType?: string | undefined };
    }
  | { type: string; [key: string]: unknown };

export interface MCPToolDescriptor {
  name: string;
  description?: string | undefined;
  inputSchema?: Record<string, unknown> | undefined;
  annotations?: McpToolAnnotations | undefined;
}

export interface MCPListToolsResult {
  tools: Array<MCPToolDescriptor>;
  nextCursor?: string | undefined;
}

export interface MCPCallToolResult {
  content: Array<MCPContentBlock>;
  isError?: boolean | undefined;
}

export interface MCPClientAdapter {
  listTools(params?: { cursor?: string | undefined }): Promise<MCPListToolsResult>;
  callTool(
    params: { name: string; arguments: Record<string, unknown> },
    options?: { signal?: AbortSignal | undefined },
  ): Promise<MCPCallToolResult>;
  close?(): Promise<void> | void;
}

export interface MCPCacheSnapshot {
  version: 1;
  serverId: string;
  fetchedAt: number;
  tools: Array<MCPToolDescriptor>;
}

export interface MCPCacheStore {
  get(key: string): Promise<MCPCacheSnapshot | null> | MCPCacheSnapshot | null;
  set(key: string, snapshot: MCPCacheSnapshot): Promise<void> | void;
  delete(key: string): Promise<void> | void;
}

export type MCPTool = Tool & {
  annotations?: McpToolAnnotations | undefined;
};
