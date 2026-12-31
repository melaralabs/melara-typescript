import { en } from "../locales/en.js";
import type { $ZodType } from 'zod/v4/core';
import type { $ZodObject, $ZodShape } from 'zod/v4/core';
import type {
  APITool,
  ParsedToolCall,
  Tool,
  ToolExecutionResult,
  TurnContext,
  ToolExecuteContext,
} from './tool-types.js';

import * as z4 from 'zod/v4';
import type { HooksManager } from './hooks-manager.js';
import { combineSignals } from './primitives.js';
import { hasExecuteFunction, isGeneratorTool, isRegularExecuteTool } from './tool-types.js';
import { type ToolContextStore, buildToolExecuteContext } from './tool-context.js';

// Re-export ZodError for convenience
export const ZodError = z4.ZodError;

/**
 * Typeguard to check if a value is a non-null object (not an array).
 */
function isNonNullObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Recursively remove keys prefixed with ~ from an object.
 * These are metadata properties (like ~standard from Standard Schema)
 * that should not be sent to downstream providers.
 * @see https://github.com/Melara/typescript-sdk/issues/131
 *
 * When given a Record<string, unknown>, returns Record<string, unknown>.
 * When given unknown, returns unknown (preserves primitives, null, etc).
 */
export function sanitizeJsonSchema(obj: Record<string, unknown>): Record<string, unknown>;
export function sanitizeJsonSchema(obj: unknown): unknown;
export function sanitizeJsonSchema(obj: unknown): unknown {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }

  if (Array.isArray(obj)) {
    return obj.map(sanitizeJsonSchema);
  }

  // At this point, obj is a non-null, non-array object
  // Use typeguard to narrow the type for type-safe property access
  if (!isNonNullObject(obj)) {
    return obj;
  }

  const result: Record<string, unknown> = {};
  for (const key of Object.keys(obj)) {
    if (!key.startsWith('~')) {
      result[key] = sanitizeJsonSchema(obj[key]);
    }
  }
  return result;
}

/**
 * Typeguard to check if a value is a valid Zod schema compatible with zod/v4.
 * Zod schemas have a _zod property that contains schema metadata.
 */
function isZodSchema(value: unknown): value is z4.ZodType {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (!('_zod' in value)) {
    return false;
  }
  // After the 'in' check, TypeScript knows value has _zod property
  return typeof value._zod === 'object';
}

/**
 * Convert a Zod schema to JSON Schema using Zod v4's toJSONSchema function.
 * Accepts ZodType from the main zod package for user compatibility.
 * The resulting schema is sanitized to remove metadata properties (like ~standard)
 * that would cause 400 errors with downstream providers.
 */
export function convertZodToJsonSchema(zodSchema: $ZodType): Record<string, unknown> {
  if (!isZodSchema(zodSchema)) {
    throw new Error(en.invalidZodSchemaProvided);
  }
  // Use draft-7 as it's closest to OpenAPI 3.0's JSON Schema variant
  const jsonSchema = z4.toJSONSchema(zodSchema, {
    target: 'draft-7',
  });
  // jsonSchema is always a Record<string, unknown> from toJSONSchema
  // The overloaded sanitizeJsonSchema preserves this type
  return sanitizeJsonSchema(jsonSchema);
}

/**
 * Convert tools to Melara API format
 * Accepts readonly arrays for better type compatibility
 */
export function convertToolsToAPIFormat(tools: readonly Tool[]): APITool[] {
  return tools.map((tool) => ({
    type: 'function' as const,
    name: tool.function.name,
    description: tool.function.description || null,
    strict: tool.function.strict ?? null,
    parameters: convertZodToJsonSchema(tool.function.inputSchema),
  }));
}

/**
 * Validate tool input against Zod schema
 * @throws ZodError if validation fails
 */
export function validateToolInput<T>(schema: $ZodType<T>, args: unknown): T {
  return z4.parse(schema, args);
}

/**
 * Validate tool output against Zod schema
 * @throws ZodError if validation fails
 */
export function validateToolOutput<T>(schema: $ZodType<T>, result: unknown): T {
  return z4.parse(schema, result);
}

/**
 * Parse tool call arguments from JSON string.
 * Treats empty/whitespace-only strings as an empty object ,  some providers
 * return `arguments: ""` for tools that take no parameters.
 */
