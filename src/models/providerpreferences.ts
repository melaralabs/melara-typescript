import * as z from "zod/v4";
import { en } from "../locales/en.js";
import { remap as remap$ } from "../lib/primitives.js";
import * as openEnums from "../types/enums.js";
import { OpenEnum } from "../types/enums.js";
import {
  PreferredMaxLatency,
  PreferredMaxLatency$Outbound,
  PreferredMaxLatency$outboundSchema,
} from "./preferredmaxlatency.js";
import {
  PreferredMinThroughput,
  PreferredMinThroughput$Outbound,
  PreferredMinThroughput$outboundSchema,
} from "./preferredminthroughput.js";
import {
  ProviderOptions,
  ProviderOptions$Outbound,
  ProviderOptions$outboundSchema,
} from "./provideroptions.js";
import { Quantization, Quantization$outboundSchema } from "./quantization.js";

/**
 * Data collection setting. If no available model provider meets the requirement, your request will return an error.
 *
 * @remarks
 * - allow: (default) allow providers which store user data non-transiently and may train on it
 *
 * - deny: use only providers which do not collect user data.
 */
export const DataCollection = {
  Deny: "deny",
  Allow: "allow",
} as const;
/**
 * Data collection setting. If no available model provider meets the requirement, your request will return an error.
 *
 * @remarks
 * - allow: (default) allow providers which store user data non-transiently and may train on it
 *
 * - deny: use only providers which do not collect user data.
 */
export type DataCollection = OpenEnum<typeof DataCollection>;

/**
 * The object specifying the maximum price you want to pay for this request. USD price per million tokens, for prompt and completion.
 */
export type MaxPrice = {
  /**
   * Maximum price in USD per audio unit
   */
  audio?: string | undefined;
  /**
   * Maximum price in USD per million completion tokens
   */
  completion?: string | undefined;
  /**
   * Maximum price in USD per image
   */
  image?: string | undefined;
  /**
   * Maximum price in USD per million prompt tokens
   */
  prompt?: string | undefined;
  /**
   * Maximum price in USD per request
   */
  request?: string | undefined;
};

/**
 * Request constraints and data policy.
 */
export type ProviderPreferences = {
  /**
   * Data collection setting. If no available model provider meets the requirement, your request will return an error.
   *
   * @remarks
   * - allow: (default) allow providers which store user data non-transiently and may train on it
   *
   * - deny: use only providers which do not collect user data.
   */
  dataCollection?: DataCollection | null | undefined;
  /**
   * Whether to restrict routing to only models that allow text distillation. When true, only models where the author has allowed distillation will be used.
   */
  enforceDistillableText?: boolean | null | undefined;
  /**
   * The object specifying the maximum price you want to pay for this request. USD price per million tokens, for prompt and completion.
   */
  maxPrice?: MaxPrice | undefined;
  /**
   * Provider-specific options keyed by provider slug. Only options for the matched provider are forwarded; the rest are ignored. Unrecognized keys are silently dropped.
   */
  options?: ProviderOptions | undefined;
  /**
   * Preferred maximum latency (in seconds). Can be a number (applies to p50) or an object with percentile-specific cutoffs. Endpoints above the threshold(s) may still be used, but are deprioritized in routing. When using fallback models, this may cause a fallback model to be used instead of the primary model if it meets the threshold.
   */
  preferredMaxLatency?: PreferredMaxLatency | null | undefined;
  /**
   * Preferred minimum throughput (in tokens per second). Can be a number (applies to p50) or an object with percentile-specific cutoffs. Endpoints below the threshold(s) may still be used, but are deprioritized in routing. When using fallback models, this may cause a fallback model to be used instead of the primary model if it meets the threshold.
   */
  preferredMinThroughput?: PreferredMinThroughput | null | undefined;
  /**
   * A list of quantization levels to filter the provider by.
   */
  quantizations?: Array<Quantization> | null | undefined;
  /**
   * Whether to filter providers to only those that support the parameters you've provided. If this setting is omitted or set to false, then providers will receive only the parameters they support, and ignore the rest.
   */
  requireParameters?: boolean | null | undefined;
  /** Restrict routing to verified ZDR endpoints. */
  verifiedZdr?: boolean | undefined;
  /** Snake_case alias for `verifiedZdr`. */
  verified_zdr?: boolean | undefined;
  /** Restrict routing to ZDR endpoints, or `"verified"` for verified ZDR endpoints only. */
  zdr?: boolean | "verified" | null | undefined;
};

