import { HTTPClient } from '../lib/http.js';
import type { SDKOptions } from '../lib/config.js';
import type { ModelResult } from '../lib/model-result.js';
import {
  isFunctionCallArgumentsDeltaEvent,
  isFunctionCallItem,
  isOutputItemAddedEvent,
  isOutputItemDoneEvent,
  isOutputTextDeltaEvent,
  isReasoningDeltaEvent,
  isResponseCompletedEvent,
  isResponseFailedEvent,
  isResponseIncompleteEvent,
} from '../lib/stream-type-guards.js';
import {
  isToolCallOutputEvent,
  isToolPreliminaryResultEvent,
  isToolResultEvent,
  isTurnEndEvent,
  isTurnStartEvent,
  type Tool,
} from '../lib/tool-types.js';
import { en } from '../locales/en.js';
import { Melara } from '../sdk/sdk.js';

export interface ScriptedResponseDescriptor {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
  rawBody?: string;
}

export type ScriptedStep =
  | Response
  | ScriptedResponseDescriptor
  | ((request: Request, index: number) => Response | Promise<Response>);

export interface CapturedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  rawBody: string;
  body: unknown;
}

export interface ScriptedMelaraOptions {
  steps?: ScriptedStep[];
  apiKey?: string;
  serverURL?: string;
  sdkOptions?: Omit<SDKOptions, 'httpClient' | 'apiKey' | 'serverURL'>;
}

export interface ScriptedMelaraHarness {
  client: Melara;
  requests: CapturedRequest[];
  remaining: () => number;
  reset: (nextSteps?: ScriptedStep[]) => void;
}

function buildResponseFromDescriptor(descriptor: ScriptedResponseDescriptor): Response {
  const headers = new Headers(descriptor.headers);
  if (descriptor.rawBody !== undefined) {
    if (!headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
    return new Response(descriptor.rawBody, {
      status: descriptor.status ?? 200,
      headers,
    });
  }
  if (!headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  return new Response(JSON.stringify(descriptor.body ?? {}), {
    status: descriptor.status ?? 200,
    headers,
  });
}

export function createScriptedMelara(
  options: ScriptedMelaraOptions = {},
): ScriptedMelaraHarness {
  let queue: ScriptedStep[] = [...(options.steps ?? [])];
  const requests: CapturedRequest[] = [];
  let callIndex = 0;

  const httpClient = new HTTPClient({
    fetcher: async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const clone = request.clone();
      const rawBody = await clone.text();
      let parsedBody: unknown;
      if (rawBody.length > 0) {
        try {
          parsedBody = JSON.parse(rawBody);
        } catch {
          parsedBody = undefined;
        }
      }
      const headers: Record<string, string> = {};
      request.headers.forEach((value, key) => {
        headers[key] = value;
      });
      requests.push({
        method: request.method,
        url: request.url,
        headers,
        rawBody,
        body: parsedBody,
      });

      const step = queue.shift();
      const index = callIndex++;
      if (!step) {
        throw new Error(en.noScriptedResponse);
      }
      if (typeof step === 'function') {
        return await step(request, index);
      }
      if (step instanceof Response) {
        return step;
      }
      return buildResponseFromDescriptor(step);
    },
  });

  const client = new Melara({
    apiKey: options.apiKey ?? 'test-key',
    serverURL: options.serverURL ?? 'https://melara.test/v1',
    retryConfig: { strategy: 'none' },
    ...options.sdkOptions,
    httpClient,
  });

  return {
    client,
    requests,
    remaining: () => queue.length,
    reset: (nextSteps?: ScriptedStep[]) => {
      requests.length = 0;
      callIndex = 0;
      if (nextSteps !== undefined) {
        queue = [...nextSteps];
      }
    },
  };
}

export function responsesTextStep(
  text: string,
  options: {
    id?: string;
    model?: string;
    reasoning?: string;
    usage?: Record<string, unknown>;
  } = {},
): ScriptedResponseDescriptor {
  const id = options.id ?? 'resp_test_1';
  const output: Array<Record<string, unknown>> = [];
  if (options.reasoning !== undefined) {
    output.push({
      type: 'reasoning',
      id: `${id}_rsn`,
      status: 'completed',
      summary: [{ type: 'summary_text', text: options.reasoning }],
    });
  }
  output.push({
    type: 'message',
    id: `${id}_msg`,
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }],
  });
  return {
    status: 200,
    body: {
      id,
      object: 'response',
      created_at: 1700000000,
      model: options.model ?? 'melara/test',
      status: 'completed',
      output,
      usage: options.usage ?? {
        input_tokens: 10,
        output_tokens: 5,
        total_tokens: 15,
      },
    },
  };
}

