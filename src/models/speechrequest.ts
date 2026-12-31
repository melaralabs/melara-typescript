import * as z from "zod/v4";
import { remap as remap$ } from "../lib/primitives.js";
import * as openEnums from "../types/enums.js";
import { OpenEnum } from "../types/enums.js";
import {
  SpeechInputReference,
  SpeechInputReference$Outbound,
  SpeechInputReference$outboundSchema,
} from "./speechinputreference.js";
import {
  TraceConfig,
  TraceConfig$Outbound,
  TraceConfig$outboundSchema,
} from "./traceconfig.js";

/**
 * Audio output format
 */
export const SpeechRequestResponseFormat = {
  Mp3: "mp3",
  Pcm: "pcm",
} as const;
/**
 * Audio output format
 */
export type SpeechRequestResponseFormat = OpenEnum<
  typeof SpeechRequestResponseFormat
>;

/**
 * Text-to-speech request input
 */
export type SpeechRequest = {
  /**
   * Text to synthesize
   */
  input: string;
  /**
   * Reference content for stateless voice cloning or voice design. Audio mode: one to three `input_audio` parts, each optionally paired with a `text` part carrying its transcript (a single clip accepts its transcript before or after it; with multiple clips each transcript immediately follows its clip); only routed to endpoints that support voice cloning (and multiple references when more than one part is sent). Image mode: exactly one `image_url` part; only routed to endpoints that support image references. The two modes cannot be mixed. An empty array is treated as no reference.
   */
  inputReferences?: Array<SpeechInputReference> | undefined;
  /**
   * TTS model identifier
   */
  model: string;
  /**
   * Audio output format
   */
  responseFormat?: SpeechRequestResponseFormat | undefined;
  /** Delivery mode for synthesized audio (`"stream"` or `"url"`). */
  outputDelivery?: "stream" | "url" | undefined;
  /**
   * A unique identifier for grouping related requests (e.g., a conversation or agent workflow). Used for observability grouping in Broadcast and private logging; never sent to the provider. If provided in both the request body and the x-session-id header, the body value takes precedence. Maximum of 256 characters.
   */
  sessionId?: string | undefined;
  /**
   * Playback speed multiplier. Honored by models that support it (e.g. OpenAI TTS). Other providers either ignore it or return a 400 for a non-default value when the model has no speed control.
   */
  speed?: number | undefined;
  /**
   * Metadata for observability and tracing. Known keys (trace_id, trace_name, span_name, generation_name, parent_span_id) have special handling. Additional keys are passed through as custom metadata to configured broadcast destinations.
   */
  trace?: TraceConfig | undefined;
  /**
   * A unique identifier representing your end-user. Forwarded to Broadcast and private logging as the end-user id; never sent to the provider.
   */
  user?: string | undefined;
  guardrails?: Array<string> | undefined;
  /**
   * Voice identifier (provider-specific).
   */
  voice?: string | undefined;
};

/** @internal */
export const SpeechRequestResponseFormat$outboundSchema: z.ZodType<
  string,
  SpeechRequestResponseFormat
> = openEnums.outboundSchema(SpeechRequestResponseFormat);

/** @internal */
export type SpeechRequest$Outbound = {
  input: string;
  input_references?: Array<SpeechInputReference$Outbound> | undefined;
  model: string;
  output_delivery?: "stream" | "url" | undefined;
  response_format: string;
  session_id?: string | undefined;
  speed?: number | undefined;
  trace?: TraceConfig$Outbound | undefined;
  user?: string | undefined;
  guardrails?: Array<string> | undefined;
  voice?: string | undefined;
};

/** @internal */
export const SpeechRequest$outboundSchema: z.ZodType<
  SpeechRequest$Outbound,
  SpeechRequest
> = z.object({
  input: z.string(),
  inputReferences: z.array(SpeechInputReference$outboundSchema).optional(),
  model: z.string(),
  outputDelivery: z.enum(["stream", "url"]).optional(),
  responseFormat: SpeechRequestResponseFormat$outboundSchema.default("pcm"),
  sessionId: z.string().optional(),
  speed: z.number().optional(),
  trace: TraceConfig$outboundSchema.optional(),
  guardrails: z.array(z.string()).optional(),
  user: z.string().optional(),
  voice: z.string().optional(),
}).transform((v) => {
  return remap$(v, {
    inputReferences: "input_references",
    outputDelivery: "output_delivery",
    responseFormat: "response_format",
    sessionId: "session_id",
  });
});

export function speechRequestToJSON(speechRequest: SpeechRequest): string {
  return JSON.stringify(SpeechRequest$outboundSchema.parse(speechRequest));
}
