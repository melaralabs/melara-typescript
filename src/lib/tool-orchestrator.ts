import { en } from "../locales/en.js";
import type { FunctionCallItem } from '../models/functioncallitem.js';
import type { InputsUnion } from '../models/inputsunion.js';
import type { OpenResponsesResult } from '../models/openresponsesresult.js';
import type { OutputFunctionCallItem } from '../models/outputfunctioncallitem.js';
import type { ResponsesRequest } from '../models/responsesrequest.js';
import type { APITool, Tool, ToolExecutionResult } from './tool-types.js';

import { extractToolCallsFromResponse, responseHasToolCalls } from './stream-transformers.js';
import { isFunctionCallItem } from './stream-type-guards.js';
import {
  assertUniqueToolNames,
  executeTool,
  findToolByName,
  getToolResultWireOutput,
} from './tool-executor.js';
import { hasExecuteFunction } from './tool-types.js';
import { buildTurnContext } from './turn-context.js';
import { executeNextTurnParamsFunctions, applyNextTurnParamsToRequest } from './next-turn-params.js';

/**
 * Options for tool execution
 */
export interface ToolExecutionOptions {
  onPreliminaryResult?: (toolCallId: string, result: unknown) => void;
  abortSignal?: AbortSignal;
  toolTimeoutMs?: number;
}

/**
 * Result of the tool execution loop
 */
export interface ToolOrchestrationResult {
  finalResponse: OpenResponsesResult;
  allResponses: OpenResponsesResult[];
  toolExecutionResults: ToolExecutionResult<Tool>[];
  conversationInput: InputsUnion;
}

/**
 * Execute tool calls and manage multi-turn conversations
 * This orchestrates the loop of: request -> tool calls -> execute -> send results -> repeat
 *
 * @param sendRequest - Function to send a request and get a response
 * @param initialInput - Starting input for the conversation
 * @param initialRequest - Full initial request with all parameters
 * @param tools - Enhanced tools with Zod schemas and execute functions
 * @param apiTools - Converted tools in API format (JSON Schema)
 * @param options - Execution options
 * @returns Result containing final response and all execution data
 */
