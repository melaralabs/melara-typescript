import * as z from "zod/v4";
import { en } from "../locales/en.js";
import { remap as remap$ } from "../lib/primitives.js";
import { safeParse } from "../lib/schemas.js";
import { Result as SafeParseResult } from "../types/fp.js";
import { SDKValidationError } from "./errors/sdkvalidationerror.js";
import {
  ImageGenerationUsage,
  ImageGenerationUsage$inboundSchema,
} from "./imagegenerationusage.js";

export type ImageGenerationResponseData = {
  /**
   * Base64-encoded image bytes
   */
  b64Json?: string | null | undefined;
  url?: string | null | undefined;
  revisedPrompt?: string | null | undefined;
  /**
   * Media type (MIME type) of the image, e.g. `image/png`, `image/jpeg`, `image/webp`, `image/svg+xml`. May be omitted if the format could not be determined.
   */
  mediaType?: string | null | undefined;
};

/**
 * Image generation response
 */
export type ImageGenerationResponse = {
  /**
   * Unix timestamp (seconds) when the image was generated
   */
  created: number;
  /** Signed URL expiration Unix timestamp (seconds), when URL delivery is used. */
  expiresAt?: number | null | undefined;
  /**
   * Generated images
   */
  data: Array<ImageGenerationResponseData>;
  /**
   * Token and cost usage for the image generation request, when available
   */
  usage?: ImageGenerationUsage | undefined;
};

/** @internal */
export const ImageGenerationResponseData$inboundSchema: z.ZodType<
  ImageGenerationResponseData,
  unknown
> = z.object({
  b64_json: z.string().nullish(),
  url: z.string().nullish(),
  revised_prompt: z.string().nullish(),
  media_type: z.string().nullish(),
}).refine(v => v.b64_json != null || v.url != null, { message: en.imageResultMissing }).transform((v) => {
  return remap$(v, {
    "b64_json": "b64Json",
    "media_type": "mediaType",
    "revised_prompt": "revisedPrompt",
  });
});

export function imageGenerationResponseDataFromJSON(
  jsonString: string,
): SafeParseResult<ImageGenerationResponseData, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) => ImageGenerationResponseData$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("ImageGenerationResponseData"),
  );
}

/** @internal */
export const ImageGenerationResponse$inboundSchema: z.ZodType<
  ImageGenerationResponse,
  unknown
> = z.object({
  created: z.int(),
  expires_at: z.nullable(z.int()).optional(),
  data: z.array(z.lazy(() => ImageGenerationResponseData$inboundSchema)),
  usage: ImageGenerationUsage$inboundSchema.optional(),
}).transform((v) => {
  return remap$(v, {
    "expires_at": "expiresAt",
  });
});

export function imageGenerationResponseFromJSON(
  jsonString: string,
): SafeParseResult<ImageGenerationResponse, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) => ImageGenerationResponse$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("ImageGenerationResponse"),
  );
}
