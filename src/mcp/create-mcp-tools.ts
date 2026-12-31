import { en } from "../locales/en.js";
import { tool as defineTool } from "../lib/tool.js";
import { assertUniqueToolNames } from "../lib/tool-executor.js";
import { MAX_SNAPSHOT_TOOLS, parseMCPCacheSnapshot, validateMCPToolDescriptor } from "./cache-store.js";
import { jsonSchemaToZodObject } from "./json-schema-to-zod.js";
import type {
  MCPCacheSnapshot,
  MCPCacheStore,
  MCPCallToolResult,
  MCPClientAdapter,
  MCPContentBlock,
  MCPTool,
  MCPToolDescriptor,
} from "./types.js";

export interface CreateMCPToolsOptions {
  client: MCPClientAdapter;
  serverId?: string | undefined;
  cache?: MCPCacheStore | undefined;
  cacheKey?: string | undefined;
  prefix?: string | undefined;
  maxTools?: number | undefined;
  maxPages?: number | undefined;
  closeOnError?: boolean | undefined;
}

export interface RehydrateMCPToolsOptions {
  prefix?: string | undefined;
}

function mapContentBlock(block: MCPContentBlock): Record<string, unknown> {
  if (typeof block !== "object" || block === null || Array.isArray(block)) {
    throw new Error(en.inputValidationFailed);
  }
  if (block.type === "text" && typeof block["text"] === "string") {
    return { type: "text", text: block["text"] };
  }
  if (block.type === "image" && typeof block["data"] === "string" && typeof block["mimeType"] === "string") {
    return { type: "image", data: block["data"], mimeType: block["mimeType"] };
  }
  if (block.type === "resource" && typeof block["resource"] === "object" && block["resource"] !== null) {
    return { type: "resource", resource: block["resource"] };
  }
  return { ...block };
}

function formatMCPResult(result: MCPCallToolResult): {
  content: Array<Record<string, unknown>>;
  isError: boolean;
} {
  return {
    content: Array.isArray(result.content) ? result.content.map(mapContentBlock) : [],
    isError: result.isError === true,
  };
}

function wrapDescriptor(
  descriptor: MCPToolDescriptor,
  client: MCPClientAdapter,
  prefix?: string,
): MCPTool {
  const remoteName = descriptor.name;
  const exposedName = prefix ? `${prefix}${remoteName}` : remoteName;
  const inputSchema = jsonSchemaToZodObject(descriptor.inputSchema);
  const built = defineTool({
    name: exposedName,
    ...(descriptor.description !== undefined ? { description: descriptor.description } : {}),
    inputSchema,
    execute: async (params, context) => {
      const result = await client.callTool(
        { name: remoteName, arguments: params as Record<string, unknown> },
        context?.abortSignal ? { signal: context.abortSignal } : undefined,
      );
      return formatMCPResult(result);
    },
  }) as MCPTool;
  if (descriptor.annotations) {
    built.annotations = { ...descriptor.annotations };
  }
  return built;
}

async function closeQuietly(client: MCPClientAdapter): Promise<void> {
  if (typeof client.close !== "function") {
    return;
  }
  try {
    await client.close();
  } catch {
    return;
  }
}

export function rehydrateMCPTools(
  snapshot: MCPCacheSnapshot | string,
  client: MCPClientAdapter,
  options?: RehydrateMCPToolsOptions,
): Array<MCPTool> {
  const validated = parseMCPCacheSnapshot(snapshot);
  const tools = validated.tools.map((desc) => wrapDescriptor(desc, client, options?.prefix));
  assertUniqueToolNames(tools);
  return tools;
}

export async function createMCPTools(
  options: CreateMCPToolsOptions,
): Promise<{ tools: Array<MCPTool>; snapshot: MCPCacheSnapshot }> {
  const {
    client,
    serverId = "default",
    cache,
    cacheKey,
    prefix,
    maxTools = 200,
    maxPages = 20,
    closeOnError = false,
  } = options;

  if (!Number.isInteger(maxTools) || maxTools < 1 || maxTools > MAX_SNAPSHOT_TOOLS) {
    throw new Error(en.inputValidationFailed);
  }

  try {
    if (cache && cacheKey) {
      const cached = await cache.get(cacheKey);
      if (cached) {
        const validated = parseMCPCacheSnapshot(cached);
        return {
          tools: rehydrateMCPTools(validated, client, { prefix }),
          snapshot: validated,
        };
      }
    }

    const descriptors: Array<MCPToolDescriptor> = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const res = await client.listTools(cursor !== undefined ? { cursor } : undefined);
      if (!res || !Array.isArray(res.tools)) {
        throw new Error(en.inputValidationFailed);
      }
      for (const item of res.tools) {
        if (descriptors.length >= maxTools) {
          throw new Error(en.inputValidationFailed);
        }
        descriptors.push(validateMCPToolDescriptor(item));
      }
      if (!res.nextCursor) {
        cursor = undefined;
        break;
      }
      if (typeof res.nextCursor !== "string" || seenCursors.has(res.nextCursor)) {
        throw new Error(en.inputValidationFailed);
      }
      seenCursors.add(res.nextCursor);
      cursor = res.nextCursor;
    }
    if (cursor !== undefined) {
      throw new Error(en.inputValidationFailed);
    }

    const snapshot: MCPCacheSnapshot = {
      version: 1,
      serverId,
      fetchedAt: Date.now(),
      tools: descriptors,
    };
    const tools = rehydrateMCPTools(snapshot, client, { prefix });
    if (cache && cacheKey) {
      await cache.set(cacheKey, snapshot);
    }
    return { tools, snapshot };
  } catch (err) {
    if (closeOnError) {
      await closeQuietly(client);
    }
    throw err;
  }
}