export async function executeToolLoop(
  sendRequest: (
    input: InputsUnion,
    tools: APITool[],
  ) => Promise<OpenResponsesResult>,
  initialInput: InputsUnion,
  initialRequest: ResponsesRequest,
  tools: Tool[],
  apiTools: APITool[],
  options: ToolExecutionOptions = {},
): Promise<ToolOrchestrationResult> {
  const onPreliminaryResult = options.onPreliminaryResult;
  assertUniqueToolNames(tools);

  const allResponses: OpenResponsesResult[] = [];
  const toolExecutionResults: ToolExecutionResult<Tool>[] = [];
  let conversationInput: InputsUnion = initialInput;
  let currentRequest: ResponsesRequest = { ...initialRequest };

  let currentRound = 0;
  let currentResponse: OpenResponsesResult;

  // Initial request
  currentResponse = await sendRequest(conversationInput, apiTools);
  allResponses.push(currentResponse);

  while (
    currentResponse.status === 'completed' &&
    responseHasToolCalls(currentResponse)
  ) {
    currentRound++;

    // Extract tool calls from response
    const toolCalls = extractToolCallsFromResponse(currentResponse);

    if (toolCalls.length === 0) {
      break;
    }

    // Check if any tools have execute functions
    const hasExecutableTools = toolCalls.some((toolCall) => {
      const tool = findToolByName(tools, toolCall.name);
      return tool && hasExecuteFunction(tool);
    });

    // If no executable tools, return (manual execution mode)
    if (!hasExecutableTools) {
      break;
    }

    // Execute all tool calls in parallel (parallel tool calling)
    const toolCallPromises = toolCalls.map(async (toolCall) => {
      const tool = findToolByName(tools, toolCall.name);

      if (!tool) {
        // Tool not found in definitions
        return {
          toolCallId: toolCall.id,
          toolName: toolCall.name,
          result: null,
          error: new Error(en.toolNotFoundInToolDefinitions(toolCall.name)),
        } as ToolExecutionResult<Tool>;
      }

      if (!hasExecuteFunction(tool)) {
        // Tool has no execute function - return null to filter out
        return null;
      }

      // Find the raw tool call from the response output
      const rawToolCall = currentResponse.output.find(
        (item): item is OutputFunctionCallItem =>
          isFunctionCallItem(item) && item.callId === toolCall.id,
      );

      if (!rawToolCall) {
        throw new Error(en.couldNotFindRawToolCallFor(toolCall.id));
      }

      // Convert to FunctionCallItem format
      const openResponsesToolCall: FunctionCallItem = {
        type: 'function_call' as const,
        callId: rawToolCall.callId,
        name: rawToolCall.name,
        arguments: rawToolCall.arguments,
        id: rawToolCall.callId,
        status: rawToolCall.status,
      };

      // Build turn context with full information
      const turnContext = buildTurnContext({
        numberOfTurns: currentRound,
        toolCall: openResponsesToolCall,
        turnRequest: currentRequest,
        ...(options.abortSignal ? { abortSignal: options.abortSignal } : {}),
      });

      // Execute the tool
      return executeTool(
        tool,
        toolCall,
        turnContext,
        onPreliminaryResult,
        undefined,
        undefined,
        options.toolTimeoutMs,
      );
    });

    // Wait for all tool executions to complete in parallel
    const settledResults = await Promise.allSettled(toolCallPromises);

    // Process settled results, handling both fulfilled and rejected promises
    const roundResults: ToolExecutionResult<Tool>[] = [];
    settledResults.forEach((settled, i) => {
      const toolCall = toolCalls[i];
      if (!toolCall) return;

      if (settled.status === "fulfilled") {
        if (settled.value !== null) {
          roundResults.push(settled.value);
        }
      } else {
        // Promise rejected - create error result
        roundResults.push({
          toolCallId: toolCall.id,
          toolName: toolCall.name,
          result: null,
          error: settled.reason instanceof Error
            ? settled.reason
            : new Error(String(settled.reason)),
        });
      }
    });

    toolExecutionResults.push(...roundResults);

    const succeededCallIds = new Set(
      roundResults
        .filter((res) => !res.error)
        .map((res) => res.toolCallId),
    );
    const succeededToolCalls = toolCalls.filter((tc) =>
      succeededCallIds.has(tc.id),
    );
    const computedParams =
      succeededToolCalls.length > 0
        ? await executeNextTurnParamsFunctions(
            succeededToolCalls,
            tools,
            currentRequest,
          )
        : {};

    // Apply computed parameters to request
    if (Object.keys(computedParams).length > 0) {
      currentRequest = applyNextTurnParamsToRequest(currentRequest, computedParams);
      conversationInput = currentRequest.input ?? conversationInput;
    }

    // Append previous response output and function_call_output items for continuation.
    const existingInput = Array.isArray(conversationInput)
      ? conversationInput
      : conversationInput
        ? [{ role: 'user' as const, content: conversationInput }]
        : [];
    const outputItems = Array.isArray(currentResponse.output)
      ? currentResponse.output
      : [currentResponse.output];
    const callOutputs = roundResults.map((res) => {
      const wireOutput = getToolResultWireOutput(res);
      return {
        type: 'function_call_output' as const,
        id: `output_${res.toolCallId}`,
        callId: res.toolCallId,
        output: res.error
          ? JSON.stringify({ error: res.error.message })
          : (wireOutput === undefined ? 'null' : JSON.stringify(wireOutput)),
      };
    });
    conversationInput = [
      ...existingInput,
      ...(outputItems as Array<Record<string, unknown>>),
      ...callOutputs,
    ] as InputsUnion;
    currentRequest = { ...currentRequest, input: conversationInput };

    currentResponse = await sendRequest(conversationInput, apiTools);
    allResponses.push(currentResponse);
  }

  return {
    finalResponse: currentResponse,
    allResponses,
    toolExecutionResults,
    conversationInput,
  };
}

/**
 * Convert tool execution results to a map for easy lookup
 */
export function toolResultsToMap(results: ToolExecutionResult<Tool>[]): Map<
  string,
  {
    result: unknown;
    preliminaryResults?: unknown[];
  }
> {
  const map = new Map();

  for (const result of results) {
    map.set(result.toolCallId, {
      result: result.result,
      preliminaryResults: result.preliminaryResults,
    });
  }

  return map;
}

/**
 * Build a summary of tool executions for debugging/logging
 */
export function summarizeToolExecutions(results: ToolExecutionResult<Tool>[]): string {
  const lines: string[] = [];

  for (const result of results) {
    if (result.error) {
      lines.push(en.error(result.toolName, result.toolCallId, result.error.message));
    } else {
      const prelimCount = result.preliminaryResults?.length ?? 0;
      const prelimInfo = prelimCount > 0 ? en.preliminaryResults(prelimCount) : '';
      lines.push(en.success(result.toolName, result.toolCallId, prelimInfo));
    }
  }

  return lines.join('\n');
}

/**
 * Check if any tool executions had errors
 */
export function hasToolExecutionErrors(results: ToolExecutionResult<Tool>[]): boolean {
  return results.some((result) => result.error !== undefined);
}

/**
 * Get all tool execution errors
 */
export function getToolExecutionErrors(results: ToolExecutionResult<Tool>[]): Error[] {
  return results
    .filter((result): result is ToolExecutionResult<Tool> & { error: Error } =>
      result.error !== undefined
    )
    .map((result) => result.error);
}
