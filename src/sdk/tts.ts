import { type SpeechUrlResponse, ttsCreateSpeech } from "../funcs/ttsCreateSpeech.js";
import { assertEmptyQuery, BaseResource } from "../lib/sdk-request.js";
import type { RequestOptions } from "../lib/sdks.js";
import * as operations from "../models/operations/index.js";
import { unwrapAsync } from "../types/fp.js";

export type { SpeechUrlResponse };

export type SpeechModelsResponse = {
  data: Array<Record<string, unknown>>;
};

export class TTS extends BaseResource {
  async createSpeech(
    request: operations.CreateAudioSpeechRequest & {
      speechRequest: { outputDelivery: "url" };
    },
    options?: RequestOptions,
  ): Promise<SpeechUrlResponse | ReadableStream<Uint8Array>>;
  async createSpeech(
    request: operations.CreateAudioSpeechRequest & {
      speechRequest: { outputDelivery?: "stream" | undefined };
    },
    options?: RequestOptions,
  ): Promise<ReadableStream<Uint8Array>>;
  async createSpeech(
    request: operations.CreateAudioSpeechRequest,
    options?: RequestOptions,
  ): Promise<ReadableStream<Uint8Array> | SpeechUrlResponse>;
  async createSpeech(
    request: operations.CreateAudioSpeechRequest,
    options?: RequestOptions,
  ): Promise<ReadableStream<Uint8Array> | SpeechUrlResponse> {
    return unwrapAsync(ttsCreateSpeech(
      this,
      request,
      options,
    ));
  }

  async listModels(options?: RequestOptions): Promise<SpeechModelsResponse> {
    assertEmptyQuery(options);
    return this.sendJson<SpeechModelsResponse>(
      {
        operationID: "listSpeechModels",
        method: "GET",
        path: "audio/speech/models",
      },
      options,
    );
  }
}
