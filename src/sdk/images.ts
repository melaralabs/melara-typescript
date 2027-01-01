import { en } from "../locales/en.js";
import { imagesGenerate } from "../funcs/imagesGenerate.js";
import {
  assertEmptyQuery,
  BaseResource,
  extensionForMime,
  isPlainObject,
  normalizeProviderInBody,
  normalizeProviderObject,
} from "../lib/sdk-request.js";
import type { RequestOptions } from "../lib/sdks.js";
import { InvalidRequestError } from "../models/errors/httpclienterrors.js";
import type { ImageGenerationResponse } from "../models/imagegenerationresponse.js";
import * as operations from "../models/operations/index.js";
import { unwrapAsync } from "../types/fp.js";

export type ImageEditRequest = {
  model: string;
  prompt?: string | undefined;
  image?: Blob | Array<Blob> | undefined;
  images?: Array<{ image_url: string }> | undefined;
  mask?: Blob | Array<Blob> | undefined;
  n?: number | undefined;
  size?: string | undefined;
  aspect_ratio?: string | undefined;
  resolution?: string | undefined;
  response_format?: "url" | "b64_json" | undefined;
  stream?: boolean | undefined;
  [key: string]: unknown;
};

export type ImageModelsResponse = {
  data: Array<Record<string, unknown>>;
};

const MAX_EDIT_IMAGES = 16;
const MAX_EDIT_BYTES = 32 * 1024 * 1024;

export class Images extends BaseResource {
  async generate(
    request: operations.CreateImagesRequest & {
      imageGenerationRequest: { stream?: false | undefined };
    },
    options?: RequestOptions,
  ): Promise<operations.CreateImagesResponse>;
  async generate(
    request: operations.CreateImagesRequest & {
      imageGenerationRequest: { stream: true };
    },
    options?: RequestOptions,
  ): Promise<operations.CreateImagesResponse>;
  async generate(
    request: operations.CreateImagesRequest,
    options?: RequestOptions,
  ): Promise<operations.CreateImagesResponse>;
  async generate(
    request: operations.CreateImagesRequest,
    options?: RequestOptions,
  ): Promise<operations.CreateImagesResponse> {
    return unwrapAsync(imagesGenerate(
      this,
      request,
      options,
    ));
  }

  async edit(
    request: ImageEditRequest & { stream: true },
    options?: RequestOptions,
  ): Promise<ReadableStream<Uint8Array>>;
  async edit(
    request: ImageEditRequest & { stream?: false | undefined },
    options?: RequestOptions,
  ): Promise<ImageGenerationResponse | Record<string, unknown>>;
  async edit(
    request: ImageEditRequest,
    options?: RequestOptions,
  ): Promise<ImageGenerationResponse | Record<string, unknown> | ReadableStream<Uint8Array>>;
  async edit(
    request: ImageEditRequest,
    options?: RequestOptions,
  ): Promise<ImageGenerationResponse | Record<string, unknown> | ReadableStream<Uint8Array>> {
    if (!isPlainObject(request) || typeof request.model !== "string" || !request.model.trim()) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    if (request.response_format === "b64_json" && request.stream === true) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    if (request.image !== undefined && request.images !== undefined) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    if (request.images !== undefined) {
      if (request.stream === true || request.mask !== undefined) {
        throw new InvalidRequestError(en.inputValidationFailed);
      }
      if (
        !Array.isArray(request.images)
        || request.images.length === 0
        || request.images.length > MAX_EDIT_IMAGES
      ) {
        throw new InvalidRequestError(en.inputValidationFailed);
      }
      const payload = normalizeProviderInBody(request);
      return this.sendJson(
        {
          operationID: "editImage",
          method: "POST",
          path: "images/edits",
          contentType: "application/json",
          body: JSON.stringify(payload),
        },
        options,
      );
    }
    const imgs = request.image === undefined
      ? []
      : Array.isArray(request.image)
      ? request.image
      : [request.image];
    if (imgs.length === 0 || imgs.length > MAX_EDIT_IMAGES) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    let totalBytes = 0;
    const formData = new FormData();
    const imgKey = imgs.length === 1 ? "image" : "image[]";
    for (let i = 0; i < imgs.length; i++) {
      const blob = imgs[i]!;
      totalBytes += blob.size;
      if (totalBytes > MAX_EDIT_BYTES) {
        throw new InvalidRequestError(en.inputValidationFailed);
      }
      formData.append(imgKey, blob, `image_${i}.${extensionForMime(blob.type)}`);
    }
    if (request.mask !== undefined) {
      const masks = Array.isArray(request.mask) ? request.mask : [request.mask];
      const maskKey = masks.length === 1 ? "mask" : "mask[]";
      for (let i = 0; i < masks.length; i++) {
        const blob = masks[i]!;
        totalBytes += blob.size;
        if (totalBytes > MAX_EDIT_BYTES) {
          throw new InvalidRequestError(en.inputValidationFailed);
        }
        formData.append(maskKey, blob, `mask_${i}.${extensionForMime(blob.type)}`);
      }
    }
    for (const [key, rawValue] of Object.entries(request)) {
      if (
        rawValue === undefined
        || rawValue === null
        || key === "image"
        || key === "images"
        || key === "mask"
      ) {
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
    const spec = {
      operationID: "editImage",
      method: "POST" as const,
      path: "images/edits",
      body: formData,
    };
    return request.stream === true
      ? this.sendSse(spec, options)
      : this.sendJson(spec, options);
  }

  async listModels(options?: RequestOptions): Promise<ImageModelsResponse> {
    assertEmptyQuery(options);
    return this.sendJson<ImageModelsResponse>(
      {
        operationID: "listImageModels",
        method: "GET",
        path: "images/models",
      },
      options,
    );
  }
}
