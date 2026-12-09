import * as z from "zod/v4";
import { SDKOptions } from "./config.js";

export interface Env {
  MELARA_API_KEY?: string | undefined;

  /**
   * Sets the httpReferer parameter for all supported operations
   */
  MELARA_HTTP_REFERER?: string | undefined;

  /**
   * Sets the appTitle parameter for all supported operations
   */
  MELARA_APP_TITLE?: string | undefined;

  /**
   * Sets the appCategories parameter for all supported operations
   */
  MELARA_APP_CATEGORIES?: string | undefined;

  MELARA_DEBUG?: boolean | undefined;

  /**
   * Sets the default server URL used by the SDK. Must include the API version
   * path, for example `MELARA_BASE_URL`.
   */
  MELARA_BASE_URL?: string | undefined;
}

const envBooleanSchema = z.preprocess((value) => {
  if (typeof value === "boolean" || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "" || normalized === "0" || normalized === "false" || normalized === "no" || normalized === "off") {
      return false;
    }
    if (normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on") {
      return true;
    }
  }
  return value;
}, z.boolean().optional());

const envHttpUrlSchema = z.string().url().refine((raw) => {
  try {
    const protocol = new URL(raw).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
});

export const envSchema: z.ZodType<Env, unknown> = z.object({
  MELARA_API_KEY: z.string().optional(),

  MELARA_HTTP_REFERER: z.string().optional(),
  MELARA_APP_TITLE: z.string().optional(),
  MELARA_APP_CATEGORIES: z.string().optional(),

  MELARA_DEBUG: envBooleanSchema,

  MELARA_BASE_URL: envHttpUrlSchema.optional(),
});

/**
 * Checks for the existence of the Deno global object to determine the environment.
 * @returns {boolean} True if the runtime is Deno, false otherwise.
 */
function isDeno() {
  if ("Deno" in globalThis) {
    return true;
  }

  return false;
}

let envMemo: Env | undefined = undefined;
/**
 * Reads and validates environment variables.
 */
export function env(): Env {
  if (envMemo) {
    return envMemo;
  }

  const globals = globalThis as {
    Deno?: { env?: { toObject?: () => Record<string, string | undefined> } };
    process?: { env?: Record<string, string | undefined> };
  };

  let envObject: Record<string, unknown> = {};
  if (isDeno()) {
    envObject = globals.Deno?.env?.toObject?.() ?? {};
  } else {
    envObject = globals.process?.env ?? {};
  }

  envMemo = envSchema.parse(envObject);
  return envMemo;
}

/**
 * Clears the cached env object. Useful for testing with a fresh environment.
 */
export function resetEnv() {
  envMemo = undefined;
}

/**
 * Populates global parameters with environment variables.
 */
export function fillGlobals(options: SDKOptions): SDKOptions {
  const clone = { ...options, appTitle: options.appName ?? options.appTitle, httpReferer: options.appUrl ?? options.httpReferer };

  const envVars = env();

  if (typeof envVars.MELARA_HTTP_REFERER !== "undefined") {
    clone.httpReferer ??= envVars.MELARA_HTTP_REFERER;
  }
  if (typeof envVars.MELARA_APP_TITLE !== "undefined") {
    clone.appTitle ??= envVars.MELARA_APP_TITLE;
  }
  if (typeof envVars.MELARA_APP_CATEGORIES !== "undefined") {
    clone.appCategories ??= envVars.MELARA_APP_CATEGORIES;
  }

  return clone;
}
