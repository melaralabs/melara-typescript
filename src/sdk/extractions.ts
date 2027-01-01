import { en } from "../locales/en.js";
import { BaseResource, isPlainObject, normalizeProviderInBody } from "../lib/sdk-request.js";
import type { RequestOptions } from "../lib/sdks.js";
import { InvalidRequestError } from "../models/errors/httpclienterrors.js";
import type { ProviderPreferences } from "../models/providerpreferences.js";

export type ExtractionAsset = {
  format: "png" | "jpg" | "jpeg" | "webp" | "pdf";
  data_base64: string;
  type?: "image" | "document" | undefined;
};

export type ExtractionsRequest = {
  model: string;
  fields: Record<string, Record<string, unknown>>;
  state?: string | undefined;
  assets?: Record<string, ExtractionAsset> | undefined;
  reference_date?: string | undefined;
  provider?: ProviderPreferences | Record<string, unknown> | null | undefined;
  user?: string | undefined;
  session_id?: string | undefined;
  trace?: Record<string, unknown> | undefined;
};

export type ExtractionsResponse = {
  id?: string | null | undefined;
  model: string;
  answers: Record<string, Record<string, unknown>>;
  truncated?: boolean | null | undefined;
  state_text?: string | null | undefined;
  usage?: Record<string, unknown> | null | undefined;
};

const MAX_FIELDS = 128;
const MAX_STATE_CHARS = 512_000;
const MAX_ASSETS = 8;
const MAX_ASSET_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_ASSET_BYTES = 8 * 1024 * 1024;
const ALLOWED_FORMATS = new Set(["png", "jpg", "jpeg", "webp", "pdf"]);
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const ALLOWED_KEYS = new Set([
  "model",
  "fields",
  "state",
  "assets",
  "reference_date",
  "provider",
  "user",
  "session_id",
  "trace",
]);

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isValidIsoDate(value: string): boolean {
  const match = DATE_RE.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year
    && dt.getUTCMonth() === month - 1
    && dt.getUTCDate() === day
  );
}

function decodeStrictBase64Bytes(raw: string): number {
  if (
    !raw
    || raw.toLowerCase().startsWith("data:")
    || /\s/.test(raw)
    || raw.length % 4 !== 0
    || !BASE64_RE.test(raw)
  ) {
    throw new InvalidRequestError(en.inputValidationFailed);
  }
  const binary = atob(raw);
  if (binary.length === 0 || btoa(binary) !== raw) {
    throw new InvalidRequestError(en.inputValidationFailed);
  }
  return binary.length;
}

export class Extractions extends BaseResource {
  async create(
    request: ExtractionsRequest,
    options?: RequestOptions,
  ): Promise<ExtractionsResponse> {
    if (!isPlainObject(request)) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    for (const key of Object.keys(request)) {
      if (!ALLOWED_KEYS.has(key)) {
        throw new InvalidRequestError(en.inputValidationFailed);
      }
    }
    if (
      typeof request.model !== "string"
      || !request.model.trim()
      || request.model.length > 256
      || hasControlChar(request.model)
      || !isPlainObject(request.fields)
    ) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    const fieldCount = Object.keys(request.fields).length;
    if (fieldCount === 0 || fieldCount > MAX_FIELDS) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    if (request.state !== undefined) {
      if (typeof request.state !== "string" || request.state.length > MAX_STATE_CHARS) {
        throw new InvalidRequestError(en.inputValidationFailed);
      }
    }
    if (request.reference_date !== undefined && !isValidIsoDate(request.reference_date)) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    const hasAssets = isPlainObject(request.assets) && Object.keys(request.assets).length > 0;
    const hasState = typeof request.state === "string" && request.state.trim().length > 0;
    if (!hasState && !hasAssets) {
      throw new InvalidRequestError(en.inputValidationFailed);
    }
    if (request.assets !== undefined) {
      if (!isPlainObject(request.assets)) {
        throw new InvalidRequestError(en.inputValidationFailed);
      }
      const entries = Object.entries(request.assets);
      if (entries.length > MAX_ASSETS) {
        throw new InvalidRequestError(en.inputValidationFailed);
      }
      let totalBytes = 0;
      for (const [, asset] of entries) {
        if (
          !isPlainObject(asset)
          || "data" in asset
          || typeof asset.format !== "string"
          || !ALLOWED_FORMATS.has(asset.format)
          || typeof asset.data_base64 !== "string"
        ) {
          throw new InvalidRequestError(en.inputValidationFailed);
        }
        const bytes = decodeStrictBase64Bytes(asset.data_base64);
        totalBytes += bytes;
        if (bytes > MAX_ASSET_BYTES || totalBytes > MAX_TOTAL_ASSET_BYTES) {
          throw new InvalidRequestError(en.inputValidationFailed);
        }
      }
    }

    const payload = normalizeProviderInBody(
      request as unknown as Record<string, unknown>,
    );

    return this.sendJson<ExtractionsResponse>(
      {
        operationID: "createExtraction",
        method: "POST",
        path: "extractions",
        contentType: "application/json",
        body: JSON.stringify(payload),
      },
      options,
    );
  }
}