export function responsesToolCallsStep(
  calls: Array<{
    id?: string;
    callId: string;
    name: string;
    arguments: Record<string, unknown> | string;
  }>,
  options: {
    id?: string;
    model?: string;
    text?: string;
  } = {},
): ScriptedResponseDescriptor {
  const id = options.id ?? 'resp_tool_1';
  const output: Array<Record<string, unknown>> = [];
  if (options.text !== undefined) {
    output.push({
      type: 'message',
      id: `${id}_msg`,
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: options.text, annotations: [] }],
    });
  }
  for (const call of calls) {
    output.push({
      type: 'function_call',
      id: call.id ?? call.callId,
      call_id: call.callId,
      name: call.name,
      arguments:
        typeof call.arguments === 'string'
          ? call.arguments
          : JSON.stringify(call.arguments),
      status: 'completed',
    });
  }
  return {
    status: 200,
    body: {
      id,
      object: 'response',
      created_at: 1700000000,
      model: options.model ?? 'melara/test',
      status: 'completed',
      output,
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        total_tokens: 15,
      },
    },
  };
}

export function responsesStreamStep(
  events: Array<Record<string, unknown>>,
): ScriptedResponseDescriptor {
  const payload = events
    .map((event, index) => {
      const normalized =
        'sequence_number' in event ? event : { sequence_number: index, ...event };
      const eventHeader =
        typeof normalized['type'] === 'string' ? `event: ${normalized['type']}\n` : '';
      return `${eventHeader}data: ${JSON.stringify(normalized)}\n\n`;
    })
    .join('');
  return {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
    rawBody: payload,
  };
}

export function chatTextStep(
  text: string,
  options: {
    id?: string;
    model?: string;
    finishReason?: string;
  } = {},
): ScriptedResponseDescriptor {
  return {
    status: 200,
    body: {
      id: options.id ?? 'chat_test_1',
      object: 'chat.completion',
      created: 1700000000,
      model: options.model ?? 'melara/test',
      choices: [
        {
          index: 0,
          finish_reason: options.finishReason ?? 'stop',
          message: {
            role: 'assistant',
            content: text,
          },
        },
      ],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 5,
        total_tokens: 15,
      },
    },
  };
}

export function errorStep(
  status: number,
  code: string,
  message?: string,
  metadata?: Record<string, unknown>,
): ScriptedResponseDescriptor {
  return {
    status,
    body: {
      error: {
        code,
        message: message ?? code,
        ...(metadata ? { metadata } : {}),
      },
    },
  };
}

export function noCreditsStep(message?: string): ScriptedResponseDescriptor {
  return errorStep(402, 'no_credits', message ?? 'no_credits');
}

export function guardrailBlockedStep(
  message?: string,
): ScriptedResponseDescriptor {
  return errorStep(403, 'guardrail_blocked', message ?? 'guardrail_blocked');
}

export type UIMessageChunk =
  | { type: 'start'; messageId: string }
  | { type: 'start-step' }
  | { type: 'finish-step' }
  | { type: 'reasoning-start'; id: string }
  | { type: 'reasoning-delta'; id: string; delta: string }
  | { type: 'reasoning-end'; id: string }
  | { type: 'text-start'; id: string }
  | { type: 'text-delta'; id: string; delta: string }
  | { type: 'text-end'; id: string }
  | { type: 'tool-input-start'; toolCallId: string; toolName: string }
  | { type: 'tool-input-delta'; toolCallId: string; inputTextDelta: string }
  | { type: 'tool-input-available'; toolCallId: string; toolName: string; input: unknown }
  | { type: 'tool-output-available'; toolCallId: string; output: unknown; preliminary?: boolean }
  | { type: 'finish'; finishReason: string }
  | { type: 'error'; errorText: string };

function tryParseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export function toUIMessageStream<
  TTools extends readonly Tool[],
  TShared extends Record<string, unknown> = Record<string, never>,
