import { en } from "../locales/en.js";
import * as z4 from 'zod/v4';
import type { MelaraCore } from '../core.js';
import type { FunctionCallOutputItem } from '../models/functioncalloutputitem.js';
import type { InputsUnion, InputsUnion1 } from '../models/inputsunion.js';
import type { OpenResponsesResult } from '../models/openresponsesresult.js';
import type { OutputFunctionCallItem } from '../models/outputfunctioncallitem.js';
import type { OutputMessage } from '../models/outputmessage.js';
import type { ReasoningDeltaEvent } from '../models/reasoningdeltaevent.js';
import type { ResponsesRequest } from '../models/responsesrequest.js';
import type { StreamEvents } from '../models/streamevents.js';
import type { TextDeltaEvent } from '../models/textdeltaevent.js';
import type { CallModelInput } from './async-params.js';
import { type DoomLoopConfig, DoomLoopDetector } from './doom-loop.js';
import type { EventStream } from './event-streams.js';
import type { HooksManager } from './hooks-manager.js';
import type { RequestOptions } from './sdks.js';
import type { $ZodObject, $ZodShape } from 'zod/v4/core';
import type {
  ConversationState,
  ToolCallOutputEvent,
  ToolContextMapWithShared,
  ResponseStreamEvent,
  InferToolEventsUnion,
  InferToolOutputsUnion,
  ParsedToolCall,
  RejectToolCallsInput,
  StateAccessor,
  StopWhen,
  Tool,
  ToolStreamEvent,
  TurnContext,
  TurnStartEvent,
  TurnEndEvent,
  UnsentToolResult,
} from './tool-types.js';
import { combineSignals } from './primitives.js';
import { ToolEventBroadcaster } from './tool-event-broadcaster.js';
import { type ContextInput, ToolContextStore, resolveContext } from './tool-context.js';

import { responsesSend } from '../funcs/responsesSend.js';
import {
  hasAsyncFunctions,
  resolveAsyncFunctions,
  type ResolvedCallModelInput,
} from './async-params.js';
import {
  appendToMessages,
  createInitialState,
  createRejectedResult,
  createUnsentResult,
  extractTextFromResponse as extractTextFromResponseState,
  partitionToolCalls,
  unsentResultsToAPIFormat,
  updateState,
} from './conversation-state.js';
import { ReusableReadableStream } from './reusable-stream.js';
import {
  buildItemsStream,
  buildResponsesMessageStream,
  buildToolCallStream,
  consumeStreamForCompletion,
  extractReasoningDeltas,
  extractResponsesMessageFromResponse,
  extractTextDeltas,
  extractTextFromResponse,
  extractToolCallsFromResponse,
  extractToolDeltas,
  itemsStreamHandlers,
  streamTerminationEvents,
  type ItemInProgress,
  type StreamableOutputItem,
} from './stream-transformers.js';
import {
  assertUniqueToolNames,
  executeTool,
  getToolResultWireOutput,
  resolveModelOutput,
  validateToolInput,
} from './tool-executor.js';
import { executeNextTurnParamsFunctions, applyNextTurnParamsToRequest } from './next-turn-params.js';
import { hasExecuteFunction, isToolCallOutputEvent } from './tool-types.js';
import { isStopConditionMet, stepCountIs } from './stop-conditions.js';
import {
  isFunctionCallItem,
  isOutputMessage,
  isOutputTextPart,
  isReasoningOutputItem,
  isResponseCompletedEvent,
  isResponseFailedEvent,
  isResponseIncompleteEvent,
  isOutputTextDeltaEvent,
  isReasoningDeltaEvent,
  hasTypeProperty,
} from './stream-type-guards.js';

function isForcedToolChoice(choice: unknown): boolean {
  if (choice === 'required') {
    return true;
  }
  if (typeof choice !== 'object' || choice === null || Array.isArray(choice)) {
    return false;
  }
  const record = choice as Record<string, unknown>;
  const type = record['type'];
  if (type === 'auto' || type === 'none') {
    return false;
  }
  if (type === 'allowed_tools') {
    return record['mode'] === 'required';
  }
  return type != null;
}

