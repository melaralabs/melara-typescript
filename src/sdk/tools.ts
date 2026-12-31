import { en } from "../locales/en.js";
import { BaseResource } from "../lib/sdk-request.js";
import type { RequestOptions } from "../lib/sdks.js";
import { pathToFunc } from "../lib/url.js";
import { InvalidRequestError } from "../models/errors/httpclienterrors.js";

export type PublicToolItem = {
  id: string;
  name: string;
  group?: string | undefined;
  description?: string | undefined;
  status?: "available" | "coming_soon" | undefined;
  configurable?: boolean | undefined;
  api_formats?: Array<string> | undefined;
  engines?: Array<string> | undefined;
  [key: string]: unknown;
};

export type ListToolsParams = {
  offset?: number | undefined;
  limit?: number | undefined;
  apiFormat?: string | undefined;
};

export type ListToolsResponse = {
  data: Array<PublicToolItem>;
  links: { next: string | null };
  total_count: number;
};

export type GetToolResponse = {
  data: PublicToolItem;
};

const toolPath = pathToFunc("tools/{name}");

export class Tools extends BaseResource {
  async list(
    params?: ListToolsParams,
    options?: RequestOptions,
  ): Promise<ListToolsResponse> {
    const qs = new URLSearchParams();
    if (params?.offset !== undefined) {
      if (!Number.isInteger(params.offset) || params.offset < 0) {
        throw new InvalidRequestError(en.inputValidationFailed);
      }
      qs.set("offset", String(params.offset));
    }
    if (params?.limit !== undefined) {
      if (!Number.isInteger(params.limit) || params.limit < 1 || params.limit > 100) {
        throw new InvalidRequestError(en.inputValidationFailed);
      }
      qs.set("limit", String(params.limit));
    }
    if (params?.apiFormat !== undefined) {
      if (typeof params.apiFormat !== "string" || !params.apiFormat.trim()) {
        throw new InvalidRequestError(en.inputValidationFailed);
      }
      qs.set("api_format", params.apiFormat.trim());
    }
    return this.sendJson<ListToolsResponse>(
      {
        operationID: "listTools",
        method: "GET",
        path: "tools",
        query: qs.toString() || undefined,
      },
      options,
    );
  }

  async get(name: string, options?: RequestOptions): Promise<GetToolResponse> {
    if (typeof name !== "string" || !name.trim()) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    return this.sendJson<GetToolResponse>(
      {
        operationID: "getTool",
        method: "GET",
        path: toolPath({ name }),
        followAliasRedirect: true,
      },
      options,
    );
  }
}
