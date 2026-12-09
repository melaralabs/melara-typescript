import { en } from "../locales/en.js";
import * as z from "zod/v4";

export const blobLikeSchema: z.ZodType<Blob, Blob> = z.custom<Blob>(
  isBlobLike,
  {
    message: en.expectedABlobFileOrBlobLikeObject,
    abort: true,
  },
);

export function isBlobLike(val: unknown): val is Blob {
  if (val instanceof Blob) {
    return true;
  }

  if (typeof val !== "object" || val == null || !(Symbol.toStringTag in val)) {
    return false;
  }

  const name = val[Symbol.toStringTag];
  if (typeof name !== "string") {
    return false;
  }
  if (name !== "Blob" && name !== "File") {
    return false;
  }

  return "stream" in val && typeof val.stream === "function";
}
