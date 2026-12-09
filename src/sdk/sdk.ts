import { ClientSDK } from "../lib/sdks.js";
import { Beta } from "./beta.js";
import { Chat } from "./chat.js";
import { Embeddings } from "./embeddings.js";
import { Guardrails } from "./guardrails.js";
import { Images } from "./images.js";
import { Models } from "./models.js";
import { Responses } from "./responses.js";
import { Search } from "./search.js";
import { STT } from "./stt.js";
import { TTS } from "./tts.js";
// #region imports
import type { $ZodObject, $ZodShape, infer as zodInfer } from "zod/v4/core";
import {
  callModel as callModelFunc,
  type CallModelInput,
} from "../funcs/call-model.js";
import type { ModelResult } from "../lib/model-result.js";
import type { RequestOptions } from "../lib/sdks.js";
import { type Tool, ToolType } from "../lib/tool-types.js";
import { Realtime } from "./realtime.js";

export { ToolType };
// #endregion imports

export class Melara extends ClientSDK {

  private _guardrails?: Guardrails;
  get guardrails(): Guardrails {
    return (this._guardrails ??= new Guardrails(this._options));
  }

  private _tts?: TTS;
  get tts(): TTS {
    return (this._tts ??= new TTS(this._options));
  }

  private _stt?: STT;
  get stt(): STT {
    return (this._stt ??= new STT(this._options));
  }

  private _chat?: Chat;
  get chat(): Chat {
    return (this._chat ??= new Chat(this._options));
  }

  private _embeddings?: Embeddings;
  get embeddings(): Embeddings {
    return (this._embeddings ??= new Embeddings(this._options));
  }

  private _images?: Images;
  get images(): Images {
    return (this._images ??= new Images(this._options));
  }

  private _models?: Models;
  get models(): Models {
    return (this._models ??= new Models(this._options));
  }

  private _responses?: Responses;
  get responses(): Responses {
    return (this._responses ??= new Responses(this._options));
  }

  private _beta?: Beta;
  get beta(): Beta {
    return (this._beta ??= new Beta(this._options));
  }

  // #region sdk-class-body
  private _realtime?: Realtime;
  get realtime(): Realtime {
    return (this._realtime ??= new Realtime(this._options));
  }

  private _search?: Search;
  get search(): Search {
    return (this._search ??= new Search(this._options));
  }

  callModel<
    TTools extends readonly Tool[],
    TSharedSchema extends $ZodObject<$ZodShape> | undefined = undefined,
    TShared extends Record<string, unknown> = TSharedSchema extends
      $ZodObject<$ZodShape> ? zodInfer<TSharedSchema> : Record<string, never>,
  >(
    request: CallModelInput<TTools, TShared> & {
      sharedContextSchema?: TSharedSchema;
    },
    options?: RequestOptions,
  ): ModelResult<TTools, TShared> {
    return callModelFunc(this, request, options);
  }
  // #endregion sdk-class-body
}
