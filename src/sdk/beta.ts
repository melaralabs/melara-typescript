import { ClientSDK } from "../lib/sdks.js";
import { BetaResponses } from "./betaresponses.js";

export class Beta extends ClientSDK {
  private _responses?: BetaResponses;
  get responses(): BetaResponses {
    return (this._responses ??= new BetaResponses(this._options));
  }
}
