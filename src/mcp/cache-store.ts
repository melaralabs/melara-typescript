import { en } from "../locales/en.js";
import type { MCPCacheSnapshot, MCPCacheStore, MCPToolDescriptor, McpToolAnnotations } from "./types.js";

const MAX_SNAPSHOT_BYTES = 1024 * 1024;
export const MAX_SNAPSHOT_TOOLS = 256;
const utf8Encoder = new TextEncoder();

function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

function cloneSnapshot(snapshot: MCPCacheSnapshot): MCPCacheSnapshot {
  return structuredClone(snapshot);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeAnnotations(raw: unknown): McpToolAnnotations | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const out: McpToolAnnotations = {};
  for (const key of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const) {
    if (typeof raw[key] === "boolean") {
      out[key] = raw[key];
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function validateMCPToolDescriptor(raw: unknown): MCPToolDescriptor {
  if (!isRecord(raw) || typeof raw["name"] !== "string" || !raw["name"].trim()) {
    throw new Error(en.inputValidationFailed);
  }
  const descriptor: MCPToolDescriptor = { name: raw["name"] };
  if (typeof raw["description"] === "string") {
    descriptor.description = raw["description"];
  }
  if (raw["inputSchema"] !== undefined) {
    if (!isRecord(raw["inputSchema"])) {
      throw new Error(en.inputValidationFailed);
    }
    descriptor.inputSchema = raw["inputSchema"];
  }
  const annotations = sanitizeAnnotations(raw["annotations"]);
  if (annotations) {
    descriptor.annotations = annotations;
  }
  return descriptor;
}

export function serializeMCPCacheSnapshot(snapshot: MCPCacheSnapshot): string {
  const json = JSON.stringify(snapshot);
  if (utf8ByteLength(json) > MAX_SNAPSHOT_BYTES) {
    throw new Error(en.inputValidationFailed);
  }
  return json;
}

export function parseMCPCacheSnapshot(raw: string | MCPCacheSnapshot): MCPCacheSnapshot {
  if (typeof raw === "string" && utf8ByteLength(raw) > MAX_SNAPSHOT_BYTES) {
    throw new Error(en.inputValidationFailed);
  }
  const parsed: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (typeof raw !== "string" && utf8ByteLength(JSON.stringify(parsed)) > MAX_SNAPSHOT_BYTES) {
    throw new Error(en.inputValidationFailed);
  }
  if (!isRecord(parsed) || parsed["version"] !== 1) {
    throw new Error(en.inputValidationFailed);
  }
  if (typeof parsed["serverId"] !== "string" || !parsed["serverId"]) {
    throw new Error(en.inputValidationFailed);
  }
  if (typeof parsed["fetchedAt"] !== "number" || !Number.isFinite(parsed["fetchedAt"])) {
    throw new Error(en.inputValidationFailed);
  }
  if (!Array.isArray(parsed["tools"]) || parsed["tools"].length > MAX_SNAPSHOT_TOOLS) {
    throw new Error(en.inputValidationFailed);
  }
  const seen = new Set<string>();
  const tools: MCPToolDescriptor[] = [];
  for (const item of parsed["tools"]) {
    const desc = validateMCPToolDescriptor(item);
    if (seen.has(desc.name)) {
      throw new Error(en.duplicateToolName(desc.name));
    }
    seen.add(desc.name);
    tools.push(desc);
  }
  return cloneSnapshot({
    version: 1,
    serverId: parsed["serverId"],
    fetchedAt: parsed["fetchedAt"],
    tools,
  });
}

export class MemoryMCPCacheStore implements MCPCacheStore {
  private readonly entries = new Map<string, MCPCacheSnapshot>();

  constructor(private readonly maxEntries = 64) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new Error(en.inputValidationFailed);
    }
  }

  get(key: string): MCPCacheSnapshot | null {
    const hit = this.entries.get(key);
    if (!hit) {
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, hit);
    return cloneSnapshot(hit);
  }

  set(key: string, snapshot: MCPCacheSnapshot): void {
    const validated = parseMCPCacheSnapshot(snapshot);
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) {
        this.entries.delete(oldest);
      }
    }
    this.entries.set(key, validated);
  }

  delete(key: string): void {
    this.entries.delete(key);
  }
}
