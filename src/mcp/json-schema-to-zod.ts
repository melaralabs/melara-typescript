import * as z from "zod/v4";
import { en } from "../locales/en.js";

const MAX_SCHEMA_DEPTH = 16;
const MAX_SCHEMA_NODES = 1024;
const MAX_OBJECT_PROPERTIES = 256;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const UNRESOLVED_REF = Symbol("unresolved_ref");

type ConvertContext = {
  root: Record<string, unknown>;
  seen: WeakSet<object>;
  activeRefs: Set<string>;
  visited: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, idx) => deepEqual(item, b[idx]));
  }
  const aRec = a as Record<string, unknown>;
  const bRec = b as Record<string, unknown>;
  const aKeys = Object.keys(aRec);
  const bKeys = Object.keys(bRec);
  return (
    aKeys.length === bKeys.length &&
    aKeys.every((key) => Object.prototype.hasOwnProperty.call(bRec, key) && deepEqual(aRec[key], bRec[key]))
  );
}

function literalOrSchema(value: unknown): z.ZodType {
  if (
    value === null
    || typeof value === "string"
    || typeof value === "number"
    || typeof value === "boolean"
  ) {
    return z.literal(value);
  }
  if (Array.isArray(value)) {
    return z.array(z.unknown()).refine((candidate) => deepEqual(candidate, value));
  }
  if (isRecord(value)) {
    return z.record(z.string(), z.unknown()).refine((candidate) => deepEqual(candidate, value));
  }
  return z.unknown().refine((candidate) => deepEqual(candidate, value));
}

function resolveLocalRef(root: Record<string, unknown>, ref: string): unknown {
  if (!ref.startsWith("#/")) {
    return UNRESOLVED_REF;
  }
  const segments = ref.slice(2).split("/");
  if (segments.length === 0 || (segments[0] !== "$defs" && segments[0] !== "definitions")) {
    return UNRESOLVED_REF;
  }
  let current: unknown = root;
  for (const rawSeg of segments) {
    const seg = rawSeg.replace(/~1/g, "/").replace(/~0/g, "~");
    if (FORBIDDEN_KEYS.has(seg) || !isRecord(current) || !Object.prototype.hasOwnProperty.call(current, seg)) {
      return UNRESOLVED_REF;
    }
    current = current[seg];
  }
  return current;
}

function applyMeta(
  schema: z.ZodType,
  node: Record<string, unknown>,
  includeDefault: boolean,
): z.ZodType {
  let out = schema;
  if (includeDefault && "default" in node) {
    out = out.default(node["default"] as never);
  }
  if (typeof node["description"] === "string") {
    out = out.describe(node["description"]);
  }
  return out;
}