export function parseToolCallArguments(argumentsString: string): unknown {
  const trimmed = argumentsString.trim();
  if (!trimmed) {
    return {};
  }
  try {
    return JSON.parse(trimmed);
  } catch (error) {
    throw new Error(
      en.failedToParseToolCallArguments(error instanceof Error ? error.message : String(error)),
    );
  }
}

/**
 * Build a ToolExecuteContext for a tool from a TurnContext and optional context store
 */
function buildExecuteCtx(
  tool: Tool,
  turnContext: TurnContext,
  contextStore?: ToolContextStore,
  sharedSchema?: $ZodObject<$ZodShape>,
): ToolExecuteContext {
  return buildToolExecuteContext(
    turnContext,
    contextStore,
    tool.function.name,
    tool.function.contextSchema,
    sharedSchema,
  );
}

export function assertUniqueToolNames(tools: readonly Tool[]): void {
  const seen = new Set<string>();
  for (const tool of tools) {
    const name = tool.function.name;
    if (seen.has(name)) {
      throw new Error(en.duplicateToolName(name));
    }
    seen.add(name);
  }
}

export async function resolveModelOutput(
  tool: Tool,
  validatedInput: unknown,
  output: unknown,
): Promise<unknown> {
  if (typeof tool.function.toModelOutput === 'function') {
    return await Promise.resolve(
      tool.function.toModelOutput({
        input: validatedInput as Record<string, unknown>,
        output,
      }),
    );
  }
  return output;
}

export function getToolResultWireOutput(
  result: ToolExecutionResult<Tool>,
): unknown {
  return 'modelOutput' in result ? result.modelOutput : result.result;
}

function createAbortError(
  toolName: string,
  timeoutMs: number | undefined,
  timedOut: boolean,
): Error {
  return new Error(
    timedOut && timeoutMs != null
      ? en.toolTimedOut(toolName, timeoutMs)
      : en.toolAborted(toolName),
  );
}

const MAX_TIMER_MS = 2_147_483_647;

async function runWithAbortAndTimeout<T>(
  toolName: string,
  baseSignal: AbortSignal | undefined,
  timeoutMs: number | undefined,
  run: (signal: AbortSignal | undefined) => Promise<T>,
): Promise<T> {
  const hasTimeout =
    timeoutMs != null && Number.isFinite(timeoutMs) && timeoutMs > 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  let timeoutController: AbortController | undefined;

  if (baseSignal?.aborted) {
    throw createAbortError(toolName, timeoutMs, false);
  }

  let effectiveSignal = baseSignal;
  if (hasTimeout) {
    timeoutController = new AbortController();
    effectiveSignal = combineSignals(baseSignal, timeoutController.signal)
      ?? timeoutController.signal;
  }

  let onAbort: (() => void) | undefined;
  const abortPromise = effectiveSignal
    ? new Promise<never>((_, reject) => {
        onAbort = () => {
          reject(createAbortError(toolName, timeoutMs, timedOut));
        };
        if (effectiveSignal.aborted) {
          onAbort();
          return;
        }
        effectiveSignal.addEventListener('abort', onAbort, { once: true });
      })
    : undefined;

  if (hasTimeout && timeoutController) {
    const scheduleTimeout = (remaining: number) => {
      const delay = Math.min(remaining, MAX_TIMER_MS);
      timer = setTimeout(() => {
        const left = remaining - delay;
        if (left > 0) {
          scheduleTimeout(left);
          return;
        }
        timedOut = true;
        timeoutController.abort(new DOMException(en.toolTimedOut(toolName, timeoutMs), 'TimeoutError'));
      }, delay);
    };
    scheduleTimeout(timeoutMs);
  }

  try {
    const work = run(effectiveSignal);
    if (abortPromise) {
      // Suppress secondary rejections after the abort or timeout branch wins the race.
      work.catch(() => {});
      return await Promise.race([work, abortPromise]);
    }
    return await work;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (effectiveSignal && onAbort) {
      effectiveSignal.removeEventListener('abort', onAbort);
    }
  }
}

const ignoreRejection = (err: unknown): void => {
  void err;
};

