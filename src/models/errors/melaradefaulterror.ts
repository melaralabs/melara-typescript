import { MelaraError } from "./melaraerror.js";
import { en } from "../../locales/en.js";

/** The fallback error class if no more specific error class is matched */
export class MelaraDefaultError extends MelaraError {
  constructor(
    _message: string,
    httpMeta: {
      response: Response;
      request: Request;
      body: string;
    },
  ) {
    super(en.apiError, httpMeta);
    this.name = "MelaraDefaultError";
  }
}
