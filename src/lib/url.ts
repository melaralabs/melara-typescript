import { en } from "../locales/en.js";

const hasOwn = Object.prototype.hasOwnProperty;

export type Params = Partial<Record<string, string | number>>;

export function pathToFunc(
  pathPattern: string,
  options?: { charEncoding?: "percent" | "none" },
): (params?: Params) => string {
  const paramRE = /\{([a-zA-Z0-9_][a-zA-Z0-9_-]*?)\}/g;

  return function buildURLPath(params: Record<string, unknown> = {}): string {
    return pathPattern
      .replace(paramRE, function (_, placeholder) {
        if (!hasOwn.call(params, placeholder)) {
          throw new Error(en.parameterIsRequired(placeholder));
        }

        const value = params[placeholder];
        if (typeof value !== "string" && typeof value !== "number") {
          throw new Error(
            en.parameterMustBeAStringOrNumber(placeholder),
          );
        }

        const stringValue = `${value}`;
        if (stringValue === "." || stringValue === "..") {
          throw new Error(en.parameterCannotBeDotSegment(placeholder));
        }

        return options?.charEncoding === "none"
          ? stringValue
          : encodeURIComponent(stringValue);
      })
      .replace(/^\/+/, "");
  };
}