function defineShapeKey(
  shape: Record<string, z.ZodType>,
  key: string,
  schema: z.ZodType,
): void {
  Object.defineProperty(shape, key, {
    value: schema,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function convertPrimitiveType(type: unknown): z.ZodType | null {
  if (type === "string") return z.string();
  if (type === "integer") return z.number().int();
  if (type === "number") return z.number();
  if (type === "boolean") return z.boolean();
  if (type === "null") return z.null();
  return null;
}

function buildObjectSchema(
  node: Record<string, unknown>,
  depth: number,
  ctx: ConvertContext,
): z.ZodObject<Record<string, z.ZodType>> {
  const props = isRecord(node["properties"]) ? node["properties"] : {};
  const keys = Object.keys(props);
  if (keys.length > MAX_OBJECT_PROPERTIES) {
    throw new Error(en.inputValidationFailed);
  }
  const required = new Set(
    Array.isArray(node["required"])
      ? node["required"].filter((k): k is string => typeof k === "string")
      : [],
  );
  const shape: Record<string, z.ZodType> = Object.create(null);
  for (const key of keys) {
    const rawChild = props[key];
    const hasDefault = isRecord(rawChild) && "default" in rawChild;
    const child = convertNode(rawChild, depth + 1, ctx, false);
    const optionalOrReq = required.has(key) ? child : child.optional();
    defineShapeKey(
      shape,
      key,
      hasDefault ? optionalOrReq.default((rawChild as Record<string, unknown>)["default"] as never) : optionalOrReq,
    );
  }
  return node["additionalProperties"] === false
    ? z.object(shape).strict()
    : z.object(shape).passthrough();
}

function unwrapObjectSchema(schema: z.ZodType): z.ZodObject<Record<string, z.ZodType>> | null {
  let current: unknown = schema;
  for (let i = 0; i < 8; i++) {
    if (current instanceof z.ZodObject) {
      return current as z.ZodObject<Record<string, z.ZodType>>;
    }
    if (current instanceof z.ZodDefault || current instanceof z.ZodOptional) {
      current = current.unwrap();
      continue;
    }
    return null;
  }
  return null;
}

function stripOptional(schema: z.ZodType): { base: z.ZodType; optional: boolean } {
  if (schema instanceof z.ZodOptional) {
    return { base: schema.unwrap() as z.ZodType, optional: true };
  }
  return { base: schema, optional: false };
}

function attachObjectCombinator(
  baseObj: z.ZodObject<Record<string, z.ZodType>>,
  combinator: z.ZodType,
): z.ZodObject<Record<string, z.ZodType>> {
  return baseObj.superRefine((val, issueCtx) => {
    const res = combinator.safeParse(val);
    if (!res.success) {
      for (const issue of res.error.issues) {
        issueCtx.addIssue({
          code: "custom",
          message: issue.message,
          path: issue.path,
        });
      }
    }
  });
}

function convertNode(
  raw: unknown,
  depth: number,
  ctx: ConvertContext,
  includeDefault = true,
): z.ZodType {
  ctx.visited += 1;
  if (depth > MAX_SCHEMA_DEPTH || ctx.visited > MAX_SCHEMA_NODES) {
    throw new Error(en.inputValidationFailed);
  }
  if (!isRecord(raw)) {
    return z.unknown();
  }
  if (ctx.seen.has(raw)) {
    throw new Error(en.inputValidationFailed);
  }
  ctx.seen.add(raw);
  try {
    if (typeof raw["$ref"] === "string") {
      const ref = raw["$ref"];
      if (ctx.activeRefs.has(ref)) {
        return z.unknown();
      }
      const target = resolveLocalRef(ctx.root, ref);
      if (target === UNRESOLVED_REF) {
        return applyMeta(z.unknown(), raw, includeDefault);
      }
      ctx.activeRefs.add(ref);
      try {
        return applyMeta(convertNode(target, depth + 1, ctx, includeDefault), raw, false);
      } finally {
        ctx.activeRefs.delete(ref);
      }
    }
    if ("const" in raw) {
      return applyMeta(literalOrSchema(raw["const"]), raw, includeDefault);
    }
    if (Array.isArray(raw["enum"]) && raw["enum"].length > 0) {
      const values = raw["enum"] as Array<unknown>;
      if (values.every((v): v is string => typeof v === "string")) {
        return applyMeta(z.enum(values as [string, ...string[]]), raw, includeDefault);
      }
      const literals = values.map(literalOrSchema);
      return applyMeta(
        literals.length === 1
          ? literals[0]!
          : z.union(literals as unknown as [z.ZodType, z.ZodType, ...z.ZodType[]]),
        raw,
        includeDefault,
      );
    }
    const hasSiblingProps = isRecord(raw["properties"]);
    if (Array.isArray(raw["allOf"]) && raw["allOf"].length > 0) {
      const parts = raw["allOf"].map((item) => convertNode(item, depth + 1, ctx, true));
      const objParts = parts.map(unwrapObjectSchema);
      if (objParts.every((p): p is z.ZodObject<Record<string, z.ZodType>> => p !== null)) {
        const mergedBase: Record<string, z.ZodType> = Object.create(null);
        const requiredKeys = new Set<string>();
        let strict = raw["additionalProperties"] === false;
        const mergeObj = (part: z.ZodObject<Record<string, z.ZodType>>, rawPart: unknown) => {
          for (const [k, v] of Object.entries(part.shape)) {
            const { base, optional } = stripOptional(v);
            defineShapeKey(mergedBase, k, base);
            if (!optional) {
              requiredKeys.add(k);
            }
          }
          if (isRecord(rawPart)) {
            if (Array.isArray(rawPart["required"])) {
              for (const reqKey of rawPart["required"]) {
                if (typeof reqKey === "string") {
                  requiredKeys.add(reqKey);
                }
              }
            }
            if (rawPart["additionalProperties"] === false) {
              strict = true;
            }
          }
        };
        if (hasSiblingProps) {
          mergeObj(buildObjectSchema(raw, depth, ctx), raw);
        }
        for (let i = 0; i < objParts.length; i++) {
          mergeObj(objParts[i]!, raw["allOf"][i]);
        }
        const mergedShape: Record<string, z.ZodType> = Object.create(null);
        for (const [k, base] of Object.entries(mergedBase)) {
          defineShapeKey(mergedShape, k, requiredKeys.has(k) ? base : base.optional());
        }
        const merged = strict
          ? z.object(mergedShape).strict()
          : z.object(mergedShape).passthrough();
        return applyMeta(merged, raw, includeDefault);
      }
      let combined = hasSiblingProps ? buildObjectSchema(raw, depth, ctx) : parts[0]!;
      const startIdx = hasSiblingProps ? 0 : 1;
      for (let i = startIdx; i < parts.length; i++) {
        combined = z.intersection(combined, parts[i]!);
      }
      return applyMeta(combined, raw, includeDefault);
    }
    const combinatorKey = Array.isArray(raw["anyOf"]) && raw["anyOf"].length > 0
      ? "anyOf"
      : Array.isArray(raw["oneOf"]) && raw["oneOf"].length > 0
        ? "oneOf"
        : null;
    if (combinatorKey) {
      const variants = (raw[combinatorKey] as Array<unknown>).map((item) =>
        convertNode(item, depth + 1, ctx, true),
      );
      const union = variants.length === 1
        ? variants[0]!
        : z.union(variants as [z.ZodType, z.ZodType, ...z.ZodType[]]);
      if (hasSiblingProps) {
        return applyMeta(
          attachObjectCombinator(buildObjectSchema(raw, depth, ctx), union),
          raw,
          includeDefault,
        );
      }
      return applyMeta(union, raw, includeDefault);
    }

    const type = raw["type"];
    if (Array.isArray(type) && type.length > 0) {
      const variants = type.map((item) => {
        const primitive = convertPrimitiveType(item);
        if (primitive) return primitive;
        if (item === "array") {
          const itemSchema = raw["items"] !== undefined
            ? convertNode(raw["items"], depth + 1, ctx, true)
            : z.unknown();
          return z.array(itemSchema);
        }
        if (item === "object") {
          return buildObjectSchema(raw, depth, ctx);
        }
        return z.unknown();
      });
      return applyMeta(
        variants.length === 1 ? variants[0]! : z.union(variants as [z.ZodType, z.ZodType, ...z.ZodType[]]),
        raw,
        includeDefault,
      );
    }

    const primitive = convertPrimitiveType(type);
    if (primitive) {
      return applyMeta(primitive, raw, includeDefault);
    }
    if (type === "array") {
      const itemSchema = raw["items"] !== undefined
        ? convertNode(raw["items"], depth + 1, ctx, true)
        : z.unknown();
      return applyMeta(z.array(itemSchema), raw, includeDefault);
    }
    if (type === "object" || hasSiblingProps) {
      return applyMeta(buildObjectSchema(raw, depth, ctx), raw, includeDefault);
    }
    return applyMeta(z.unknown(), raw, includeDefault);
  } finally {
    ctx.seen.delete(raw);
  }
}

function collectFallbackProps(
  node: unknown,
  root: Record<string, unknown>,
  propLists: Map<string, z.ZodType[]>,
  ctx: ConvertContext,
  depth: number,
): void {
  if (depth > MAX_SCHEMA_DEPTH || ctx.visited > MAX_SCHEMA_NODES || !isRecord(node)) {
    return;
  }
  ctx.visited += 1;
  if (typeof node["$ref"] === "string") {
    const ref = node["$ref"];
    if (ctx.activeRefs.has(ref)) {
      return;
    }
    const target = resolveLocalRef(root, ref);
    if (target === UNRESOLVED_REF) {
      return;
    }
    ctx.activeRefs.add(ref);
    try {
      collectFallbackProps(target, root, propLists, ctx, depth + 1);
    } finally {
      ctx.activeRefs.delete(ref);
    }
    return;
  }
  if (isRecord(node["properties"])) {
    const branchObj = buildObjectSchema(node, depth + 1, ctx);
    for (const [key, propSchema] of Object.entries(branchObj.shape)) {
      const { base } = stripOptional(propSchema);
      const list = propLists.get(key) ?? [];
      list.push(base);
      propLists.set(key, list);
    }
  }
  for (const key of ["anyOf", "oneOf", "allOf"] as const) {
    if (Array.isArray(node[key])) {
      for (const child of node[key]) {
        collectFallbackProps(child, root, propLists, ctx, depth + 1);
      }
    }
  }
}

export function jsonSchemaToZodObject(
  inputSchema?: Record<string, unknown>,
): z.ZodObject<Record<string, z.ZodType>> {
  if (!inputSchema) {
    return z.object({}).passthrough();
  }
  const ctx: ConvertContext = {
    root: inputSchema,
    seen: new WeakSet<object>(),
    activeRefs: new Set<string>(),
    visited: 0,
  };
  const converted = convertNode(inputSchema, 0, ctx, true);
  const unwrapped = unwrapObjectSchema(converted);
  if (unwrapped) {
    return unwrapped;
  }
  const propLists = new Map<string, z.ZodType[]>();
  const fallbackCtx: ConvertContext = {
    root: inputSchema,
    seen: new WeakSet<object>(),
    activeRefs: new Set<string>(),
    visited: ctx.visited,
  };
  collectFallbackProps(inputSchema, inputSchema, propLists, fallbackCtx, 0);
  const shape: Record<string, z.ZodType> = Object.create(null);
  for (const [key, variants] of propLists.entries()) {
    const merged = variants.length === 1
      ? variants[0]!
      : z.union(variants as [z.ZodType, z.ZodType, ...z.ZodType[]]);
    defineShapeKey(shape, key, merged.optional());
  }
  return attachObjectCombinator(z.object(shape).passthrough(), converted);
}