>(
  result: ModelResult<TTools, TShared>,
  options: { messageId?: string } = {},
): ReadableStream<UIMessageChunk> {
  const messageId = options.messageId ?? 'msg_melara';

  let cancelled = false;
  return new ReadableStream<UIMessageChunk>({
    async start(controller) {
      const safeEnqueue = (chunk: UIMessageChunk) => {
        if (!cancelled) {
          controller.enqueue(chunk);
        }
      };
      const safeClose = () => {
        if (!cancelled) {
          controller.close();
        }
      };
      let stepOpen = false;
      let openTextId: string | null = null;
      let openReasoningId: string | null = null;
      let finishReason = 'stop';
      const itemIdToToolCallId = new Map<string, string>();
      const startedToolCalls = new Set<string>();
      const emittedToolOutputs = new Set<string>();

      const ensureStep = () => {
        if (!stepOpen) {
          safeEnqueue({ type: 'start-step' });
          stepOpen = true;
        }
      };

      const closeText = () => {
        if (openTextId !== null) {
          safeEnqueue({ type: 'text-end', id: openTextId });
          openTextId = null;
        }
      };

      const closeReasoning = () => {
        if (openReasoningId !== null) {
          safeEnqueue({ type: 'reasoning-end', id: openReasoningId });
          openReasoningId = null;
        }
      };

      safeEnqueue({ type: 'start', messageId });

      try {
        for await (const event of result.getFullResponsesStream()) {
          if (cancelled) {
            return;
          }
          if (isTurnStartEvent(event)) {
            closeReasoning();
            closeText();
            if (stepOpen) {
              safeEnqueue({ type: 'finish-step' });
              stepOpen = false;
            }
            ensureStep();
            continue;
          }

          if (isTurnEndEvent(event)) {
            closeReasoning();
            closeText();
            if (stepOpen) {
              safeEnqueue({ type: 'finish-step' });
              stepOpen = false;
            }
            continue;
          }

          if (isToolPreliminaryResultEvent(event)) {
            ensureStep();
            closeReasoning();
            closeText();
            safeEnqueue({
              type: 'tool-output-available',
              toolCallId: event.toolCallId,
              output: event.result,
              preliminary: true,
            });
            continue;
          }

          if (isToolResultEvent(event)) {
            ensureStep();
            closeReasoning();
            closeText();
            emittedToolOutputs.add(event.toolCallId);
            safeEnqueue({
              type: 'tool-output-available',
              toolCallId: event.toolCallId,
              output: event.result,
            });
            continue;
          }

          if (isToolCallOutputEvent(event)) {
            if (!emittedToolOutputs.has(event.output.callId)) {
              ensureStep();
              closeReasoning();
              closeText();
              emittedToolOutputs.add(event.output.callId);
              safeEnqueue({
                type: 'tool-output-available',
                toolCallId: event.output.callId,
                output:
                  typeof event.output.output === 'string'
                    ? tryParseJson(event.output.output)
                    : event.output.output,
              });
            }
            continue;
          }

          if (isReasoningDeltaEvent(event)) {
            ensureStep();
            closeText();
            const id = event.itemId || 'reasoning_0';
            if (openReasoningId !== id) {
              closeReasoning();
              openReasoningId = id;
              safeEnqueue({ type: 'reasoning-start', id });
            }
            safeEnqueue({ type: 'reasoning-delta', id, delta: event.delta });
            continue;
          }

          if (isOutputTextDeltaEvent(event)) {
            ensureStep();
            closeReasoning();
            const id = event.itemId || 'text_0';
            if (openTextId !== id) {
              closeText();
              openTextId = id;
              safeEnqueue({ type: 'text-start', id });
            }
            safeEnqueue({ type: 'text-delta', id, delta: event.delta });
            continue;
          }

          if (isOutputItemAddedEvent(event) && isFunctionCallItem(event.item)) {
            ensureStep();
            closeReasoning();
            closeText();
            const callId = event.item.callId;
            if (event.item.id) {
              itemIdToToolCallId.set(event.item.id, callId);
            }
            if (!startedToolCalls.has(callId)) {
              startedToolCalls.add(callId);
              safeEnqueue({
                type: 'tool-input-start',
                toolCallId: callId,
                toolName: event.item.name,
              });
            }
            continue;
          }

          if (isFunctionCallArgumentsDeltaEvent(event)) {
            ensureStep();
            const callId = itemIdToToolCallId.get(event.itemId) ?? event.itemId;
            safeEnqueue({
              type: 'tool-input-delta',
              toolCallId: callId,
              inputTextDelta: event.delta,
            });
            continue;
          }

          if (isOutputItemDoneEvent(event) && isFunctionCallItem(event.item)) {
            ensureStep();
            closeReasoning();
            closeText();
            const callId = event.item.callId;
            if (!startedToolCalls.has(callId)) {
              startedToolCalls.add(callId);
              safeEnqueue({
                type: 'tool-input-start',
                toolCallId: callId,
                toolName: event.item.name,
              });
            }
            safeEnqueue({
              type: 'tool-input-available',
              toolCallId: callId,
              toolName: event.item.name,
              input: tryParseJson(event.item.arguments),
            });
            continue;
          }

          if (isResponseCompletedEvent(event)) {
            const hasCalls = event.response.output.some((item) => isFunctionCallItem(item));
            finishReason = hasCalls ? 'tool-calls' : 'stop';
            continue;
          }

          if (isResponseIncompleteEvent(event)) {
            const reason = event.response.incompleteDetails?.reason;
            finishReason = reason === 'max_output_tokens' ? 'length' : 'other';
            continue;
          }

          if (isResponseFailedEvent(event)) {
            finishReason = 'error';
            safeEnqueue({
              type: 'error',
              errorText: event.response.error?.message ?? en.responseFailed,
            });
          }
        }

        if (cancelled) {
          return;
        }
        closeReasoning();
        closeText();
        if (stepOpen) {
          safeEnqueue({ type: 'finish-step' });
          stepOpen = false;
        }
        safeEnqueue({ type: 'finish', finishReason });
        safeClose();
      } catch (err) {
        if (cancelled) {
          return;
        }
        closeReasoning();
        closeText();
        safeEnqueue({
          type: 'error',
          errorText: err instanceof Error ? err.message : String(err),
        });
        safeClose();
      }
    },
    cancel() {
      cancelled = true;
      return result.cancel();
    },
  });
}
