import { DEFAULT_BASE_URL } from "./endpoints.js";
import { env } from "./env.js";
import { HTTPClient } from "./http.js";
import { Logger } from "./logger.js";
import { RetryConfig } from "./retries.js";
import { Params, pathToFunc } from "./url.js";

/**
 * Production server
 */
export const ServerProduction = "production";
/**
 * Contains the list of servers available to the SDK
 */
export const ServerList = {
  [ServerProduction]: DEFAULT_BASE_URL,
} as const;

export type SDKOptions = {
  appName?: string | undefined;
  appUrl?: string | undefined;
  apiKey?: string | (() => Promise<string>) | undefined;

  /**
   * Allows setting the httpReferer parameter for all supported operations
   */
  httpReferer?: string | undefined;

  /**
   * Allows setting the appTitle parameter for all supported operations
   */
  appTitle?: string | undefined;

  /**
   * Allows setting the appCategories parameter for all supported operations
   */
  appCategories?: string | undefined;

  httpClient?: HTTPClient;
  /**
   * Allows overriding the default server used by the SDK
   */
  server?: keyof typeof ServerList | undefined;
  /**
   * Allows overriding the default server URL used by the SDK. When omitted, the
   * `MELARA_BASE_URL` environment variable is used, if set.
   */
  serverURL?: string | undefined;
  /**
   * Allows overriding the default user agent used by the SDK
   */
  userAgent?: string | undefined;
  /**
   * Allows overriding the default retry config used by the SDK
   */
  retryConfig?: RetryConfig;
  timeoutMs?: number;
  debugLogger?: Logger;
};

export function serverURLFromOptions(options: SDKOptions): URL | null {
  let serverURL = options.serverURL;

  const params: Params = {};

  if (!serverURL) {
    const server = options.server;
    serverURL =
      (server ? ServerList[server] : env().MELARA_BASE_URL) ||
      ServerList[ServerProduction];
  }

  const u = pathToFunc(serverURL)(params);
  return new URL(u);
}

export const SDK_METADATA = {
  language: "typescript",
  openapiDocVersion: "1.0.0",
  sdkVersion: "0.1.7",
  genVersion: "2.914.0",
  userAgent: "@melara/sdk/0.1.7",
} as const;
