import { en } from "../locales/en.js";
import * as z from "zod/v4";

export function constDateTime(
  val: string,
): z.ZodType<string, unknown> {
  return z.custom<string>((v) => {
    return (
      typeof v === "string" && new Date(v).getTime() === new Date(val).getTime()
    );
  }, en.valueMustBeEquivalentTo(val));
}