function hasSchemaTransform(schema: $ZodType, seen = new WeakSet<object>()): boolean {
  if (!schema || typeof schema !== 'object' || seen.has(schema)) {
    return false;
  }
  seen.add(schema);
  const def = schema._zod?.def as unknown as Record<string, unknown> | undefined;
  if (!def) {
    return false;
  }
  const type = def['type'];
  if (type === 'pipe' || type === 'transform') {
    return true;
  }
  if (type === 'object' && def['shape'] && typeof def['shape'] === 'object') {
    for (const child of Object.values(def['shape'] as Record<string, $ZodType>)) {
      if (hasSchemaTransform(child, seen)) {
        return true;
      }
    }
  }
  for (const key of ['innerType', 'element', 'left', 'right', 'in', 'out']) {
    const nested = def[key];
    if (nested && typeof nested === 'object' && hasSchemaTransform(nested as $ZodType, seen)) {
      return true;
    }
  }
  if (Array.isArray(def['options'])) {
    for (const opt of def['options']) {
      if (opt && typeof opt === 'object' && hasSchemaTransform(opt as $ZodType, seen)) {
        return true;
      }
    }
  }
  return false;
}

function validateModifiedArgs(schema: $ZodObject<$ZodShape>, args: unknown): unknown {
  if (!hasSchemaTransform(schema)) {
    return validateToolInput(schema, args);
  }
  try {
    return validateToolInput(schema, args);
  } catch (err) {
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
      throw err;
    }
    const shape = (schema as unknown as { shape?: Record<string, $ZodType> }).shape;
    if (!shape) {
      throw err;
    }
    const rec = args as Record<string, unknown>;
    const out: Record<string, unknown> = { ...rec };
    for (const [key, fieldSchema] of Object.entries(shape)) {
      const def = fieldSchema._zod?.def as unknown as Record<string, unknown> | undefined;
      const isOptional = def?.['type'] === 'optional' || def?.['type'] === 'default';
      if (!(key in rec) || rec[key] === undefined) {
        if (!isOptional && !hasSchemaTransform(fieldSchema)) {
          throw err;
        }
        continue;
      }
      if (!hasSchemaTransform(fieldSchema)) {
        out[key] = validateToolInput(fieldSchema, rec[key]);
      } else {
        const pipeOut = def?.['out'] as $ZodType | undefined;
        const pipeOutDef = pipeOut?._zod?.def as Record<string, unknown> | undefined;
        if (pipeOut && pipeOutDef?.['type'] !== 'transform') {
          out[key] = validateToolInput(pipeOut, rec[key]);
        }
      }
    }
    return out;
  }
}

async function emitPostToolUseSafely(
  hooks: HooksManager | undefined,
  payload: { toolName: string; args: unknown; ok: boolean; result?: unknown; error?: Error | undefined },
  signal?: AbortSignal,
): Promise<void> {
  if (!hooks) {
    return;
  }
  try {
    await hooks.emitPostToolUse(payload, signal);
  } catch (postErr) {
    void postErr;
  }
}

/**
 * Execute a regular (non-generator) tool
 */
export async function executeRegularTool(
  tool: Tool,
  toolCall: ParsedToolCall<Tool>,
  context: TurnContext,
  contextStore?: ToolContextStore,
  sharedSchema?: $ZodObject<$ZodShape>,
  timeoutMs?: number,
  hooks?: HooksManager,
): Promise<ToolExecutionResult<Tool>> {
  if (!isRegularExecuteTool(tool)) {
    throw new Error(
      en.toolIsNotARegularExecuteToolOrHas(toolCall.name),
    );
  }

  let validatedInput: unknown;
  let outcome:
    | { ok: true; result: ToolExecutionResult<Tool> }
    | { ok: false; error: Error; result: ToolExecutionResult<Tool> };
  try {
    validatedInput = validateToolInput(tool.function.inputSchema, toolCall.arguments);
    if (hooks) {
      const decision = await hooks.emitPreToolUse(toolCall.name, validatedInput, context.abortSignal);
      if (decision.action === 'deny') {
        const deniedError = new Error(decision.reason ?? en.rejectedByUser);
        outcome = {
          ok: false,
          error: deniedError,
          result: {
            toolCallId: toolCall.id,
            toolName: toolCall.name,
            result: null,
            executedArgs: validatedInput,
            error: deniedError,
          },
        };
        await emitPostToolUseSafely(
          hooks,
          { toolName: toolCall.name, args: validatedInput, ok: false, error: deniedError },
          context.abortSignal,
        );
        return outcome.result;
      }
      if (decision.action === 'modify' && decision.args !== undefined) {
        validatedInput = validateModifiedArgs(tool.function.inputSchema, decision.args);
      }
    }
    const hasToModelOutput = typeof tool.function.toModelOutput === 'function';

    const finalOutput = await runWithAbortAndTimeout(
      toolCall.name,
      context.abortSignal,
      timeoutMs,
      async (signal) => {
        const executeContext = buildExecuteCtx(
          tool,
          signal ? { ...context, abortSignal: signal } : context,
          contextStore,
          sharedSchema,
        );
        const result = await Promise.resolve(tool.function.execute(validatedInput as Record<string, unknown>, executeContext));
        if (tool.function.outputSchema) {
          return validateToolOutput(tool.function.outputSchema, result);
        }
        return result;
      },
    );

    const modelOutput = hasToModelOutput
      ? await resolveModelOutput(tool, validatedInput, finalOutput)
      : undefined;

    outcome = {
      ok: true,
      result: {
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        result: finalOutput,
        executedArgs: validatedInput,
        ...(hasToModelOutput ? { modelOutput } : {}),
      },
    };
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    outcome = {
      ok: false,
      error: err,
      result: {
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        result: null,
        executedArgs: validatedInput ?? toolCall.arguments,
        error: err,
      },
    };
  }

  await emitPostToolUseSafely(
    hooks,
    outcome.ok
      ? { toolName: toolCall.name, args: validatedInput, ok: true, result: outcome.result.result }
      : { toolName: toolCall.name, args: validatedInput ?? toolCall.arguments, ok: false, error: outcome.error },
    context.abortSignal,
  );
  return outcome.result;
}

