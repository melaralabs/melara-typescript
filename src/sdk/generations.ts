import { en } from "../locales/en.js";
import { BaseResource } from "../lib/sdk-request.js";
import type { RequestOptions } from "../lib/sdks.js";
import { InvalidRequestError } from "../models/errors/httpclienterrors.js";

export type ActivityView = {
  id: string;
  time?: string | undefined;
  model?: string | undefined;
  keyName?: string | null | undefined;
  maker?: string | null | undefined;
  appName?: string | null | undefined;
  appSource?: "auto_router" | "classifier" | "auto_classifier" | "see_for_me" | null | undefined;
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  cachedTokens?: number | undefined;
  cacheWriteTokens?: number | undefined;
  reasoningTokens?: number | undefined;
  tokensPerSecond?: number | null | undefined;
  firstTokenMs?: number | null | undefined;
  routingOverheadMs?: number | null | undefined;
  finishReason?: string | null | undefined;
  usageType?: "plan" | "credits" | "byok" | null | undefined;
  cost?: number | string | undefined;
  durationMs?: number | null | undefined;
  status?: "ok" | "error" | undefined;
  errorCode?: string | null | undefined;
  tags?: Array<string> | undefined;
  guardrails?: Array<string> | undefined;
  parentGenerationId?: string | undefined;
  spawnedBy?: string | undefined;
  currency?: string | undefined;
  [key: string]: unknown;
};

export class Generations extends BaseResource {
  async get(id: string, options?: RequestOptions): Promise<ActivityView> {
    if (typeof id !== "string" || !id.trim()) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    const qs = new URLSearchParams({ id: id.trim() });
    return this.sendJson<ActivityView>(
      {
        operationID: "getGeneration",
        method: "GET",
        path: "generation",
        query: qs.toString(),
      },
      options,
    );
  }
}
