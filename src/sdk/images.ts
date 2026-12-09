import { imagesGenerate } from "../funcs/imagesGenerate.js";
import { ClientSDK, RequestOptions } from "../lib/sdks.js";
import * as operations from "../models/operations/index.js";
import { unwrapAsync } from "../types/fp.js";

export class Images extends ClientSDK {
  /**
   * Generate an image
   *
   * @remarks
   * Generates an image from a text prompt via the image generation router
   */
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

}
