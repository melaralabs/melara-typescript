import { en } from "../locales/en.js";

export type HookEvent =
  | "UserPromptSubmit"
  | "PreToolUse"
  | "PostToolUse"
  | "PostModelCall";

export type HookMatcher = string | RegExp;

export type PreToolUseResult =
  | { action: "allow" }
  | { action: "modify"; args: unknown }
  | { action: "deny"; reason?: string | undefined };

export type UserPromptSubmitResult =
  | { action: "allow" }
  | { action: "modify"; input: unknown }
  | { action: "deny"; reason?: string | undefined };

export type HookContext = {
  event: HookEvent;
  toolName?: string | undefined;
  signal?: AbortSignal | undefined;
};

export type UserPromptSubmitHook = (
  payload: { input: unknown },
  context: HookContext,
) => Promise<UserPromptSubmitResult | void> | UserPromptSubmitResult | void;

export type PreToolUseHook = (
  payload: { toolName: string; args: unknown },
  context: HookContext,
) => Promise<PreToolUseResult | void> | PreToolUseResult | void;

export type PostToolUseHook = (
  payload: { toolName: string; args: unknown; ok: boolean; result?: unknown; error?: Error | undefined },
  context: HookContext,
) => Promise<void> | void;

export type PostModelCallHook = (
  payload: { turnNumber: number; response: unknown },
  context: HookContext,
) => Promise<void> | void;

type HookEntry = {
  event: HookEvent;
  matcher?: HookMatcher | undefined;
  fn: (...args: any[]) => unknown;
};

const MAX_MATCHER_CHARS = 256;

function matchesTool(matcher: HookMatcher | undefined, toolName?: string): boolean {
  if (matcher === undefined || matcher === "*") {
    return true;
  }
  if (!toolName) {
    return false;
  }
  if (typeof matcher === "string") {
    return matcher === toolName;
  }
  matcher.lastIndex = 0;
  return matcher.test(toolName);
}

function assertSafeMatcher(matcher: HookMatcher | undefined): void {
  if (matcher === undefined) {
    return;
  }
  const len = typeof matcher === "string" ? matcher.length : matcher.source.length;
  if (len > MAX_MATCHER_CHARS) {
    throw new Error(en.inputValidationFailed);
  }
}

const ignoreRejection = (err: unknown): void => {
  void err;
};

async function runWithAbort<T>(
  work: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) {
    return work;
  }
  if (signal.aborted) {
    work.catch(ignoreRejection);
    throw signal.reason ?? new Error(en.operationAborted);
  }
  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason ?? new Error(en.operationAborted));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    work.catch(ignoreRejection);
    return await Promise.race([work, abortPromise]);
  } finally {
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

export class HooksManager {
  private readonly entries: HookEntry[] = [];

  on(event: "UserPromptSubmit", fn: UserPromptSubmitHook): this;
  on(event: "PreToolUse", matcher: HookMatcher | undefined, fn: PreToolUseHook): this;
  on(event: "PostToolUse", matcher: HookMatcher | undefined, fn: PostToolUseHook): this;
  on(event: "PostModelCall", fn: PostModelCallHook): this;
  on(
    event: HookEvent,
    matcherOrFn: HookMatcher | undefined | ((...args: any[]) => unknown),
    maybeFn?: (...args: any[]) => unknown,
  ): this {
    const matcher = typeof matcherOrFn === "function" ? undefined : matcherOrFn;
    const fn = typeof matcherOrFn === "function" ? matcherOrFn : maybeFn;
    if (typeof fn !== "function") {
      throw new Error(en.inputValidationFailed);
    }
    assertSafeMatcher(matcher);
    this.entries.push({ event, matcher, fn });
    return this;
  }

  async emitUserPromptSubmit(
    input: unknown,
    signal?: AbortSignal,
  ): Promise<UserPromptSubmitResult> {
    let currentInput = input;
    let modified = false;
    for (const entry of this.entries) {
      if (entry.event !== "UserPromptSubmit") {
        continue;
      }
      if (signal?.aborted) {
        return { action: "deny", reason: en.operationAborted };
      }
      try {
        const res = await runWithAbort(
          Promise.resolve(
            entry.fn({ input: currentInput }, { event: "UserPromptSubmit", signal }),
          ),
          signal,
        ) as UserPromptSubmitResult | void;
        if (res?.action === "deny") {
          return { action: "deny", reason: res.reason ?? en.rejectedByUser };
        }
        if (res?.action === "modify") {
          currentInput = res.input;
          modified = true;
        }
      } catch (err) {
        const reason = signal?.aborted
          ? en.operationAborted
          : (err instanceof Error ? err.message : en.rejectedByUser);
        return { action: "deny", reason };
      }
    }
    return modified ? { action: "modify", input: currentInput } : { action: "allow" };
  }

  async emitPreToolUse(
    toolName: string,
    args: unknown,
    signal?: AbortSignal,
  ): Promise<PreToolUseResult> {
    let currentArgs = args;
    let modified = false;
    for (const entry of this.entries) {
      if (entry.event !== "PreToolUse" || !matchesTool(entry.matcher, toolName)) {
        continue;
      }
      if (signal?.aborted) {
        return { action: "deny", reason: en.operationAborted };
      }
      try {
        const res = await runWithAbort(
          Promise.resolve(
            entry.fn({ toolName, args: currentArgs }, { event: "PreToolUse", toolName, signal }),
          ),
          signal,
        ) as PreToolUseResult | void;
        if (res?.action === "deny") {
          return { action: "deny", reason: res.reason ?? en.rejectedByUser };
        }
        if (res?.action === "modify") {
          currentArgs = res.args;
          modified = true;
        }
      } catch (err) {
        const reason = signal?.aborted
          ? en.operationAborted
          : (err instanceof Error ? err.message : en.rejectedByUser);
        return { action: "deny", reason };
      }
    }
    return modified ? { action: "modify", args: currentArgs } : { action: "allow" };
  }

  async emitPostToolUse(
    payload: { toolName: string; args: unknown; ok: boolean; result?: unknown; error?: Error | undefined },
    signal?: AbortSignal,
  ): Promise<void> {
    for (const entry of this.entries) {
      if (entry.event !== "PostToolUse" || !matchesTool(entry.matcher, payload.toolName)) {
        continue;
      }
      if (signal?.aborted) {
        return;
      }
      try {
        await runWithAbort(
          Promise.resolve(entry.fn(payload, { event: "PostToolUse", toolName: payload.toolName, signal })),
          signal,
        );
      } catch (postErr) {
        void postErr;
      }
    }
  }

  async emitPostModelCall(
    turnNumber: number,
    response: unknown,
    signal?: AbortSignal,
  ): Promise<void> {
    for (const entry of this.entries) {
      if (entry.event !== "PostModelCall") {
        continue;
      }
      if (signal?.aborted) {
        return;
      }
      try {
        await runWithAbort(
          Promise.resolve(entry.fn({ turnNumber, response }, { event: "PostModelCall", signal })),
          signal,
        );
      } catch (postErr) {
        void postErr;
      }
    }
  }
}