/**
 * Execute a generator tool and collect preliminary and final results
 * - Intermediate yields are validated against eventSchema (preliminary events)
 * - Last yield is validated against outputSchema (final result sent to model)
 * - Generator must emit at least one value
 */
export async function executeGeneratorTool(
  tool: Tool,
  toolCall: ParsedToolCall<Tool>,
  context: TurnContext,
  onPreliminaryResult?: (toolCallId: string, result: unknown) => void,
  contextStore?: ToolContextStore,
  sharedSchema?: $ZodObject<$ZodShape>,
  timeoutMs?: number,
  hooks?: HooksManager,
): Promise<ToolExecutionResult<Tool>> {
  if (!isGeneratorTool(tool)) {
    throw new Error(en.toolIsNotAGeneratorTool(toolCall.name));
  }

  let validatedInput: unknown;
  let outcome:
    | { ok: true; result: ToolExecutionResult<Tool> }
    | { ok: false; error: Error; result: ToolExecutionResult<Tool> };
  try {
    validatedInput = validateToolInput(tool.function.inputSchema, toolCall.arguments);
    if (hooks) {
      const decision = await hooks.emitPreToolUse(toolCall.name, validatedInput, context.abortSignal);
      if (decision.action === 'deny') {
        const deniedError = new Error(decision.reason ?? en.rejectedByUser);
        await emitPostToolUseSafely(
          hooks,
          { toolName: toolCall.name, args: validatedInput, ok: false, error: deniedError },
          context.abortSignal,
        );
        return {
          toolCallId: toolCall.id,
          toolName: toolCall.name,
          result: null,
          executedArgs: validatedInput,
          error: deniedError,
        };
      }
      if (decision.action === 'modify' && decision.args !== undefined) {
        validatedInput = validateModifiedArgs(tool.function.inputSchema, decision.args);
      }
    }
    const hasToModelOutput = typeof tool.function.toModelOutput === 'function';

    const { finalResult, preliminaryResults } = await runWithAbortAndTimeout(
      toolCall.name,
      context.abortSignal,
      timeoutMs,
      async (signal) => {
        const executeContext = buildExecuteCtx(
          tool,
          signal ? { ...context, abortSignal: signal } : context,
          contextStore,
          sharedSchema,
        );

        const prelims: unknown[] = [];
        let lastResult: unknown;
        let hasFinalResult = false;
        let activeIterator: AsyncGenerator<unknown> | undefined;
        const onGeneratorAbort = () => {
          void activeIterator?.return?.(undefined)?.catch(ignoreRejection);
        };
        signal?.addEventListener('abort', onGeneratorAbort, { once: true });

        try {
          activeIterator = tool.function.execute(validatedInput as Record<string, unknown>, executeContext);
          if (signal?.aborted) {
            onGeneratorAbort();
            throw createAbortError(toolCall.name, timeoutMs, false);
          }
          let current = await activeIterator.next();
          let pendingYield: { hasValue: boolean; value: unknown } = { hasValue: false, value: undefined };

          while (!current.done) {
            if (signal?.aborted) {
              throw createAbortError(toolCall.name, timeoutMs, false);
            }
            if (pendingYield.hasValue) {
              const validatedPreliminary = validateToolOutput(tool.function.eventSchema, pendingYield.value);
              prelims.push(validatedPreliminary);
              if (onPreliminaryResult && !signal?.aborted) {
                onPreliminaryResult(toolCall.id, validatedPreliminary);
              }
            }
            pendingYield = { hasValue: true, value: current.value };
            current = await activeIterator.next();
          }

          if (signal?.aborted) {
            throw createAbortError(toolCall.name, timeoutMs, false);
          }
          if (current.value !== undefined) {
            if (pendingYield.hasValue) {
              const validatedPreliminary = validateToolOutput(tool.function.eventSchema, pendingYield.value);
              prelims.push(validatedPreliminary);
              if (onPreliminaryResult && !signal?.aborted) {
                onPreliminaryResult(toolCall.id, validatedPreliminary);
              }
            }
            lastResult = validateToolOutput(tool.function.outputSchema, current.value);
            hasFinalResult = true;
          } else if (pendingYield.hasValue) {
            lastResult = validateToolOutput(tool.function.outputSchema, pendingYield.value);
            hasFinalResult = true;
          }

          if (!hasFinalResult) {
            throw new Error(
              en.generatorToolCompletedWithoutEmittingAnyValuesOrReturning(toolCall.name),
            );
          }

          return { finalResult: lastResult, preliminaryResults: prelims };
        } finally {
          signal?.removeEventListener('abort', onGeneratorAbort);
        }
      },
    );

    const modelOutput = hasToModelOutput
      ? await resolveModelOutput(tool, validatedInput, finalResult)
      : undefined;

    outcome = {
      ok: true,
      result: {
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        result: finalResult,
        preliminaryResults,
        executedArgs: validatedInput,
        ...(hasToModelOutput ? { modelOutput } : {}),
      },
    };
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    outcome = {
      ok: false,
      error: err,
      result: {
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        result: null,
        executedArgs: validatedInput ?? toolCall.arguments,
        error: err,
      },
    };
  }

  await emitPostToolUseSafely(
    hooks,
    outcome.ok
      ? { toolName: toolCall.name, args: validatedInput, ok: true, result: outcome.result.result }
      : { toolName: toolCall.name, args: validatedInput ?? toolCall.arguments, ok: false, error: outcome.error },
    context.abortSignal,
  );
  return outcome.result;
}

