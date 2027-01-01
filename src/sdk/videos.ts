import { en } from "../locales/en.js";
import {
  BaseResource,
  extensionForMime,
  isPlainObject,
  normalizeProviderInBody,
  normalizeProviderObject,
} from "../lib/sdk-request.js";
import type { RequestOptions } from "../lib/sdks.js";
import { pathToFunc } from "../lib/url.js";
import { InvalidRequestError } from "../models/errors/httpclienterrors.js";

export type VideoObject = {
  id: string;
  object?: string | undefined;
  status?: string | undefined;
  model?: string | undefined;
  progress?: number | null | undefined;
  created_at?: number | null | undefined;
  error?: string | { message?: string | undefined } | null | undefined;
  [key: string]: unknown;
};

export type VideoListResponse = {
  data: Array<VideoObject>;
  object?: string | undefined;
  has_more?: boolean | undefined;
  [key: string]: unknown;
};

export type VideoModelsResponse = {
  data: Array<Record<string, unknown>>;
};

export type VideoCreateRequest = {
  model: string;
  prompt?: string | undefined;
  seconds?: number | string | undefined;
  size?: string | undefined;
  resolution?: string | undefined;
  aspect_ratio?: string | undefined;
  generate_audio?: boolean | undefined;
  seed?: number | undefined;
  input_reference?: Blob | string | undefined;
  input_references?: Array<unknown> | undefined;
  frame_images?: Array<unknown> | undefined;
  [key: string]: unknown;
};

export type VideoListParams = {
  limit?: number | undefined;
  after?: string | undefined;
  order?: string | undefined;
};

const videoPath = pathToFunc("videos/{video_id}");
const videoContentPath = pathToFunc("videos/{video_id}/content");

export class Videos extends BaseResource {
  async create(
    request: VideoCreateRequest,
    options?: RequestOptions,
  ): Promise<VideoObject> {
    if (!isPlainObject(request)) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    if (typeof request.model !== "string" || !request.model.trim()) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    if ("promptText" in request || "prompt_text" in request) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    const hasInputReference =
      request.input_reference !== undefined && request.input_reference !== null;
    const hasFrameOrRefList =
      (Array.isArray(request.input_references) && request.input_references.length > 0)
      || (Array.isArray(request.frame_images) && request.frame_images.length > 0);
    if (hasInputReference && hasFrameOrRefList) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    const hasPrompt = typeof request.prompt === "string" && request.prompt.trim().length > 0;
    const hasRefs = hasInputReference || hasFrameOrRefList;
    if (!hasPrompt && !hasRefs) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }

    if (request.input_reference instanceof Blob) {
      const formData = new FormData();
      for (const [key, rawValue] of Object.entries(request)) {
        if (rawValue === undefined || rawValue === null || key === "input_reference") {
          continue;
        }
        const value = key === "provider" ? normalizeProviderObject(rawValue) : rawValue;
        if (value === undefined || value === null) {
          continue;
        }
        formData.append(
          key,
          typeof value === "object" ? JSON.stringify(value) : String(value),
        );
      }
      const ext = extensionForMime(request.input_reference.type);
      formData.append("input_reference", request.input_reference, `reference.${ext}`);
      return this.sendJson<VideoObject>(
        {
          operationID: "createVideo",
          method: "POST",
          path: "videos",
          body: formData,
        },
        options,
      );
    }

    const payload = normalizeProviderInBody(request);
    return this.sendJson<VideoObject>(
      {
        operationID: "createVideo",
        method: "POST",
        path: "videos",
        contentType: "application/json",
        body: JSON.stringify(payload),
      },
      options,
    );
  }

  async list(
    params?: VideoListParams,
    options?: RequestOptions,
  ): Promise<VideoListResponse> {
    const qs = new URLSearchParams();
    if (params?.limit !== undefined) {
      qs.set("limit", String(params.limit));
    }
    if (params?.after !== undefined) {
      qs.set("after", params.after);
    }
    if (params?.order !== undefined) {
      qs.set("order", params.order);
    }
    return this.sendJson<VideoListResponse>(
      {
        operationID: "listVideos",
        method: "GET",
        path: "videos",
        query: qs.toString() || undefined,
      },
      options,
    );
  }

  async get(
    videoId: string,
    options?: RequestOptions,
  ): Promise<VideoObject> {
    if (typeof videoId !== "string" || !videoId.trim()) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    return this.sendJson<VideoObject>(
      {
        operationID: "getVideo",
        method: "GET",
        path: videoPath({ video_id: videoId }),
      },
      options,
    );
  }

  async content(
    videoId: string,
    options?: RequestOptions,
  ): Promise<{ data: Uint8Array; contentType: string | null }> {
    if (typeof videoId !== "string" || !videoId.trim()) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    return this.sendBinary(
      {
        operationID: "getVideoContent",
        method: "GET",
        path: videoContentPath({ video_id: videoId }),
      },
      options,
    );
  }

  async listModels(options?: RequestOptions): Promise<VideoModelsResponse> {
    return this.sendJson<VideoModelsResponse>(
      {
        operationID: "listVideoModels",
        method: "GET",
        path: "videos/models",
      },
      options,
    );
  }
}
