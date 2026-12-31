import * as z from "zod/v4";
import { remap as remap$ } from "../lib/primitives.js";
import * as openEnums from "../types/enums.js";
import { OpenEnum } from "../types/enums.js";

/**
 * Video processing mode. `agentic` enables agentic video processing and `static` forces fixed-rate frame sampling on providers that support it (currently Google Gemini).
 */
export const InputVideoProcessing = {
  Agentic: "agentic",
  Static: "static",
} as const;
/**
 * Video processing mode. `agentic` enables agentic video processing and `static` forces fixed-rate frame sampling on providers that support it (currently Google Gemini).
 */
export type InputVideoProcessing = OpenEnum<typeof InputVideoProcessing>;

export type VideoMetadata = {
  fps?: number | undefined;
  startOffset?: string | number | undefined;
  endOffset?: string | number | undefined;
};

/**
 * Video input content item
 */
export type InputVideo = {
  /**
   * Video processing mode. `agentic` enables agentic video processing and `static` forces fixed-rate frame sampling on providers that support it (currently Google Gemini).
   */
  processing?: InputVideoProcessing | undefined;
  type: "input_video";
  /** Optional sampling and clipping metadata for the video input. */
  videoMetadata?: VideoMetadata | undefined;
  /**
   * A base64 data URL or remote URL that resolves to a video file
   */
  videoUrl: string;
};

/** @internal */
export const InputVideoProcessing$outboundSchema: z.ZodType<
  string,
  InputVideoProcessing
> = openEnums.outboundSchema(InputVideoProcessing);

/** @internal */
export type InputVideo$Outbound = {
  processing?: string | undefined;
  type: "input_video";
  video_metadata?: {
    fps?: number | undefined;
    start_offset?: string | number | undefined;
    end_offset?: string | number | undefined;
  } | undefined;
  video_url: string;
};

/** @internal */
export const InputVideo$outboundSchema: z.ZodType<
  InputVideo$Outbound,
  InputVideo
> = z.object({
  processing: InputVideoProcessing$outboundSchema.optional(),
  type: z.literal("input_video"),
  videoMetadata: z.object({
    fps: z.number().optional(),
    startOffset: z.union([z.string(), z.number()]).optional(),
    endOffset: z.union([z.string(), z.number()]).optional(),
  }).transform((v) => remap$(v, {
    startOffset: "start_offset",
    endOffset: "end_offset",
  })).optional(),
  videoUrl: z.string(),
}).transform((v) => {
  return remap$(v, {
    videoMetadata: "video_metadata",
    videoUrl: "video_url",
  });
});

export function inputVideoToJSON(inputVideo: InputVideo): string {
  return JSON.stringify(InputVideo$outboundSchema.parse(inputVideo));
}