/**
 * Execute a tool call
 * Automatically detects if it's a regular or generator tool
 */
export async function executeTool(
  tool: Tool,
  toolCall: ParsedToolCall<Tool>,
  context: TurnContext,
  onPreliminaryResult?: (toolCallId: string, result: unknown) => void,
  contextStore?: ToolContextStore,
  sharedSchema?: $ZodObject<$ZodShape>,
  timeoutMs?: number,
  hooks?: HooksManager,
): Promise<ToolExecutionResult<Tool>> {
  if (!hasExecuteFunction(tool)) {
    throw new Error(en.toolHasNoExecuteFunctionUseManualToolExecution(toolCall.name));
  }

  if (isGeneratorTool(tool)) {
    return executeGeneratorTool(tool, toolCall, context, onPreliminaryResult, contextStore, sharedSchema, timeoutMs, hooks);
  }

  return executeRegularTool(tool, toolCall, context, contextStore, sharedSchema, timeoutMs, hooks);
}

/**
 * Find a tool by name in the tools array
 */
export function findToolByName(tools: Tool[], name: string): Tool | undefined {
  return tools.find((tool) => tool.function.name === name);
}

/**
 * Format tool execution result as a string for sending to the model
 */
export function formatToolResultForModel(result: ToolExecutionResult<Tool>): string {
  if (result.error) {
    return JSON.stringify({
      error: result.error.message,
      toolName: result.toolName,
    });
  }

  return JSON.stringify(result.result);
}

/**
 * Create a user-friendly error message for tool execution errors
 */
export function formatToolExecutionError(error: Error, toolCall: ParsedToolCall<Tool>): string {
  if (error instanceof ZodError) {
    const issues = error.issues.map((issue) => ({
      path: issue.path.join('.'),
      message: issue.message,
    }));

    return en.toolValidationError(toolCall.name, JSON.stringify(issues, null, 2));
  }

  return en.toolExecutionError(toolCall.name, error.message);
}
