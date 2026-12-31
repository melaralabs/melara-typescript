import type { StopCondition, StepResult, Tool } from "./tool-types.js";

const DEFAULT_THRESHOLD = 3;
const utf8Encoder = new TextEncoder();

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function sha256Hex(input: string): string {
  const bytes = utf8Encoder.encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  const highBits = Math.floor(bitLen / 0x1_0000_0000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

function stableStringify(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): string {
  if (depth > 16) {
    return '"[max-depth]"';
  }
  if (typeof value === "bigint") {
    return JSON.stringify(value.toString());
  }
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "undefined";
  }
  if (seen.has(value)) {
    return '"[circular]"';
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((item) => stableStringify(item, depth + 1, seen)).join(",")}]`;
    }
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k], depth + 1, seen)}`).join(",")}}`;
  } finally {
    seen.delete(value);
  }
}

export function canonicalizeToolCall(
  toolName: string,
  args: unknown,
  isError?: boolean,
): string {
  const prefix = isError === undefined ? `${toolName}:` : `${toolName}:${isError ? 1 : 0}:`;
  return sha256Hex(`${prefix}${stableStringify(args)}`);
}

export type DoomLoopConfig = {
  maxIdenticalCalls?: number | undefined;
  windowSize?: number | undefined;
  mode?: "warn" | "break" | undefined;
  onWarn?: ((fingerprint: string, count: number) => void) | undefined;
};

export class DoomLoopDetector {
  private readonly threshold: number;
  private readonly windowSize: number;
  private readonly mode: "warn" | "break";
  private readonly onWarn?: ((fingerprint: string, count: number) => void) | undefined;
  private readonly window: string[] = [];

  constructor(config?: DoomLoopConfig) {
    const rawThreshold = config?.maxIdenticalCalls;
    this.threshold =
      typeof rawThreshold === "number" && Number.isFinite(rawThreshold)
        ? Math.max(2, Math.floor(rawThreshold))
        : DEFAULT_THRESHOLD;
    const defaultWindow = Math.max(this.threshold * 2, 12);
    const rawWindow = config?.windowSize;
    this.windowSize =
      typeof rawWindow === "number" && Number.isFinite(rawWindow)
        ? Math.max(this.threshold, Math.floor(rawWindow))
        : defaultWindow;
    this.mode = config?.mode ?? "break";
    this.onWarn = config?.onWarn;
  }

  record(
    toolName: string,
    args: unknown,
    isError = false,
  ): { triggered: boolean; shouldBreak: boolean; count: number; fingerprint: string } {
    const fingerprint = canonicalizeToolCall(toolName, args, isError);
    this.window.push(fingerprint);
    if (this.window.length > this.windowSize) {
      this.window.shift();
    }
    let count = 0;
    for (const item of this.window) {
      if (item === fingerprint) {
        count += 1;
      }
    }
    const triggered = count >= this.threshold;
    if (triggered && this.onWarn) {
      this.onWarn(fingerprint, count);
    }
    return {
      triggered,
      shouldBreak: triggered && this.mode === "break",
      count,
      fingerprint,
    };
  }
}

export function doomLoopIs<TTools extends readonly Tool[]>(
  maxIdenticalCalls = DEFAULT_THRESHOLD,
  windowSize?: number,
): StopCondition<TTools> {
  return ({ steps }: { readonly steps: readonly StepResult<TTools>[] }) => {
    const detector = new DoomLoopDetector({
      maxIdenticalCalls,
      ...(windowSize !== undefined && { windowSize }),
      mode: "break",
    });
    for (const step of steps) {
      for (const tc of step.toolCalls) {
        if (detector.record(String(tc.name), tc.arguments).shouldBreak) {
          return true;
        }
      }
    }
    return false;
  };
}