/** @internal */
export const DataCollection$outboundSchema: z.ZodType<string, DataCollection> =
  openEnums.outboundSchema(DataCollection);

/** @internal */
export type MaxPrice$Outbound = {
  audio?: string | undefined;
  completion?: string | undefined;
  image?: string | undefined;
  prompt?: string | undefined;
  request?: string | undefined;
};

/** @internal */
export const MaxPrice$outboundSchema: z.ZodType<MaxPrice$Outbound, MaxPrice> = z
  .object({
    audio: z.string().optional(),
    completion: z.string().optional(),
    image: z.string().optional(),
    prompt: z.string().optional(),
    request: z.string().optional(),
  });

export function maxPriceToJSON(maxPrice: MaxPrice): string {
  return JSON.stringify(MaxPrice$outboundSchema.parse(maxPrice));
}

/** @internal */
export type ProviderPreferences$Outbound = {
  data_collection?: string | null | undefined;
  enforce_distillable_text?: boolean | null | undefined;
  max_price?: MaxPrice$Outbound | undefined;
  options?: ProviderOptions$Outbound | undefined;
  preferred_max_latency?: PreferredMaxLatency$Outbound | null | undefined;
  preferred_min_throughput?: PreferredMinThroughput$Outbound | null | undefined;
  quantizations?: Array<string> | null | undefined;
  require_parameters?: boolean | null | undefined;
  verified_zdr?: boolean | undefined;
  zdr?: boolean | "verified" | undefined;
};

/** @internal */
export const ProviderPreferences$outboundSchema: z.ZodType<
  ProviderPreferences$Outbound,
  ProviderPreferences
> = z.object({
  dataCollection: z.nullable(DataCollection$outboundSchema).optional(),
  enforceDistillableText: z.nullable(z.boolean()).optional(),
  maxPrice: z.lazy(() => MaxPrice$outboundSchema).optional(),
  options: ProviderOptions$outboundSchema.optional(),
  preferredMaxLatency: z.nullable(PreferredMaxLatency$outboundSchema)
    .optional(),
  preferredMinThroughput: z.nullable(PreferredMinThroughput$outboundSchema)
    .optional(),
  quantizations: z.nullable(z.array(Quantization$outboundSchema)).optional(),
  requireParameters: z.nullable(z.boolean()).optional(),
  verifiedZdr: z.boolean().optional(),
  verified_zdr: z.boolean().optional(),
  zdr: z.nullable(z.union([z.boolean(), z.literal("verified")])).optional(),
}).superRefine((v, ctx) => {
  if (
    v.verifiedZdr !== undefined
    && v.verified_zdr !== undefined
    && v.verifiedZdr !== v.verified_zdr
  ) {
    ctx.addIssue({
      code: "custom",
      message: en.inputValidationFailed,
      path: ["verified_zdr"],
    });
  }
}).transform((v) => {
  const { verifiedZdr, verified_zdr: verifiedZdrSnake, zdr, ...rest } = v;
  const mapped = remap$(rest, {
    dataCollection: "data_collection",
    enforceDistillableText: "enforce_distillable_text",
    maxPrice: "max_price",
    preferredMaxLatency: "preferred_max_latency",
    preferredMinThroughput: "preferred_min_throughput",
    requireParameters: "require_parameters",
  });
  const resolvedVerifiedZdr = verifiedZdrSnake !== undefined
    ? verifiedZdrSnake
    : verifiedZdr;
  return {
    ...mapped,
    ...(resolvedVerifiedZdr !== undefined
      ? { verified_zdr: resolvedVerifiedZdr }
      : {}),
    ...(zdr !== undefined && zdr !== null ? { zdr } : {}),
  };
});

export function providerPreferencesToJSON(
  providerPreferences: ProviderPreferences,
): string {
  return JSON.stringify(
    ProviderPreferences$outboundSchema.parse(providerPreferences),
  );
}