function safeParseToolOutput(raw: unknown): unknown {
  if (typeof raw !== 'string') {
    return raw;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function deriveFinishReason(response: OpenResponsesResult): string {
  if (response.status === 'failed') {
    return 'error';
  }
  if (response.status === 'incomplete') {
    const reason = response.incompleteDetails?.reason;
    if (reason === 'max_output_tokens') {
      return 'length';
    }
    if (reason === 'content_filter') {
      return 'content-filter';
    }
    return reason ?? 'other';
  }
  const hasCalls = response.output.some(
    (item) => hasTypeProperty(item) && item.type === 'function_call',
  );
  return hasCalls ? 'tool-calls' : 'stop';
}

function synthesizeStreamEventsFromResponse(
  response: OpenResponsesResult,
): StreamEvents[] {
  const events: StreamEvents[] = [];
  let seq = 0;
  for (let outputIndex = 0; outputIndex < response.output.length; outputIndex++) {
    const item = response.output[outputIndex];
    if (!item || !hasTypeProperty(item)) {
      continue;
    }
    events.push({
      type: 'response.output_item.added',
      outputIndex,
      item,
      sequenceNumber: seq++,
    } as StreamEvents);
    if (isOutputMessage(item)) {
      for (let contentIndex = 0; contentIndex < item.content.length; contentIndex++) {
        const part = item.content[contentIndex];
        if (part && isOutputTextPart(part) && part.text) {
          events.push({
            type: 'response.output_text.delta',
            itemId: item.id,
            outputIndex,
            contentIndex,
            delta: part.text,
            logprobs: [],
            sequenceNumber: seq++,
          } as StreamEvents);
        }
      }
    } else if (isReasoningOutputItem(item) && item.summary) {
      for (let summaryIndex = 0; summaryIndex < item.summary.length; summaryIndex++) {
        const part = item.summary[summaryIndex];
        if (part?.type === 'summary_text' && part.text) {
          events.push({
            type: 'response.reasoning_summary_text.delta',
            itemId: item.id,
            outputIndex,
            summaryIndex,
            delta: part.text,
            sequenceNumber: seq++,
          } as StreamEvents);
        }
      }
    } else if (isFunctionCallItem(item) && item.arguments) {
      events.push({
        type: 'response.function_call_arguments.delta',
        itemId: item.id ?? item.callId,
        outputIndex,
        delta: item.arguments,
        sequenceNumber: seq++,
      } as StreamEvents);
      events.push({
        type: 'response.function_call_arguments.done',
        itemId: item.id ?? item.callId,
        outputIndex,
        name: item.name,
        arguments: item.arguments,
        sequenceNumber: seq++,
      } as StreamEvents);
    }
    events.push({
      type: 'response.output_item.done',
      outputIndex,
      item,
      sequenceNumber: seq++,
    } as StreamEvents);
  }
  events.push({
    type: 'response.completed',
    response,
    sequenceNumber: seq++,
  } as StreamEvents);
  return events;
}

function normalizeRejectedToolCalls(
  input: RejectToolCallsInput | undefined,
): Map<string, string> {
  const map = new Map<string, string>();
  if (!input) {
    return map;
  }
  if (Array.isArray(input)) {
    for (const id of input) {
      if (!map.has(id)) {
        map.set(id, en.rejectedByUser);
      }
    }
    return map;
  }
  for (const [id, reason] of Object.entries(input)) {
    map.set(id, reason || en.rejectedByUser);
  }
  return map;
}

/**
 * Default maximum number of tool execution steps if no stopWhen is specified.
 * This prevents infinite loops in tool execution.
 */
const DEFAULT_MAX_STEPS = 5;

/**
 * Type guard for stream event with toReadableStream method
 * Checks constructor name, prototype, and method availability
 */
function isEventStream(value: unknown): value is EventStream<StreamEvents> {
  if (value === null || typeof value !== 'object') {
    return false;
  }

  // Check constructor name for EventStream
  const constructorName = Object.getPrototypeOf(value)?.constructor?.name;
  if (constructorName === 'EventStream') {
    return true;
  }

  // Fallback: check for toReadableStream method (may be on prototype)
  const maybeStream = value as { toReadableStream?: unknown };
  return typeof maybeStream.toReadableStream === 'function';
}

export interface GetResponseOptions<
  TTools extends readonly Tool[],
  TShared extends Record<string, unknown> = Record<string, never>,
> {
  // Request can have async functions that will be resolved before sending to API
  request: CallModelInput<TTools, TShared>;
  client: MelaraCore;
  options?: RequestOptions;
  tools?: TTools;
  stopWhen?: StopWhen<TTools>;
  // State management for multi-turn conversations
  state?: StateAccessor<TTools>;
  /** Typed context data passed to tools via contextSchema. `shared` key for shared context. */
  context?: ContextInput<ToolContextMapWithShared<TTools, TShared>>;
  /** Zod schema for shared context validation */
  sharedContextSchema?: $ZodObject<$ZodShape>;

  /**
   * Call-level approval check - overrides tool-level requireApproval setting
   * Receives the tool call and turn context, can be sync or async
   */
  requireApproval?: (
    toolCall: ParsedToolCall<TTools[number]>,
    context: TurnContext
  ) => boolean | Promise<boolean>;
  approveToolCalls?: string[];
  rejectToolCalls?: RejectToolCallsInput;
  toolOutputs?: Record<string, unknown>;

  /** Callback invoked at the start of each tool execution turn */
  onTurnStart?: (context: TurnContext) => void | Promise<void>;
  /** Callback invoked at the end of each tool execution turn */
  onTurnEnd?: (context: TurnContext, response: OpenResponsesResult) => void | Promise<void>;
  toolTimeoutMs?: number;
  hooks?: HooksManager;
  doomLoop?: DoomLoopConfig;
}

/**
 * A wrapper around a streaming response that provides multiple consumption patterns.
 *
 * Allows consuming the response in multiple ways:
 * - `await result.getText()` - Get just the text
 * - `await result.getResponse()` - Get the full response object
 * - `for await (const delta of result.getTextStream())` - Stream text deltas
 * - `for await (const msg of result.getNewMessagesStream())` - Stream cumulative message snapshots
 * - `for await (const event of result.getFullResponsesStream())` - Stream all response events
 *
 * For message format conversion, use the helper functions:
 * - `toChatMessage(response)` for OpenAI chat format
 * - `toClaudeMessage(response)` for Anthropic Claude format
 *
 * All consumption patterns can be used concurrently thanks to the underlying
 * ReusableReadableStream implementation.
 *
 * @template TTools - The tools array type to enable typed tool calls and results
 * @template TShared - The shape of the shared context (inferred from sharedContextSchema)
 */
export class ModelResult<
  TTools extends readonly Tool[],
  TShared extends Record<string, unknown> = Record<string, never>,
> {
  private reusableStream: ReusableReadableStream<StreamEvents> | null = null;
  private textPromise: Promise<string> | null = null;
  private options: GetResponseOptions<TTools, TShared>;
  private initPromise: Promise<void> | null = null;
  private toolExecutionPromise: Promise<void> | null = null;
  private finalResponse: OpenResponsesResult | null = null;
  private toolEventBroadcaster: ToolEventBroadcaster<
    | {
        type: 'preliminary_result';
        toolCallId: string;
        result: InferToolEventsUnion<TTools>;
      }
    | {
        type: 'tool_result';
        toolCallId: string;
        result: InferToolOutputsUnion<TTools>;
        preliminaryResults?: InferToolEventsUnion<TTools>[];
      }
  > | null = null;
  private allToolExecutionRounds: Array<{
    round: number;
    toolCalls: ParsedToolCall<Tool>[];
    response: OpenResponsesResult;
    toolResults: Array<FunctionCallOutputItem>;
  }> = [];
  // Track resolved request after async function resolution
  private resolvedRequest: ResponsesRequest | null = null;
  private nextTurnParamOverrides: Record<string, unknown> = {};

  // State management for multi-turn conversations
  private stateAccessor: StateAccessor<TTools> | null = null;
  private currentState: ConversationState<TTools> | null = null;
  private requireApprovalFn: ((toolCall: ParsedToolCall<TTools[number]>, context: TurnContext) => boolean | Promise<boolean>) | null = null;
  private approvedToolCalls: string[] = [];
  private rejectedToolCallsMap: Map<string, string> = new Map();
  private providedToolOutputs: Record<string, unknown> | null = null;
  private isResumingFromApproval = false;
  private isResumingFromToolOutputs = false;

  // Unified turn broadcaster for multi-turn streaming
  private turnBroadcaster: ToolEventBroadcaster<
    ResponseStreamEvent<InferToolEventsUnion<TTools>, InferToolOutputsUnion<TTools>>
  > | null = null;
  private initialStreamPipeStarted = false;
  private initialPipePromise: Promise<void> | null = null;
  private activeFollowUpStream: ReusableReadableStream<StreamEvents> | null = null;
  private readonly abortController = new AbortController();
  private callerAbortCleanup: (() => void) | null = null;
  private consumedForcedToolChoice = false;

  // Context store for typed tool context (persists across turns)
  private contextStore: ToolContextStore | null = null;
  private readonly doomLoopDetector: DoomLoopDetector | null;
  private doomLoopStopped = false;
  private emittedInitialPostModelCall = false;

  constructor(options: GetResponseOptions<TTools, TShared>) {
    this.options = options;
    this.doomLoopDetector = options.doomLoop ? new DoomLoopDetector(options.doomLoop) : null;

    if (options.tools && options.tools.length > 0) {
      assertUniqueToolNames(options.tools);
    }

    const callerSignal = options.options?.signal ?? options.options?.fetchOptions?.signal;
    if (callerSignal) {
      if (callerSignal.aborted) {
        this.abortController.abort(callerSignal.reason);
      } else {
        const onCallerAbort = () => {
          this.abortController.abort(callerSignal.reason);
        };
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });
        this.callerAbortCleanup = () => {
          callerSignal.removeEventListener('abort', onCallerAbort);
        };
      }
    }

    const approvedSet = new Set(options.approveToolCalls ?? []);
    const rejectedMap = normalizeRejectedToolCalls(options.rejectToolCalls);
    const hasApprovalDecisions = approvedSet.size > 0 || rejectedMap.size > 0;
    const hasToolOutputs =
      options.toolOutputs !== undefined && Object.keys(options.toolOutputs).length > 0;

    if (hasApprovalDecisions && !options.state) {
      throw new Error(
        en.approvetoolcallsAndRejecttoolcallsRequireAStateAccessor +
        en.provideAStateaccessorViaTheStateParameterToPersist
      );
    }

    if (hasToolOutputs && !options.state) {
      throw new Error(en.toolOutputsRequireState);
    }

    const overlaps: string[] = [];
    for (const id of approvedSet) {
      if (rejectedMap.has(id)) {
        overlaps.push(id);
      }
    }
    if (overlaps.length > 0) {
      throw new Error(en.overlappingApprovalDecisions(overlaps.join(', ')));
    }

    this.stateAccessor = options.state ?? null;
    this.requireApprovalFn = options.requireApproval ?? null;
    this.approvedToolCalls = Array.from(approvedSet);
    this.rejectedToolCallsMap = rejectedMap;
    this.providedToolOutputs = hasToolOutputs ? { ...options.toolOutputs } : null;
  }

  private getRequestOptions(): RequestOptions {
    const base = this.options.options;
    const existingSignal = base?.signal ?? base?.fetchOptions?.signal ?? undefined;
    const signal = combineSignals(existingSignal, this.abortController.signal)
      ?? this.abortController.signal;
    return {
      ...base,
      signal,
    };
  }

  private createTurnContext(numberOfTurns: number): TurnContext {
    return {
      numberOfTurns,
      abortSignal: this.abortController.signal,
    };
  }

  private async refreshDynamicContext(turnContext: TurnContext): Promise<void> {
    if (typeof this.options.context !== 'function') {
      return;
    }
    const resolvedCtx = await resolveContext(this.options.context, turnContext);
    if (!this.contextStore) {
      this.contextStore = new ToolContextStore(resolvedCtx);
      return;
    }
    for (const [toolName, values] of Object.entries(resolvedCtx)) {
      this.contextStore.mergeToolContext(toolName, values);
    }
  }

  /**
   * Get or create the unified turn broadcaster (lazy initialization).
   * Broadcasts all API stream events, tool events, and turn delimiters across turns.
   */
  private ensureTurnBroadcaster(): ToolEventBroadcaster<
    ResponseStreamEvent<InferToolEventsUnion<TTools>, InferToolOutputsUnion<TTools>>
  > {
    if (!this.turnBroadcaster) {
      this.turnBroadcaster = new ToolEventBroadcaster();
    }
    return this.turnBroadcaster;
  }

  /**
   * Start piping the initial stream into the turn broadcaster.
   * Idempotent ,  only starts once even if called multiple times.
   * Wraps the initial stream events with turn.start(0) / turn.end(0) delimiters.
   */
  private startInitialStreamPipe(): void {
    if (this.initialStreamPipeStarted) return;
    this.initialStreamPipeStarted = true;

    const broadcaster = this.ensureTurnBroadcaster();

    if (!this.reusableStream) {
      if (this.finalResponse) {
        const synthesized = synthesizeStreamEventsFromResponse(this.finalResponse);
        this.initialPipePromise = Promise.resolve().then(() => {
          broadcaster.push({
            type: 'turn.start',
            turnNumber: 0,
            timestamp: Date.now(),
          } satisfies TurnStartEvent);
          for (const event of synthesized) {
            broadcaster.push(event);
          }
          broadcaster.push({
            type: 'turn.end',
            turnNumber: 0,
            timestamp: Date.now(),
          } satisfies TurnEndEvent);
        });
      }
      return;
    }

    const stream = this.reusableStream;

    this.initialPipePromise = (async () => {
      broadcaster.push({
        type: 'turn.start',
        turnNumber: 0,
        timestamp: Date.now(),
      } satisfies TurnStartEvent);

      const consumer = stream.createConsumer();
      for await (const event of consumer) {
        broadcaster.push(event);
      }

      broadcaster.push({
        type: 'turn.end',
        turnNumber: 0,
        timestamp: Date.now(),
      } satisfies TurnEndEvent);
    })().catch((error) => {
      broadcaster.complete(error instanceof Error ? error : new Error(String(error)));
    });
  }

  /**
   * Pipe a follow-up stream into the turn broadcaster and capture the completed response.
   * Emits turn.start / turn.end delimiters around the stream events.
   */
  private async pipeAndConsumeStream(
    stream: ReusableReadableStream<StreamEvents>,
    turnNumber: number
  ): Promise<OpenResponsesResult> {
    const broadcaster = this.turnBroadcaster!;

    broadcaster.push({
      type: 'turn.start',
      turnNumber,
      timestamp: Date.now(),
    } satisfies TurnStartEvent);

    const consumer = stream.createConsumer();
    let completedResponse: OpenResponsesResult | null = null;

    for await (const event of consumer) {
      broadcaster.push(event);
      if (isResponseCompletedEvent(event)) {
        completedResponse = event.response;
      }
      if (isResponseFailedEvent(event)) {
        throw new Error(en.apiError, { cause: event.response.error });
      }
      if (isResponseIncompleteEvent(event)) {
        completedResponse = event.response;
      }
    }

    broadcaster.push({
      type: 'turn.end',
      turnNumber,
      timestamp: Date.now(),
    } satisfies TurnEndEvent);

    if (!completedResponse) {
      throw new Error(en.followUpStreamEndedWithoutACompletedResponse);
    }

    return completedResponse;
  }

  /**
   * Push a tool result event to both the legacy tool event broadcaster
   * and the unified turn broadcaster.
   */
  private broadcastToolResult(
    toolCallId: string,
    result: InferToolOutputsUnion<TTools>,
    preliminaryResults?: InferToolEventsUnion<TTools>[]
  ): void {
    this.toolEventBroadcaster?.push({
      type: 'tool_result' as const,
      toolCallId,
      result,
      ...(preliminaryResults?.length && { preliminaryResults }),
    });
    this.turnBroadcaster?.push({
      type: 'tool.result' as const,
      toolCallId,
      result,
      timestamp: Date.now(),
      ...(preliminaryResults?.length && { preliminaryResults }),
    });
  }

  /**
   * Push a preliminary result event to both the legacy tool event broadcaster
   * and the unified turn broadcaster.
   */
  private broadcastPreliminaryResult(
    toolCallId: string,
    result: InferToolEventsUnion<TTools>
  ): void {
    this.toolEventBroadcaster?.push({
      type: 'preliminary_result' as const,
      toolCallId,
      result,
    });
    this.turnBroadcaster?.push({
      type: 'tool.preliminary_result' as const,
      toolCallId,
      result,
      timestamp: Date.now(),
    });
  }

  /**
   * Set up the turn broadcaster with tool execution and return the consumer.
   * Used by stream methods that need to iterate over all turns.
   */
  private startTurnBroadcasterExecution(): {
    consumer: AsyncIterableIterator<ResponseStreamEvent<InferToolEventsUnion<TTools>, InferToolOutputsUnion<TTools>>>;
    executionPromise: Promise<void>;
  } {
    const broadcaster = this.ensureTurnBroadcaster();
    this.startInitialStreamPipe();
    const consumer = broadcaster.createConsumer();
    let executionError: Error | undefined;
    const rawExecution = this.executeToolsIfNeeded()
      .catch((err) => {
        executionError = err instanceof Error ? err : new Error(String(err));
      })
      .finally(async () => {
        if (this.initialPipePromise) {
          await this.initialPipePromise.catch(() => {});
        }
        broadcaster.complete(executionError);
      });
    const executionPromise = rawExecution.then(() => {
      if (executionError) {
        throw executionError;
      }
    });
    // Prevent unhandled rejection when a consumer breaks early from for-await.
    executionPromise.catch(() => {});
    return { consumer, executionPromise };
  }

  /**
   * Type guard to check if a value is a non-streaming response
   * Only requires 'output' field and absence of 'toReadableStream' method
   */
  private isNonStreamingResponse(
    value: unknown,
  ): value is OpenResponsesResult {
    return (
      value !== null &&
      typeof value === 'object' &&
      'output' in value &&
      !('toReadableStream' in value)
    );
  }

  // =========================================================================
  // Extracted Helper Methods for executeToolsIfNeeded
  // =========================================================================

  /**
   * Get initial response from stream or cached final response.
   * Consumes the stream to completion if needed to extract the response.
   *
   * @returns The complete non-streaming response
   * @throws Error if neither stream nor response has been initialized
   */
  private async getInitialResponse(): Promise<OpenResponsesResult> {
    if (this.finalResponse) {
      return this.finalResponse;
    }
    if (this.reusableStream) {
      return consumeStreamForCompletion(this.reusableStream);
    }
    throw new Error(en.neitherStreamNorResponseInitialized);
  }

  /**
   * Save response output to state.
   * Appends the response output to the message history and records the response ID.
   *
   * @param response - The API response to save
   */
  private cleanupCallerAbort(): void {
    this.callerAbortCleanup?.();
    this.callerAbortCleanup = null;
  }

  private hasDynamicToolChoice(): boolean {
    return typeof (this.options.request as Record<string, unknown>)['toolChoice'] === 'function';
  }

  private consumeForcedToolChoiceIfNeeded(target: ResponsesRequest): void {
    if (!this.hasDynamicToolChoice() && isForcedToolChoice(target.toolChoice)) {
      this.consumedForcedToolChoice = true;
      delete target.toolChoice;
    }
  }

  private async saveResponseToState(
    response: OpenResponsesResult,
    dropToolCalls = false,
  ): Promise<void> {
    if (!this.stateAccessor || !this.currentState) return;

    const rawItems = Array.isArray(response.output)
      ? response.output
      : [response.output];
    const outputItems = dropToolCalls
      ? rawItems.filter((item) => !(hasTypeProperty(item) && item.type === 'function_call'))
      : rawItems;

    await this.saveStateSafely({
      messages: appendToMessages(
        this.currentState.messages,
        outputItems as InputsUnion1[]
      ),
      previousResponseId: response.id,
    });
  }

  /**
   * Mark state as complete.
   * Sets the conversation status to 'complete' indicating no further tool execution is needed.
   */
  private async markStateComplete(): Promise<void> {
    await this.saveStateSafely({ status: 'complete' });
  }

  /**
   * Save tool results to state.
   * Appends tool execution results to the message history for multi-turn context.
   *
   * @param toolResults - The tool execution results to save
   */
  private async saveToolResultsToState(
    toolResults: FunctionCallOutputItem[]
  ): Promise<void> {
    if (!this.currentState) return;
    await this.saveStateSafely({
      messages: appendToMessages(this.currentState.messages, toolResults),
    });
  }

  /**
   * Check if execution should be interrupted by external signal.
   * Polls the state accessor for interruption flags set by external processes.
   *
   * @param currentResponse - The current response to save as partial state
   * @returns True if interrupted and caller should exit, false to continue
   */
  private async checkForInterruption(
    currentResponse: OpenResponsesResult
  ): Promise<boolean> {
    if (!this.stateAccessor) return false;

    const freshState = await this.stateAccessor.load();
    if (!freshState?.interruptedBy) return false;

    // Save partial state
    if (this.currentState) {
      const currentToolCalls = extractToolCallsFromResponse(currentResponse);
      await this.saveStateSafely({
        status: 'interrupted',
        partialResponse: {
          text: extractTextFromResponseState(currentResponse),
          toolCalls: currentToolCalls as ParsedToolCall<TTools[number]>[],
        },
      });
    }

    this.finalResponse = currentResponse;
    return true;
  }

  /**
   * Check if stop conditions are met.
   * Returns true if execution should stop.
   *
   * @remarks
   * Default: stepCountIs(DEFAULT_MAX_STEPS) if no stopWhen is specified.
   * This evaluates stop conditions against the complete step history.
   */
  private async shouldStopExecution(): Promise<boolean> {
    const stopWhen = this.options.stopWhen ?? stepCountIs(DEFAULT_MAX_STEPS);

    const stopConditions = Array.isArray(stopWhen)
      ? [...stopWhen]
      : [stopWhen];
    if (this.doomLoopStopped) {
      return true;
    }

    return isStopConditionMet({
      stopConditions,
      steps: this.allToolExecutionRounds.map((round) => ({
        stepType: 'continue' as const,
        text: extractTextFromResponse(round.response),
        toolCalls: round.toolCalls,
        toolResults: round.toolResults.map((tr) => ({
          toolCallId: tr.callId,
          toolName: round.toolCalls.find((tc) => tc.id === tr.callId)?.name ?? '',
          result: safeParseToolOutput(tr.output),
        })),
        response: round.response,
        usage: round.response.usage,
        finishReason: deriveFinishReason(round.response),
      })),
    });
  }

  /**
   * Check if any tool calls have execute functions.
   * Used to determine if automatic tool execution should be attempted.
   *
   * @param toolCalls - The tool calls to check
   * @returns True if at least one tool call has an executable function
   */
  private hasExecutableToolCalls(toolCalls: ParsedToolCall<Tool>[]): boolean {
    return toolCalls.some((toolCall) => {
      const tool = this.options.tools?.find((t) => t.function.name === toolCall.name);
      return !tool || hasExecuteFunction(tool);
    });
  }

  /**
   * Execute tools that can auto-execute (don't require approval) in parallel.
   *
   * @param toolCalls - The tool calls to execute
   * @param turnContext - The current turn context
   * @returns Array of unsent tool results for later submission
   */
  private buildPreliminaryHandler(
    preliminaryResultsForCall: InferToolEventsUnion<TTools>[],
  ): ((callId: string, resultValue: unknown) => void) | undefined {
    const hasBroadcaster = this.toolEventBroadcaster || this.turnBroadcaster;
    if (!hasBroadcaster) {
      return undefined;
    }
    return (callId: string, resultValue: unknown) => {
      const typedResult = resultValue as InferToolEventsUnion<TTools>;
      preliminaryResultsForCall.push(typedResult);
      this.broadcastPreliminaryResult(callId, typedResult);
    };
  }

  private emitCallOutputEvent(output: FunctionCallOutputItem): void {
    this.turnBroadcaster?.push({
      type: 'tool.call_output' as const,
      output,
      timestamp: Date.now(),
    } satisfies ToolCallOutputEvent);
  }

  private formatMalformedArgsError(toolName: string, rawArgs: string): string {
    return en.failedToParseToolCallArgumentsForTheModel(toolName) +
      en.rawArgumentsReceived(rawArgs) +
      en.pleaseProvideValidJsonArgumentsForThisToolCall;
  }

  private async executeAutoApproveTools(
    toolCalls: ParsedToolCall<TTools[number]>[],
    turnContext: TurnContext
  ): Promise<UnsentToolResult<TTools>[]> {
    const toolCallPromises = toolCalls.map(async (tc) => {
      const tool = this.options.tools?.find(t => t.function.name === tc.name);
      if (!tool) {
        const msg = en.toolNotFoundInToolDefinitions(String(tc.name));
        this.recordDoomLoopCall(tc as ParsedToolCall<Tool>, tc.arguments, true);
        this.broadcastToolResult(tc.id, { error: msg } as InferToolOutputsUnion<TTools>);
        return createRejectedResult(tc.id, String(tc.name), msg);
      }
      if (!hasExecuteFunction(tool)) {
        return null;
      }

      if (typeof tc.arguments === 'string') {
        const msg = this.formatMalformedArgsError(String(tc.name), tc.arguments);
        this.recordDoomLoopCall(tc as ParsedToolCall<Tool>, tc.arguments, true);
        this.broadcastToolResult(tc.id, { error: msg } as InferToolOutputsUnion<TTools>);
        return createRejectedResult(tc.id, String(tc.name), msg);
      }

      const preliminaryResultsForCall: InferToolEventsUnion<TTools>[] = [];
      const onPreliminaryResult = this.buildPreliminaryHandler(preliminaryResultsForCall);
      const result = await executeTool(
        tool,
        tc as ParsedToolCall<Tool>,
        turnContext,
        onPreliminaryResult,
        this.contextStore ?? undefined,
        this.options.sharedContextSchema,
        this.options.toolTimeoutMs,
        this.options.hooks,
      );

      if (result.error) {
        this.recordDoomLoopCall(tc as ParsedToolCall<Tool>, result.executedArgs, true);
        this.broadcastToolResult(
          tc.id,
          { error: result.error.message } as InferToolOutputsUnion<TTools>,
          preliminaryResultsForCall.length > 0 ? preliminaryResultsForCall : undefined,
        );
        return createRejectedResult(tc.id, String(tc.name), result.error.message);
      }
      this.recordDoomLoopCall(tc as ParsedToolCall<Tool>, result.executedArgs, false);
      this.broadcastToolResult(
        tc.id,
        result.result as InferToolOutputsUnion<TTools>,
        preliminaryResultsForCall.length > 0 ? preliminaryResultsForCall : undefined,
      );
      const wireOutput = getToolResultWireOutput(result);
      const outputItem: FunctionCallOutputItem = {
        type: 'function_call_output' as const,
        id: `output_${tc.id}`,
        callId: tc.id,
        output: wireOutput === undefined ? 'null' : JSON.stringify(wireOutput),
      };
      this.emitCallOutputEvent(outputItem);
      return createUnsentResult(
        tc.id,
        String(tc.name),
        wireOutput === undefined ? null : wireOutput,
      );
    });

    const settledResults = await Promise.allSettled(toolCallPromises);

    const results: UnsentToolResult<TTools>[] = [];
    for (let i = 0; i < settledResults.length; i++) {
      const settled = settledResults[i];
      const tc = toolCalls[i];
      if (!settled || !tc) continue;

      if (settled.status === 'rejected') {
        const errorMessage = settled.reason instanceof Error
          ? settled.reason.message
          : String(settled.reason);
        this.broadcastToolResult(tc.id, { error: errorMessage } as InferToolOutputsUnion<TTools>);
        results.push(createRejectedResult(tc.id, String(tc.name), errorMessage) as UnsentToolResult<TTools>);
        continue;
      }

      if (settled.value) {
        results.push(settled.value as UnsentToolResult<TTools>);
      }
    }

    return results;
  }

  private async handleApprovalCheck(
    toolCalls: ParsedToolCall<Tool>[],
    currentRound: number,
    currentResponse: OpenResponsesResult
  ): Promise<boolean> {
    if (!this.options.tools) return false;

    const turnContext = this.createTurnContext(currentRound);

    const malformedCalls: ParsedToolCall<TTools[number]>[] = [];
    const validArgCalls: ParsedToolCall<TTools[number]>[] = [];
    for (const tc of toolCalls as ParsedToolCall<TTools[number]>[]) {
      if (typeof tc.arguments === 'string') {
        malformedCalls.push(tc);
      } else {
        validArgCalls.push(tc);
      }
    }

    const { requiresApproval: needsApproval, autoExecute } = await partitionToolCalls(
      validArgCalls,
      this.options.tools,
      turnContext,
      this.requireApprovalFn ?? undefined
    );

    if (needsApproval.length === 0) return false;

    if (!this.stateAccessor) {
      const toolNames = needsApproval.map(tc => tc.name).join(', ');
      throw new Error(
        en.toolSRequireApprovalButNoStateAccessorIs(toolNames) +
        en.provideAStateaccessorViaTheStateParameterToEnable
      );
    }

    const manualAutoCalls: ParsedToolCall<TTools[number]>[] = [];
    const executableAutoCalls: ParsedToolCall<TTools[number]>[] = [];
    for (const tc of autoExecute) {
      const tool = this.options.tools.find((t) => t.function.name === tc.name);
      if (tool && !hasExecuteFunction(tool)) {
        manualAutoCalls.push(tc);
      } else {
        executableAutoCalls.push(tc);
      }
    }

    const unsentResults = await this.executeAutoApproveTools(
      [...executableAutoCalls, ...malformedCalls],
      turnContext,
    );

    const stateUpdates: Partial<Omit<ConversationState<TTools>, 'id' | 'createdAt' | 'updatedAt'>> = {
      pendingToolCalls: needsApproval,
      status: 'awaiting_approval',
      partialResponse: {
        text: extractTextFromResponseState(currentResponse),
        toolCalls: needsApproval,
      },
    };
    if (manualAutoCalls.length > 0) {
      stateUpdates.pendingToolOutputs = manualAutoCalls;
    }
    if (unsentResults.length > 0) {
      stateUpdates.unsentToolResults = unsentResults;
    }
    await this.saveStateSafely(stateUpdates);

    this.finalResponse = currentResponse;
    return true;
  }

  private async handleManualToolCheck(
    toolCalls: ParsedToolCall<Tool>[],
    currentRound: number,
    currentResponse: OpenResponsesResult
  ): Promise<boolean> {
    if (!this.options.tools) return false;

    const manualCalls: ParsedToolCall<TTools[number]>[] = [];
    const nonManualCalls: ParsedToolCall<TTools[number]>[] = [];

    for (const tc of toolCalls as ParsedToolCall<TTools[number]>[]) {
      const tool = this.options.tools.find((t) => t.function.name === tc.name);
      if (tool && !hasExecuteFunction(tool)) {
        manualCalls.push(tc);
      } else {
        nonManualCalls.push(tc);
      }
    }

    if (manualCalls.length === 0) {
      return false;
    }

    const turnContext = this.createTurnContext(currentRound);
    const unsentResults = nonManualCalls.length > 0
      ? await this.executeAutoApproveTools(nonManualCalls, turnContext)
      : [];

    if (this.stateAccessor) {
      const stateUpdates: Partial<Omit<ConversationState<TTools>, 'id' | 'createdAt' | 'updatedAt'>> = {
        pendingToolCalls: manualCalls,
        status: 'awaiting_tool_output',
        partialResponse: {
          text: extractTextFromResponseState(currentResponse),
          toolCalls: manualCalls,
        },
      };
      if (unsentResults.length > 0) {
        stateUpdates.unsentToolResults = unsentResults;
      }
      await this.saveStateSafely(stateUpdates);
    }

    this.finalResponse = currentResponse;
    return true;
  }

  /**
   * Execute all tools in a single round in parallel.
   * Emits tool.result events after tool execution completes.
   *
   * @param toolCalls - The tool calls to execute
   * @param turnContext - The current turn context
   * @returns Array of function call outputs formatted for the API
   */
  private recordDoomLoopCall(
    toolCall: ParsedToolCall<Tool>,
    argsOverride?: unknown,
    isError = false,
  ): void {
    if (!this.doomLoopDetector) {
      return;
    }
    const outcome = this.doomLoopDetector.record(
      String(toolCall.name),
      argsOverride !== undefined ? argsOverride : toolCall.arguments,
      isError,
    );
    if (outcome.shouldBreak) {
      this.doomLoopStopped = true;
    }
  }

  private async emitPostModelCallSafely(turnNumber: number, response: unknown): Promise<void> {
    if (!this.options.hooks) {
      return;
    }
    if (turnNumber === 0) {
      if (this.emittedInitialPostModelCall) {
        return;
      }
      this.emittedInitialPostModelCall = true;
    }
    try {
      await this.options.hooks.emitPostModelCall(
        turnNumber,
        response,
        this.abortController.signal,
      );
    } catch (postErr) {
      void postErr;
    }
  }

  private async emitToollessPostModelCall(): Promise<void> {
    if (!this.options.hooks || this.emittedInitialPostModelCall) {
      return;
    }
    try {
      const response = await this.getInitialResponse();
      await this.emitPostModelCallSafely(0, response);
    } catch (postErr) {
      void postErr;
    }
  }

  private async executeToolRound(
    toolCalls: ParsedToolCall<Tool>[],
    turnContext: TurnContext
  ): Promise<{
    toolResults: FunctionCallOutputItem[];
    succeededToolCalls: ParsedToolCall<Tool>[];
  }> {
    const toolCallPromises = toolCalls.map(async (toolCall) => {
      const tool = this.options.tools?.find((t) => t.function.name === toolCall.name);
      if (!tool) {
        const errorMessage = en.toolNotFoundInToolDefinitions(toolCall.name);
        this.broadcastToolResult(toolCall.id, { error: errorMessage } as InferToolOutputsUnion<TTools>);
        return {
          type: 'parse_error' as const,
          toolCall,
          output: {
            type: 'function_call_output' as const,
            id: `output_${toolCall.id}`,
            callId: toolCall.id,
            output: JSON.stringify({ error: errorMessage }),
          },
        };
      }
      if (!hasExecuteFunction(tool)) {
        return null;
      }

      const args: unknown = toolCall.arguments;
      if (typeof args === 'string') {
        const errorMessage = this.formatMalformedArgsError(toolCall.name, args);

        this.broadcastToolResult(toolCall.id, { error: errorMessage } as InferToolOutputsUnion<TTools>);

        return {
          type: 'parse_error' as const,
          toolCall,
          output: {
            type: 'function_call_output' as const,
            id: `output_${toolCall.id}`,
            callId: toolCall.id,
            output: JSON.stringify({ error: errorMessage }),
          },
        };
      }

      const preliminaryResultsForCall: InferToolEventsUnion<TTools>[] = [];
      const onPreliminaryResult = this.buildPreliminaryHandler(preliminaryResultsForCall);

      const result = await executeTool(
        tool,
        toolCall,
        turnContext,
        onPreliminaryResult,
        this.contextStore ?? undefined,
        this.options.sharedContextSchema,
        this.options.toolTimeoutMs,
        this.options.hooks,
      );

      return {
        type: 'execution' as const,
        toolCall,
        tool,
        result,
        preliminaryResultsForCall,
      };
    });

    const settledResults = await Promise.allSettled(toolCallPromises);
    const toolResults: FunctionCallOutputItem[] = [];
    const succeededToolCalls: ParsedToolCall<Tool>[] = [];

    for (let i = 0; i < settledResults.length; i++) {
      const settled = settledResults[i];
      const originalToolCall = toolCalls[i];
      if (!settled || !originalToolCall) continue;

      if (settled.status === 'rejected') {
        this.recordDoomLoopCall(originalToolCall, originalToolCall.arguments, true);
        const errorMessage = settled.reason instanceof Error
          ? settled.reason.message
          : String(settled.reason);

        this.broadcastToolResult(originalToolCall.id, { error: errorMessage } as InferToolOutputsUnion<TTools>);

        const rejectedOutput: FunctionCallOutputItem = {
          type: 'function_call_output' as const,
          id: `output_${originalToolCall.id}`,
          callId: originalToolCall.id,
          output: JSON.stringify({ error: errorMessage }),
        };
        toolResults.push(rejectedOutput);
        this.turnBroadcaster?.push({
          type: 'tool.call_output' as const,
          output: rejectedOutput,
          timestamp: Date.now(),
        } satisfies ToolCallOutputEvent);
        continue;
      }

      const value = settled.value;
      if (!value) continue;

      if (value.type === 'parse_error') {
        this.recordDoomLoopCall(originalToolCall, originalToolCall.arguments, true);
        toolResults.push(value.output);
        this.turnBroadcaster?.push({
          type: 'tool.call_output' as const,
          output: value.output,
          timestamp: Date.now(),
        } satisfies ToolCallOutputEvent);
        continue;
      }

      this.recordDoomLoopCall(
        originalToolCall,
        value.result.executedArgs,
        Boolean(value.result.error),
      );
      const toolResult = (value.result.error
        ? { error: value.result.error.message }
        : value.result.result) as InferToolOutputsUnion<TTools>;
      this.broadcastToolResult(
        value.toolCall.id,
        toolResult,
        value.preliminaryResultsForCall.length > 0 ? value.preliminaryResultsForCall : undefined
      );

      if (!value.result.error) {
        succeededToolCalls.push(value.toolCall);
      }

      const wireOutput = getToolResultWireOutput(value.result);
      const executedOutput: FunctionCallOutputItem = {
        type: 'function_call_output' as const,
        id: `output_${value.toolCall.id}`,
        callId: value.toolCall.id,
        output: value.result.error
          ? JSON.stringify({ error: value.result.error.message })
          : (wireOutput === undefined ? 'null' : JSON.stringify(wireOutput)),
      };
      toolResults.push(executedOutput);
      this.turnBroadcaster?.push({
        type: 'tool.call_output' as const,
        output: executedOutput,
        timestamp: Date.now(),
      } satisfies ToolCallOutputEvent);
    }

    return { toolResults, succeededToolCalls };
  }

  /**
   * Resolve async functions for the current turn.
   * Updates the resolved request with turn-specific parameter values.
   *
   * @param turnContext - The turn context for parameter resolution
   */
  private async resolveAsyncFunctionsForTurn(turnContext: TurnContext): Promise<void> {
    if (hasAsyncFunctions(this.options.request)) {
      const resolved = await resolveAsyncFunctions(this.options.request, turnContext);
      const preservedInput = this.resolvedRequest?.input;
      const preservedStream = this.resolvedRequest?.stream;
      this.resolvedRequest = {
        ...resolved,
        ...this.nextTurnParamOverrides,
        stream: preservedStream ?? true,
        ...(preservedInput !== undefined && { input: preservedInput }),
      };
      if (this.consumedForcedToolChoice) {
        this.consumeForcedToolChoiceIfNeeded(this.resolvedRequest);
      }
    }
  }

  private async applyNextTurnParams(toolCalls: ParsedToolCall<Tool>[]): Promise<void> {
    if (!this.options.tools || toolCalls.length === 0 || !this.resolvedRequest) {
      return;
    }

    const computedParams = await executeNextTurnParamsFunctions(
      toolCalls,
      this.options.tools,
      this.resolvedRequest
    );

    if (Object.keys(computedParams).length > 0) {
      for (const [key, value] of Object.entries(computedParams)) {
        if (key !== 'input') {
          this.nextTurnParamOverrides[key] = value === null ? undefined : value;
        }
      }
      this.resolvedRequest = applyNextTurnParamsToRequest(
        this.resolvedRequest,
        computedParams
      );
    }
  }

  /**
   * Make a follow-up API request with tool results.
   * Uses streaming and pipes events through the turn broadcaster when available.
   */
  private async makeFollowupRequest(
    currentResponse: OpenResponsesResult,
    toolResults: FunctionCallOutputItem[],
    turnNumber: number
  ): Promise<OpenResponsesResult> {
    const originalInput = this.resolvedRequest?.input;
    const normalizedOriginalInput: InputsUnion1[] =
      Array.isArray(originalInput)
        ? originalInput
        : originalInput
          ? [{ role: 'user', content: originalInput }]
          : [];

    const newInput: InputsUnion = [
      ...normalizedOriginalInput,
      ...((Array.isArray(currentResponse.output)
        ? currentResponse.output
        : [currentResponse.output]) as InputsUnion1[]),
      ...toolResults,
    ];

    if (!this.resolvedRequest) {
      throw new Error(en.requestNotInitialized);
    }

    // Update resolvedRequest.input with accumulated conversation for next turn
    this.resolvedRequest = {
      ...this.resolvedRequest,
      input: newInput,
    };
    this.consumeForcedToolChoiceIfNeeded(this.resolvedRequest);

    const newRequest: ResponsesRequest = {
      ...this.resolvedRequest,
      stream: true,
    };

    const newResult = await responsesSend(
      this.options.client,
      { responsesRequest: newRequest },
      this.getRequestOptions(),
    );

    if (!newResult.ok) {
      throw newResult.error;
    }

    const value = newResult.value;
    if (isEventStream(value)) {
      const followUpStream = new ReusableReadableStream(value);
      this.activeFollowUpStream = followUpStream;
      try {
        if (this.turnBroadcaster) {
          return await this.pipeAndConsumeStream(followUpStream, turnNumber);
        }

        return await consumeStreamForCompletion(followUpStream);
      } finally {
        if (this.activeFollowUpStream === followUpStream) {
          this.activeFollowUpStream = null;
        }
      }
    } else if (this.isNonStreamingResponse(value)) {
      if (this.turnBroadcaster) {
        this.turnBroadcaster.push({
          type: 'turn.start',
          turnNumber,
          timestamp: Date.now(),
        } satisfies TurnStartEvent);
        for (const event of synthesizeStreamEventsFromResponse(value)) {
          this.turnBroadcaster.push(event);
        }
        this.turnBroadcaster.push({
          type: 'turn.end',
          turnNumber,
          timestamp: Date.now(),
        } satisfies TurnEndEvent);
      }
      return value;
    } else {
      throw new Error(en.unexpectedResponseTypeFromApi);
    }
  }

  /**
   * Validate the final response has required fields.
   *
   * @param response - The response to validate
   * @throws Error if response is missing required fields or has invalid output
   */
  private validateFinalResponse(
    response: OpenResponsesResult
  ): void {
    if (!response?.id || !response?.output) {
      throw new Error(en.invalidFinalResponseMissingRequiredFields);
    }
    if (!Array.isArray(response.output) || response.output.length === 0) {
      throw new Error(en.invalidFinalResponseEmptyOrInvalidOutput);
    }
  }

  /**
   * Resolve async functions in the request for a given turn context.
   * Extracts non-function fields and resolves any async parameter functions.
   *
   * @param context - The turn context for parameter resolution
   * @returns The resolved request without async functions
   */
  private async resolveRequestForContext(context: TurnContext): Promise<ResolvedCallModelInput> {
    if (hasAsyncFunctions(this.options.request)) {
      return resolveAsyncFunctions(this.options.request, context);
    }
    // Already resolved, extract non-function fields
    // Filter out stopWhen and state-related fields that aren't part of the API request
    const { stopWhen: _, state: _s, requireApproval: _r, approveToolCalls: _a, rejectToolCalls: _rj, toolOutputs: _to, context: _c, toolTimeoutMs: _tt, hooks: _h, doomLoop: _dl, ...rest } = this.options.request as Record<string, unknown>;
    return rest as ResolvedCallModelInput;
  }

  /**
   * Safely persist state with error handling.
   * Wraps state save operations to ensure failures are properly reported.
   *
   * @param updates - Optional partial state updates to apply before saving
   * @throws Error if state persistence fails
   */
  private async saveStateSafely(
    updates?: Partial<Omit<ConversationState<TTools>, 'id' | 'createdAt' | 'updatedAt'>>
  ): Promise<void> {
    if (!this.stateAccessor || !this.currentState) return;

    if (updates) {
      this.currentState = updateState(this.currentState, updates);
    }

    try {
      await this.stateAccessor.save(this.currentState);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(en.failedToPersistConversationState(message));
    }
  }

  /**
   * Remove optional properties from state when they should be cleared.
   * Uses delete to properly remove optional properties rather than setting undefined.
   *
   * @param props - Array of property names to remove from current state
   */
  private clearOptionalStateProperties(
    props: Array<'pendingToolCalls' | 'pendingToolOutputs' | 'unsentToolResults' | 'interruptedBy' | 'partialResponse'>
  ): void {
    if (!this.currentState) return;
    for (const prop of props) {
      delete this.currentState[prop];
    }
  }

  // =========================================================================
  // Core Methods
  // =========================================================================

  /**
   * Initialize the stream if not already started
   * This is idempotent - multiple calls will return the same promise
   */
  private initStream(): Promise<void> {
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = (async () => {
      // Load or create state if accessor provided
      if (this.stateAccessor) {
        const loadedState = await this.stateAccessor.load();
        if (loadedState) {
          this.currentState = loadedState;

          // Check if we're resuming from awaiting_approval with decisions
          if (loadedState.status === 'awaiting_approval' &&
              (this.approvedToolCalls.length > 0 || this.rejectedToolCallsMap.size > 0)) {
            if (this.options.context !== undefined) {
              const approvalContext = this.createTurnContext(0);
              const resolvedCtx = await resolveContext(this.options.context, approvalContext);
              this.contextStore = new ToolContextStore(resolvedCtx);
            }

            this.isResumingFromApproval = true;
            await this.processApprovalDecisions();
            return;
          }

          if (loadedState.status === 'awaiting_tool_output' && this.providedToolOutputs) {
            if (this.options.context !== undefined) {
              const resumeContext = this.createTurnContext(0);
              const resolvedCtx = await resolveContext(this.options.context, resumeContext);
              this.contextStore = new ToolContextStore(resolvedCtx);
            }

            this.isResumingFromToolOutputs = true;
            await this.processToolOutputs();
            return;
          }

          // Check for interruption flag and handle
          if (loadedState.interruptedBy) {
            // Clear interruption flag and continue from saved state
            this.currentState = updateState(loadedState, { status: 'in_progress' });
            this.clearOptionalStateProperties(['interruptedBy']);
            await this.saveStateSafely();
          }
        } else {
          this.currentState = createInitialState<TTools>();
        }

        // Update status to in_progress
        await this.saveStateSafely({ status: 'in_progress' });
      }

      // Resolve async functions before initial request
      // Build initial turn context (turn 0 for initial request)
      const initialContext = this.createTurnContext(0);

      if (this.options.context !== undefined) {
        const resolvedCtx = await resolveContext(this.options.context, initialContext);
        this.contextStore = new ToolContextStore(resolvedCtx);
      }

      // Resolve any async functions first
      let baseRequest = await this.resolveRequestForContext(initialContext);
      if (this.options.hooks && baseRequest.input !== undefined) {
        const promptDecision = await this.options.hooks.emitUserPromptSubmit(
          baseRequest.input,
          this.abortController.signal,
        );
        if (promptDecision.action === 'deny') {
          throw new Error(promptDecision.reason ?? en.rejectedByUser);
        }
        if (promptDecision.action === 'modify') {
          baseRequest = { ...baseRequest, input: promptDecision.input as ResponsesRequest['input'] };
        }
      }

      // If we have state with existing messages, use those as input
      if (this.currentState && this.currentState.messages &&
          Array.isArray(this.currentState.messages) && this.currentState.messages.length > 0) {
        // Append new input to existing messages
        const newInput = baseRequest.input;
        if (newInput) {
          const inputArray = Array.isArray(newInput) ? newInput : [newInput];
          baseRequest = {
            ...baseRequest,
            input: appendToMessages(this.currentState.messages, inputArray as InputsUnion1[]),
          };
        } else {
          baseRequest = {
            ...baseRequest,
            input: this.currentState.messages,
          };
        }
      }

      // Store resolved request with stream mode
      this.resolvedRequest = {
        ...baseRequest,
        stream: true as const,
      };

      // Force stream mode for initial request
      const request = this.resolvedRequest;

      // Make the API request
      const apiResult = await responsesSend(
        this.options.client,
        { responsesRequest: request },
        this.getRequestOptions(),
      );

      if (!apiResult.ok) {
        throw apiResult.error;
      }

      // Handle both streaming and non-streaming responses
      // The API may return a non-streaming response even when stream: true is requested
      if (isEventStream(apiResult.value)) {
        this.reusableStream = new ReusableReadableStream(apiResult.value);
      } else if (this.isNonStreamingResponse(apiResult.value)) {
        // API returned a complete response directly - use it as the final response
        this.finalResponse = apiResult.value;
      } else {
        throw new Error(en.unexpectedResponseTypeFromApi);
      }
    })();

    return this.initPromise;
  }

  /**
   * Process approval/rejection decisions and resume execution
   */
  private async processApprovalDecisions(): Promise<void> {
    if (!this.currentState || !this.stateAccessor) {
      throw new Error(en.cannotProcessApprovalDecisionsWithoutState);
    }

    const pendingCalls = this.currentState.pendingToolCalls ?? [];
    const deferredManualCalls = [...(this.currentState.pendingToolOutputs ?? [])];
    const unsentResults = [...(this.currentState.unsentToolResults ?? [])];
    const processedCalls: ParsedToolCall<Tool>[] = [];
    const succeededCalls: ParsedToolCall<Tool>[] = [];

    const turnContext = this.createTurnContext(this.allToolExecutionRounds.length + 1);
    await this.options.onTurnStart?.(turnContext);
    await this.refreshDynamicContext(turnContext);

    for (const callId of this.approvedToolCalls) {
      const toolCall = pendingCalls.find(tc => tc.id === callId);
      if (!toolCall) continue;
      processedCalls.push(toolCall as ParsedToolCall<Tool>);

      const tool = this.options.tools?.find(t => t.function.name === toolCall.name);
      if (!tool) {
        const msg = en.toolNotFoundOrNotExecutable;
        this.broadcastToolResult(callId, { error: msg } as InferToolOutputsUnion<TTools>);
        unsentResults.push(createRejectedResult(callId, String(toolCall.name), msg));
        continue;
      }
      if (!hasExecuteFunction(tool)) {
        deferredManualCalls.push(toolCall);
        continue;
      }

      if (typeof toolCall.arguments === 'string') {
        const msg = this.formatMalformedArgsError(String(toolCall.name), toolCall.arguments);
        this.broadcastToolResult(callId, { error: msg } as InferToolOutputsUnion<TTools>);
        unsentResults.push(createRejectedResult(callId, String(toolCall.name), msg));
        continue;
      }

      const preliminaryResultsForCall: InferToolEventsUnion<TTools>[] = [];
      const onPreliminaryResult = this.buildPreliminaryHandler(preliminaryResultsForCall);
      const result = await executeTool(
        tool,
        toolCall as ParsedToolCall<Tool>,
        turnContext,
        onPreliminaryResult,
        this.contextStore ?? undefined,
        this.options.sharedContextSchema,
        this.options.toolTimeoutMs,
        this.options.hooks,
      );
      this.recordDoomLoopCall(
        toolCall as ParsedToolCall<Tool>,
        result.executedArgs,
        Boolean(result.error),
      );

      if (result.error) {
        this.broadcastToolResult(
          callId,
          { error: result.error.message } as InferToolOutputsUnion<TTools>,
          preliminaryResultsForCall.length > 0 ? preliminaryResultsForCall : undefined,
        );
        unsentResults.push(createRejectedResult(callId, String(toolCall.name), result.error.message));
      } else {
        succeededCalls.push(toolCall as ParsedToolCall<Tool>);
        this.broadcastToolResult(
          callId,
          result.result as InferToolOutputsUnion<TTools>,
          preliminaryResultsForCall.length > 0 ? preliminaryResultsForCall : undefined,
        );
        const wireOutput = getToolResultWireOutput(result);
        unsentResults.push(
          createUnsentResult(
            callId,
            String(toolCall.name),
            wireOutput === undefined ? null : wireOutput,
          ),
        );
      }
      const wireOutput = getToolResultWireOutput(result);
      const outputItem: FunctionCallOutputItem = {
        type: 'function_call_output' as const,
        id: `output_${callId}`,
        callId,
        output: result.error
          ? JSON.stringify({ error: result.error.message })
          : (wireOutput === undefined ? 'null' : JSON.stringify(wireOutput)),
      };
      this.emitCallOutputEvent(outputItem);
    }

    for (const [callId, reason] of this.rejectedToolCallsMap.entries()) {
      const toolCall = pendingCalls.find(tc => tc.id === callId);
      if (!toolCall) continue;
      processedCalls.push(toolCall as ParsedToolCall<Tool>);

      this.broadcastToolResult(callId, { error: reason } as InferToolOutputsUnion<TTools>);
      unsentResults.push(createRejectedResult(callId, String(toolCall.name), reason));
      this.emitCallOutputEvent({
        type: 'function_call_output' as const,
        id: `output_${callId}`,
        callId,
        output: JSON.stringify({ error: reason }),
      });
    }

    const processedIds = new Set([...this.approvedToolCalls, ...this.rejectedToolCallsMap.keys()]);
    const remainingPending = pendingCalls.filter(tc => !processedIds.has(tc.id));

    if (remainingPending.length === 0 && deferredManualCalls.length > 0) {
      const stateUpdates: Partial<Omit<ConversationState<TTools>, 'id' | 'createdAt' | 'updatedAt'>> = {
        status: 'awaiting_tool_output',
        pendingToolCalls: deferredManualCalls,
      };
      if (unsentResults.length > 0) {
        stateUpdates.unsentToolResults = unsentResults as UnsentToolResult<TTools>[];
      }
      await this.saveStateSafely(stateUpdates);
      const propsToClear: Array<'pendingToolOutputs' | 'unsentToolResults'> = ['pendingToolOutputs'];
      if (unsentResults.length === 0) propsToClear.push('unsentToolResults');
      this.clearOptionalStateProperties(propsToClear);
      await this.saveStateSafely();
      return;
    }

    const stateUpdates: Partial<Omit<ConversationState<TTools>, 'id' | 'createdAt' | 'updatedAt'>> = {
      status: remainingPending.length > 0 ? 'awaiting_approval' : 'in_progress',
    };
    if (remainingPending.length > 0) {
      stateUpdates.pendingToolCalls = remainingPending;
      if (deferredManualCalls.length > 0) {
        stateUpdates.pendingToolOutputs = deferredManualCalls;
      }
    }
    if (unsentResults.length > 0) {
      stateUpdates.unsentToolResults = unsentResults as UnsentToolResult<TTools>[];
    }
    await this.saveStateSafely(stateUpdates);

    const propsToClear: Array<'pendingToolCalls' | 'pendingToolOutputs' | 'unsentToolResults'> = [];
    if (remainingPending.length === 0) {
      propsToClear.push('pendingToolCalls', 'pendingToolOutputs');
    } else if (deferredManualCalls.length === 0) {
      propsToClear.push('pendingToolOutputs');
    }
    if (unsentResults.length === 0) propsToClear.push('unsentToolResults');
    if (propsToClear.length > 0) {
      this.clearOptionalStateProperties(propsToClear);
      await this.saveStateSafely();
    }

    if (remainingPending.length > 0) {
      return;
    }

    await this.continueWithUnsentResults(processedCalls, succeededCalls, turnContext);
  }

  private async processToolOutputs(): Promise<void> {
    if (!this.currentState || !this.stateAccessor || !this.providedToolOutputs) {
      throw new Error(en.cannotProcessApprovalDecisionsWithoutState);
    }

    const pendingCalls = this.currentState.pendingToolCalls ?? [];
    const unsentResults = [...(this.currentState.unsentToolResults ?? [])];
    const processedCalls: ParsedToolCall<Tool>[] = [];
    const succeededCalls: ParsedToolCall<Tool>[] = [];
    const processedIds = new Set<string>();

    const turnContext = this.createTurnContext(this.allToolExecutionRounds.length + 1);
    await this.options.onTurnStart?.(turnContext);
    await this.refreshDynamicContext(turnContext);

    for (const [callId, rawOutput] of Object.entries(this.providedToolOutputs)) {
      const toolCall = pendingCalls.find((tc) => tc.id === callId);
      if (!toolCall) continue;
      processedIds.add(callId);
      processedCalls.push(toolCall as ParsedToolCall<Tool>);

      const tool = this.options.tools?.find((t) => t.function.name === toolCall.name);
      let validatedOutput: unknown = rawOutput;
      let modelOutput: unknown = rawOutput;
      let validationError: string | undefined;

      if (tool?.function.outputSchema) {
        const validation = z4.safeParse(tool.function.outputSchema, rawOutput);
        if (!validation.success) {
          validationError = en.toolValidationError(
            String(toolCall.name),
            JSON.stringify(
              validation.error.issues.map((issue) => ({
                path: issue.path.join('.'),
                message: issue.message,
              })),
              null,
              2,
            ),
          );
        } else {
          validatedOutput = validation.data;
          modelOutput = validation.data;
        }
      }

      if (!validationError && tool && typeof tool.function.toModelOutput === 'function') {
        if (typeof toolCall.arguments === 'string') {
          validationError = this.formatMalformedArgsError(String(toolCall.name), toolCall.arguments);
        } else {
          try {
            const parsedInput = validateToolInput(tool.function.inputSchema, toolCall.arguments);
            modelOutput = await resolveModelOutput(tool, parsedInput, validatedOutput);
          } catch (error) {
            validationError = error instanceof Error ? error.message : String(error);
          }
        }
      }

      if (validationError) {
        this.broadcastToolResult(callId, { error: validationError } as InferToolOutputsUnion<TTools>);
        unsentResults.push(createRejectedResult(callId, String(toolCall.name), validationError));
        this.emitCallOutputEvent({
          type: 'function_call_output' as const,
          id: `output_${callId}`,
          callId,
          output: JSON.stringify({ error: validationError }),
        });
        continue;
      }

      succeededCalls.push(toolCall as ParsedToolCall<Tool>);
      this.broadcastToolResult(callId, validatedOutput as InferToolOutputsUnion<TTools>);
      unsentResults.push(
        createUnsentResult(
          callId,
          String(toolCall.name),
          modelOutput === undefined ? null : modelOutput,
        ),
      );
      this.emitCallOutputEvent({
        type: 'function_call_output' as const,
        id: `output_${callId}`,
        callId,
        output: modelOutput === undefined ? 'null' : JSON.stringify(modelOutput),
      });
    }

    const remainingPending = pendingCalls.filter((tc) => !processedIds.has(tc.id));
    const stateUpdates: Partial<Omit<ConversationState<TTools>, 'id' | 'createdAt' | 'updatedAt'>> = {
      status: remainingPending.length > 0 ? 'awaiting_tool_output' : 'in_progress',
    };
    if (remainingPending.length > 0) {
      stateUpdates.pendingToolCalls = remainingPending;
    }
    if (unsentResults.length > 0) {
      stateUpdates.unsentToolResults = unsentResults as UnsentToolResult<TTools>[];
    }
    await this.saveStateSafely(stateUpdates);

    const propsToClear: Array<'pendingToolCalls' | 'unsentToolResults'> = [];
    if (remainingPending.length === 0) propsToClear.push('pendingToolCalls');
    if (unsentResults.length === 0) propsToClear.push('unsentToolResults');
    if (propsToClear.length > 0) {
      this.clearOptionalStateProperties(propsToClear);
      await this.saveStateSafely();
    }

    if (remainingPending.length > 0) {
      return;
    }

    await this.continueWithUnsentResults(processedCalls, succeededCalls, turnContext);
  }

  private async continueWithUnsentResults(
    processedCalls: ParsedToolCall<Tool>[] = [],
    succeededCalls: ParsedToolCall<Tool>[] = processedCalls,
    turnContext: TurnContext = this.createTurnContext(this.allToolExecutionRounds.length + 1),
  ): Promise<void> {
    if (!this.currentState || !this.stateAccessor) return;

    const unsentResults = this.currentState.unsentToolResults ?? [];
    if (unsentResults.length === 0) return;

    const toolOutputs = unsentResultsToAPIFormat(unsentResults);

    const currentMessages = this.currentState.messages;
    const newInput = appendToMessages(currentMessages, toolOutputs);

    this.currentState = updateState(this.currentState, {
      messages: newInput,
    });
    this.clearOptionalStateProperties(['unsentToolResults']);
    await this.saveStateSafely();

    const baseRequest = await this.resolveRequestForContext(turnContext);

    const request: ResponsesRequest = {
      ...baseRequest,
      input: newInput,
      stream: true,
    };

    this.resolvedRequest = request;
    this.consumeForcedToolChoiceIfNeeded(this.resolvedRequest);

    if (succeededCalls.length > 0) {
      await this.applyNextTurnParams(succeededCalls);
    }

    if (this.doomLoopStopped) {
      this.finalResponse = {
        id: this.currentState.previousResponseId ?? this.currentState.id,
        object: 'response',
        createdAt: Math.floor(this.currentState.updatedAt / 1000),
        model: this.resolvedRequest.model ?? '',
        output: [],
        outputText: this.currentState.partialResponse?.text ?? '',
        status: 'completed',
      } as unknown as OpenResponsesResult;
      await this.markStateComplete();
      return;
    }

    const requestToSend: ResponsesRequest = {
      ...this.resolvedRequest,
      stream: true,
    };
    this.resolvedRequest = requestToSend;

    const syntheticPrevResponse: OpenResponsesResult = {
      id: this.currentState.previousResponseId ?? this.currentState.id,
      object: 'response',
      createdAt: Math.floor(this.currentState.updatedAt / 1000),
      model: requestToSend.model ?? '',
      output: [],
      outputText: this.currentState.partialResponse?.text ?? '',
      status: 'completed',
    } as unknown as OpenResponsesResult;

    this.allToolExecutionRounds.push({
      round: this.allToolExecutionRounds.length,
      toolCalls: processedCalls,
      response: syntheticPrevResponse,
      toolResults: toolOutputs,
    });

    const apiResult = await responsesSend(
      this.options.client,
      { responsesRequest: requestToSend },
      this.getRequestOptions(),
    );

    if (!apiResult.ok) {
      throw apiResult.error;
    }

    if (isEventStream(apiResult.value)) {
      this.reusableStream = new ReusableReadableStream(apiResult.value);
    } else if (this.isNonStreamingResponse(apiResult.value)) {
      this.finalResponse = apiResult.value;
    } else {
      throw new Error(en.unexpectedResponseTypeFromApi);
    }
  }

  /**
   * Execute tools automatically if they are provided and have execute functions
   * This is idempotent - multiple calls will return the same promise
   */
  private async executeToolsIfNeeded(): Promise<void> {
    if (this.toolExecutionPromise) {
      return this.toolExecutionPromise;
    }

    this.toolExecutionPromise = (async () => {
      try {
        await this.initStream();

        if (
          (this.isResumingFromApproval || this.isResumingFromToolOutputs) &&
          (this.currentState?.status === 'awaiting_approval' ||
            this.currentState?.status === 'awaiting_tool_output' ||
            (this.doomLoopStopped && this.finalResponse))
        ) {
          return;
        }

        let currentResponse = await this.getInitialResponse();
        await this.emitPostModelCallSafely(
          this.allToolExecutionRounds.length,
          currentResponse,
        );

        if (this.isResumingFromApproval || this.isResumingFromToolOutputs) {
          await this.options.onTurnEnd?.(
            this.createTurnContext(this.allToolExecutionRounds.length),
            currentResponse,
          );
        }

        const hasToolCalls = currentResponse.output.some(
          (item) => hasTypeProperty(item) && item.type === 'function_call'
        );

        await this.saveResponseToState(
          currentResponse,
          currentResponse.status !== 'completed' && hasToolCalls,
        );

        if (
          !this.options.tools?.length ||
          !hasToolCalls ||
          currentResponse.status !== 'completed'
        ) {
          this.finalResponse = currentResponse;
          await this.markStateComplete();
          return;
        }

        const toolCalls = extractToolCallsFromResponse(currentResponse);

        if (await this.handleApprovalCheck(toolCalls, 0, currentResponse)) {
          return;
        }

        if (await this.handleManualToolCheck(toolCalls, 0, currentResponse)) {
          return;
        }

        if (!this.hasExecutableToolCalls(toolCalls)) {
          this.finalResponse = currentResponse;
          await this.markStateComplete();
          return;
        }

        let currentRound = this.allToolExecutionRounds.length;

        while (true) {
          if (this.abortController.signal.aborted) {
            this.finalResponse = currentResponse;
            return;
          }

          if (currentResponse.status !== 'completed') {
            break;
          }

          if (await this.checkForInterruption(currentResponse)) {
            return;
          }

          if (await this.shouldStopExecution()) {
            break;
          }

          const currentToolCalls = extractToolCallsFromResponse(currentResponse);
          if (currentToolCalls.length === 0) {
            break;
          }

          if (await this.handleApprovalCheck(currentToolCalls, currentRound + 1, currentResponse)) {
            return;
          }

          if (await this.handleManualToolCheck(currentToolCalls, currentRound + 1, currentResponse)) {
            return;
          }

          if (!this.hasExecutableToolCalls(currentToolCalls)) {
            break;
          }

          const turnNumber = currentRound + 1;
          const turnContext = this.createTurnContext(turnNumber);

          await this.options.onTurnStart?.(turnContext);
          await this.refreshDynamicContext(turnContext);
          await this.resolveAsyncFunctionsForTurn(turnContext);

          const { toolResults, succeededToolCalls } = await this.executeToolRound(
            currentToolCalls,
            turnContext,
          );

          this.allToolExecutionRounds.push({
            round: currentRound,
            toolCalls: currentToolCalls,
            response: currentResponse,
            toolResults,
          });

          await this.saveToolResultsToState(toolResults);
          await this.applyNextTurnParams(succeededToolCalls);

          if (this.doomLoopStopped) {
            await this.options.onTurnEnd?.(turnContext, currentResponse);
            break;
          }

          currentResponse = await this.makeFollowupRequest(currentResponse, toolResults, turnNumber);
          await this.emitPostModelCallSafely(turnNumber, currentResponse);

          await this.options.onTurnEnd?.(turnContext, currentResponse);
          const followupHasToolCalls = currentResponse.output.some(
            (item) => hasTypeProperty(item) && item.type === 'function_call',
          );
          await this.saveResponseToState(
            currentResponse,
            currentResponse.status !== 'completed' && followupHasToolCalls,
          );

          currentRound++;
        }

        // Validate and finalize
        this.validateFinalResponse(currentResponse);
        this.finalResponse = currentResponse;
        await this.markStateComplete();
      } finally {
        this.cleanupCallerAbort();
      }
    })();

    return this.toolExecutionPromise;
  }

  /**
   * Internal helper to get the text after tool execution
   */
  private async getTextInternal(): Promise<string> {
    await this.executeToolsIfNeeded();

    if (!this.finalResponse) {
      if (
        this.currentState?.status === 'awaiting_approval' ||
        this.currentState?.status === 'awaiting_tool_output'
      ) {
        return this.currentState.partialResponse?.text ?? '';
      }
      throw new Error(en.responseNotAvailable);
    }

    return extractTextFromResponse(this.finalResponse);
  }

  getText(): Promise<string> {
    if (this.textPromise) {
      return this.textPromise;
    }

    this.textPromise = this.getTextInternal();
    return this.textPromise;
  }

  async getResponse(): Promise<OpenResponsesResult> {
    await this.executeToolsIfNeeded();

    if (!this.finalResponse) {
      if (
        this.currentState?.status === 'awaiting_approval' ||
        this.currentState?.status === 'awaiting_tool_output'
      ) {
        return {
          id: this.currentState.previousResponseId ?? this.currentState.id,
          object: 'response',
          createdAt: Math.floor(this.currentState.updatedAt / 1000),
          model: this.resolvedRequest?.model ?? '',
          output: [],
          outputText: this.currentState.partialResponse?.text ?? '',
          status: 'incomplete',
        } as unknown as OpenResponsesResult;
      }
      throw new Error(en.responseNotAvailable);
    }

    return this.finalResponse;
  }

  getFullResponsesStream(): AsyncIterableIterator<ResponseStreamEvent<InferToolEventsUnion<TTools>, InferToolOutputsUnion<TTools>>> {
    return async function* (this: ModelResult<TTools>) {
      if (this.options.tools?.length) {
        this.ensureTurnBroadcaster();
      }
      try {
        await this.initStream();

        const pausedWithoutStream =
          !this.reusableStream &&
          !this.finalResponse &&
          (this.currentState?.status === 'awaiting_approval' ||
            this.currentState?.status === 'awaiting_tool_output');

        if (!this.reusableStream && !this.finalResponse && !pausedWithoutStream) {
          throw new Error(en.streamNotInitialized);
        }

        if (!this.options.tools?.length) {
          if (pausedWithoutStream) {
            return;
          }
          if (this.reusableStream) {
            const consumer = this.reusableStream.createConsumer();
            for await (const event of consumer) {
              yield event;
            }
          } else if (this.finalResponse) {
            for (const event of synthesizeStreamEventsFromResponse(this.finalResponse)) {
              yield event;
            }
          }
          await this.emitToollessPostModelCall();
          return;
        }
      } finally {
        if (!this.options.tools?.length) {
          this.cleanupCallerAbort();
        }
      }

      const { consumer, executionPromise } = this.startTurnBroadcasterExecution();

      for await (const event of consumer) {
        yield event;
      }

      await executionPromise;
    }.call(this);
  }

  getTextStream(): AsyncIterableIterator<string> {
    return async function* (this: ModelResult<TTools>) {
      if (this.options.tools?.length) {
        this.ensureTurnBroadcaster();
      }
      try {
        await this.initStream();

        const pausedWithoutStream =
          !this.reusableStream &&
          !this.finalResponse &&
          (this.currentState?.status === 'awaiting_approval' ||
            this.currentState?.status === 'awaiting_tool_output');

        if (!this.reusableStream && !this.finalResponse && !pausedWithoutStream) {
          throw new Error(en.streamNotInitialized);
        }

        if (!this.options.tools?.length) {
          if (pausedWithoutStream) {
            return;
          }
          if (this.reusableStream) {
            yield* extractTextDeltas(this.reusableStream);
          } else if (this.finalResponse) {
            const text = extractTextFromResponse(this.finalResponse);
            if (text) {
              yield text;
            }
          }
          await this.emitToollessPostModelCall();
          return;
        }
      } finally {
        if (!this.options.tools?.length) {
          this.cleanupCallerAbort();
        }
      }

      const { consumer, executionPromise } = this.startTurnBroadcasterExecution();

      for await (const event of consumer) {
        if (isOutputTextDeltaEvent(event as StreamEvents)) {
          yield (event as TextDeltaEvent).delta;
        }
      }

      await executionPromise;
    }.call(this);
  }

  getItemsStream(): AsyncIterableIterator<StreamableOutputItem> {
    return async function* (this: ModelResult<TTools>) {
      if (this.options.tools?.length) {
        this.ensureTurnBroadcaster();
      }
      try {
        await this.initStream();

        const pausedWithoutStream =
          !this.reusableStream &&
          !this.finalResponse &&
          (this.currentState?.status === 'awaiting_approval' ||
            this.currentState?.status === 'awaiting_tool_output');

        if (!this.reusableStream && !this.finalResponse && !pausedWithoutStream) {
          throw new Error(en.streamNotInitialized);
        }

        if (!this.options.tools?.length) {
          if (pausedWithoutStream) {
            return;
          }
          if (this.reusableStream) {
            yield* buildItemsStream(this.reusableStream);
          } else if (this.finalResponse) {
            for (const item of this.finalResponse.output) {
              yield item as StreamableOutputItem;
            }
          }
          await this.emitToollessPostModelCall();
          return;
        }
      } finally {
        if (!this.options.tools?.length) {
          this.cleanupCallerAbort();
        }
      }

      const { consumer, executionPromise } = this.startTurnBroadcasterExecution();
      const itemsInProgress = new Map<string, ItemInProgress>();

      for await (const event of consumer) {
        if (isToolCallOutputEvent(event)) {
          yield event.output;
          continue;
        }

        if ('type' in event && streamTerminationEvents.has(event.type)) {
          itemsInProgress.clear();
        }

        if ('type' in event && event.type in itemsStreamHandlers) {
          const handler = itemsStreamHandlers[event.type];
          if (handler) {
            const result = handler(
              event as StreamEvents,
              itemsInProgress,
            );
            if (result) {
              yield result;
            }
          }
        }
      }

      await executionPromise;
    }.call(this);
  }

  getNewMessagesStream(): AsyncIterableIterator<
    OutputMessage | FunctionCallOutputItem | OutputFunctionCallItem
  > {
    return async function* (this: ModelResult<TTools>) {
      try {
        await this.initStream();

        if (!this.reusableStream && !this.finalResponse) {
          if (
            this.currentState?.status === 'awaiting_approval' ||
            this.currentState?.status === 'awaiting_tool_output'
          ) {
            return;
          }
          throw new Error(en.streamNotInitialized);
        }

        if (!this.options.tools?.length) {
          if (this.reusableStream) {
            yield* buildResponsesMessageStream(this.reusableStream);
          } else if (this.finalResponse) {
            for (const item of this.finalResponse.output) {
              if (isOutputMessage(item)) {
                yield item;
              }
            }
          }
          await this.emitToollessPostModelCall();
          return;
        }
      } finally {
        if (!this.options.tools?.length) {
          this.cleanupCallerAbort();
        }
      }
      let yieldedInitialMessage = false;
      if (this.reusableStream) {
        yield* buildResponsesMessageStream(this.reusableStream);
        yieldedInitialMessage = true;
      }

      await this.executeToolsIfNeeded();

      for (let i = 0; i < this.allToolExecutionRounds.length; i++) {
        const round = this.allToolExecutionRounds[i]!;
        if (i > 0 || !yieldedInitialMessage) {
          for (const item of round.response.output) {
            if (isOutputMessage(item)) {
              yield item;
            }
          }
        }
        for (const item of round.response.output) {
          if (isFunctionCallItem(item)) {
            yield item;
          }
        }
        for (const toolResult of round.toolResults) {
          yield toolResult;
        }
      }

      const lastRoundResponse = this.allToolExecutionRounds[this.allToolExecutionRounds.length - 1]?.response;
      if (
        this.finalResponse &&
        this.finalResponse !== lastRoundResponse &&
        (this.allToolExecutionRounds.length > 0 || !yieldedInitialMessage)
      ) {
        const hasMessage = this.finalResponse.output.some(
          (item: unknown) => hasTypeProperty(item) && item.type === 'message',
        );
        if (hasMessage) {
          yield extractResponsesMessageFromResponse(this.finalResponse);
        }
      }
    }.call(this);
  }

  getReasoningStream(): AsyncIterableIterator<string> {
    return async function* (this: ModelResult<TTools>) {
      if (this.options.tools?.length) {
        this.ensureTurnBroadcaster();
      }
      try {
        await this.initStream();

        const pausedWithoutStream =
          !this.reusableStream &&
          !this.finalResponse &&
          (this.currentState?.status === 'awaiting_approval' ||
            this.currentState?.status === 'awaiting_tool_output');

        if (!this.reusableStream && !this.finalResponse && !pausedWithoutStream) {
          throw new Error(en.streamNotInitialized);
        }

        if (!this.options.tools?.length) {
          if (pausedWithoutStream) {
            return;
          }
          if (this.reusableStream) {
            yield* extractReasoningDeltas(this.reusableStream);
          } else if (this.finalResponse) {
            for (const item of this.finalResponse.output) {
              if (isReasoningOutputItem(item) && item.summary) {
                for (const part of item.summary) {
                  if (part.type === 'summary_text' && part.text) {
                    yield part.text;
                  }
                }
              }
            }
          }
          await this.emitToollessPostModelCall();
          return;
        }
      } finally {
        if (!this.options.tools?.length) {
          this.cleanupCallerAbort();
        }
      }

      const { consumer, executionPromise } = this.startTurnBroadcasterExecution();

      for await (const event of consumer) {
        if (isReasoningDeltaEvent(event as StreamEvents)) {
          yield (event as ReasoningDeltaEvent).delta;
        }
      }

      await executionPromise;
    }.call(this);
  }

  getToolStream(): AsyncIterableIterator<ToolStreamEvent<InferToolEventsUnion<TTools>>> {
    return async function* (this: ModelResult<TTools>) {
      if (this.options.tools?.length) {
        this.ensureTurnBroadcaster();
      }
      try {
        await this.initStream();

        const pausedWithoutStream =
          !this.reusableStream &&
          !this.finalResponse &&
          (this.currentState?.status === 'awaiting_approval' ||
            this.currentState?.status === 'awaiting_tool_output');

        if (!this.reusableStream && !this.finalResponse && !pausedWithoutStream) {
          throw new Error(en.streamNotInitialized);
        }

        if (!this.options.tools?.length) {
          if (pausedWithoutStream) {
            return;
          }
          if (this.reusableStream) {
            for await (const delta of extractToolDeltas(this.reusableStream)) {
              yield { type: 'delta' as const, content: delta };
            }
          } else if (this.finalResponse) {
            for (const item of this.finalResponse.output) {
              if (isFunctionCallItem(item) && item.arguments) {
                yield { type: 'delta' as const, content: item.arguments };
              }
            }
          }
          await this.emitToollessPostModelCall();
          return;
        }
      } finally {
        if (!this.options.tools?.length) {
          this.cleanupCallerAbort();
        }
      }

      const { consumer, executionPromise } = this.startTurnBroadcasterExecution();

      for await (const event of consumer) {
        if (event.type === 'response.function_call_arguments.delta') {
          yield { type: 'delta' as const, content: (event as { delta: string }).delta };
          continue;
        }
        if (event.type === 'tool.preliminary_result') {
          yield {
            type: 'preliminary_result' as const,
            toolCallId: (event as { toolCallId: string }).toolCallId,
            result: (event as { result: InferToolEventsUnion<TTools> }).result,
          };
        }
      }

      await executionPromise;
    }.call(this);
  }

  async getToolCalls(): Promise<ParsedToolCall<TTools[number]>[]> {
    try {
      await this.initStream();

      if (this.finalResponse) {
        if (!this.options.tools?.length) {
          await this.emitToollessPostModelCall();
        }
        return extractToolCallsFromResponse(this.finalResponse) as ParsedToolCall<TTools[number]>[];
      }

      if (!this.reusableStream) {
        if (this.currentState?.pendingToolCalls) {
          return this.currentState.pendingToolCalls;
        }
        throw new Error(en.streamNotInitialized);
      }

      const completedResponse = await consumeStreamForCompletion(this.reusableStream);
      if (!this.options.tools?.length) {
        await this.emitPostModelCallSafely(0, completedResponse);
      }
      return extractToolCallsFromResponse(completedResponse) as ParsedToolCall<TTools[number]>[];
    } finally {
      if (!this.options.tools?.length) {
        this.cleanupCallerAbort();
      }
    }
  }

  getToolCallsStream(): AsyncIterableIterator<ParsedToolCall<TTools[number]>> {
    return async function* (this: ModelResult<TTools>) {
      try {
        await this.initStream();

        if (!this.reusableStream && !this.finalResponse) {
          if (
            this.currentState?.status === 'awaiting_approval' ||
            this.currentState?.status === 'awaiting_tool_output'
          ) {
            return;
          }
          throw new Error(en.streamNotInitialized);
        }

        if (this.reusableStream) {
          yield* buildToolCallStream(this.reusableStream) as AsyncIterableIterator<ParsedToolCall<TTools[number]>>;
        } else if (this.finalResponse) {
          for (const tc of extractToolCallsFromResponse(this.finalResponse)) {
            yield tc as ParsedToolCall<TTools[number]>;
          }
        }
        if (!this.options.tools?.length) {
          await this.emitToollessPostModelCall();
        }
      } finally {
        if (!this.options.tools?.length) {
          this.cleanupCallerAbort();
        }
      }
    }.call(this);
  }

  async *getContextUpdates(): AsyncGenerator<ToolContextMapWithShared<TTools, TShared>> {
    await this.initStream();

    if (!this.contextStore) {
      return;
    }

    type Snapshot = ToolContextMapWithShared<TTools, TShared>;
    const store = this.contextStore;
    const queue: Snapshot[] = [];
    let resolve: (() => void) | null = null;
    let done = false;
    let executionError: unknown = null;
    let hasError = false;

    const unsubscribe = store.subscribe((snapshot) => {
      queue.push(snapshot as Snapshot);
      if (resolve) {
        resolve();
        resolve = null;
      }
    });

    this.executeToolsIfNeeded().then(
      () => {
        done = true;
        if (resolve) {
          resolve();
          resolve = null;
        }
      },
      (err: unknown) => {
        hasError = true;
        executionError = err;
        done = true;
        if (resolve) {
          resolve();
          resolve = null;
        }
      },
    );

    try {
      while (!done) {
        if (queue.length > 0) {
          yield queue.shift()!;
        } else {
          await new Promise<void>((r) => { resolve = r; });
        }
      }
      while (queue.length > 0) {
        yield queue.shift()!;
      }
      if (hasError) {
        throw executionError;
      }
    } finally {
      unsubscribe();
    }
  }

  async cancel(): Promise<void> {
    if (!this.abortController.signal.aborted) {
      this.abortController.abort(new DOMException(en.operationAborted, 'AbortError'));
    }
    this.cleanupCallerAbort();
    if (this.reusableStream) {
      await this.reusableStream.cancel();
    }
    if (this.activeFollowUpStream) {
      await this.activeFollowUpStream.cancel();
    }
    if (this.turnBroadcaster) {
      this.turnBroadcaster.cancel();
    }
  }

  async requiresApproval(): Promise<boolean> {
    await this.initStream();
    await this.executeToolsIfNeeded();

    if (this.currentState?.status === 'awaiting_approval') {
      return true;
    }

    return (
      this.currentState?.status !== 'awaiting_tool_output' &&
      (this.currentState?.pendingToolCalls?.length ?? 0) > 0
    );
  }

  async requiresToolOutput(): Promise<boolean> {
    await this.initStream();
    await this.executeToolsIfNeeded();

    return this.currentState?.status === 'awaiting_tool_output';
  }

  async getPendingToolCalls(): Promise<ParsedToolCall<TTools[number]>[]> {
    await this.initStream();
    await this.executeToolsIfNeeded();

    return (this.currentState?.pendingToolCalls ?? []) as ParsedToolCall<TTools[number]>[];
  }

  async getState(): Promise<ConversationState<TTools>> {
    await this.initStream();
    await this.executeToolsIfNeeded();

    if (!this.currentState) {
      throw new Error(en.stateNotInitializedMakeSureAStateaccessorWasProvided);
    }

    return this.currentState;
  }
}
