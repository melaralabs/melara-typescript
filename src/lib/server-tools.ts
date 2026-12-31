export const MELARA_SERVER_TOOL_NAMES = [
  "web_search",
  "web_fetch",
  "advisor",
  "subagent",
  "fusion",
  "apply_patch",
  "files",
  "image_generation",
  "datetime",
  "docs_search",
  "tool_search",
  "search_models",
] as const;

export type MelaraServerToolName = (typeof MELARA_SERVER_TOOL_NAMES)[number];
export type MelaraServerToolType = `melara:${MelaraServerToolName}`;

export type MelaraServerTool<
  TName extends MelaraServerToolName = MelaraServerToolName,
> = {
  type: `melara:${TName}`;
  parameters?: Record<string, unknown>;
};

export function isMelaraServerTool(value: unknown): value is MelaraServerTool {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const typeVal = (value as { type?: unknown }).type;
  return typeof typeVal === "string" && typeVal.startsWith("melara:");
}

export function melaraServerTool<TName extends MelaraServerToolName>(
  name: TName,
  parameters?: Record<string, unknown>,
): MelaraServerTool<TName> {
  if (parameters && Object.keys(parameters).length > 0) {
    return { type: `melara:${name}`, parameters };
  }
  return { type: `melara:${name}` };
}

export const melaraServerTools = {
  webSearch: (parameters?: Record<string, unknown>) =>
    melaraServerTool("web_search", parameters),
  webFetch: (parameters?: Record<string, unknown>) =>
    melaraServerTool("web_fetch", parameters),
  advisor: (parameters?: Record<string, unknown>) =>
    melaraServerTool("advisor", parameters),
  subagent: (parameters?: Record<string, unknown>) =>
    melaraServerTool("subagent", parameters),
  fusion: (parameters?: Record<string, unknown>) =>
    melaraServerTool("fusion", parameters),
  applyPatch: (parameters?: Record<string, unknown>) =>
    melaraServerTool("apply_patch", parameters),
  files: (parameters?: Record<string, unknown>) =>
    melaraServerTool("files", parameters),
  imageGeneration: (parameters?: Record<string, unknown>) =>
    melaraServerTool("image_generation", parameters),
  datetime: (parameters?: Record<string, unknown>) =>
    melaraServerTool("datetime", parameters),
  docsSearch: (parameters?: Record<string, unknown>) =>
    melaraServerTool("docs_search", parameters),
  toolSearch: (parameters?: Record<string, unknown>) =>
    melaraServerTool("tool_search", parameters),
  searchModels: (parameters?: Record<string, unknown>) =>
    melaraServerTool("search_models", parameters),
} as const;
