import { sttCreateTranscriptionMultipart } from "../funcs/sttCreateTranscriptionMultipart.js";
import { ClientSDK, RequestOptions } from "../lib/sdks.js";
import * as models from "../models/index.js";
import * as operations from "../models/operations/index.js";
import { unwrapAsync } from "../types/fp.js";

export class STT extends ClientSDK {
  /**
   * Create transcription
   *
   * @remarks
   * Transcribes an uploaded audio file using multipart/form-data and returns the transcribed text.
   */
  async createTranscriptionMultipart(
    request: operations.CreateAudioTranscriptionsMultipartRequest,
    options?: RequestOptions,
  ): Promise<models.STTResponse> {
    return unwrapAsync(sttCreateTranscriptionMultipart(
      this,
      request,
      options,
    ));
  }
}
