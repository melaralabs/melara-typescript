import { en } from "../locales/en.js";
import * as z from "zod/v4";
import { safeParse } from "../lib/schemas.js";
import * as discriminatedUnionTypes from "../types/discriminatedUnion.js";
import { discriminatedUnion } from "../types/discriminatedUnion.js";
import { Result as SafeParseResult } from "../types/fp.js";
import { SDKValidationError } from "./errors/sdkvalidationerror.js";
import {
  OutputApplyPatchCallItem,
  OutputApplyPatchCallItem$inboundSchema,
} from "./outputapplypatchcallitem.js";
import {
  OutputCodeInterpreterCallItem,
  OutputCodeInterpreterCallItem$inboundSchema,
} from "./outputcodeinterpretercallitem.js";
import {
  OutputComputerCallItem,
  OutputComputerCallItem$inboundSchema,
} from "./outputcomputercallitem.js";
import {
  OutputCustomToolCallItem,
  OutputCustomToolCallItem$inboundSchema,
} from "./outputcustomtoolcallitem.js";
import {
  OutputFileSearchCallItem,
  OutputFileSearchCallItem$inboundSchema,
} from "./outputfilesearchcallitem.js";
import {
  OutputFunctionCallItem,
  OutputFunctionCallItem$inboundSchema,
} from "./outputfunctioncallitem.js";
import {
  OutputImageGenerationCallItem,
  OutputImageGenerationCallItem$inboundSchema,
} from "./outputimagegenerationcallitem.js";
import {
  OutputMessageItem,
  OutputMessageItem$inboundSchema,
} from "./outputmessageitem.js";
import {
  OutputReasoningItem,
  OutputReasoningItem$inboundSchema,
} from "./outputreasoningitem.js";
import {
  OutputShellCallItem,
  OutputShellCallItem$inboundSchema,
} from "./outputshellcallitem.js";
import {
  OutputShellCallOutputItem,
  OutputShellCallOutputItem$inboundSchema,
} from "./outputshellcalloutputitem.js";
import {
  OutputWebSearchCallItem,
  OutputWebSearchCallItem$inboundSchema,
} from "./outputwebsearchcallitem.js";
import {
  OutputWebSearchServerToolItem,
  OutputWebSearchServerToolItem$inboundSchema,
} from "./outputwebsearchservertoolitem.js";

/**
 * An output item from the response
 */
export type OutputItems =
  | OutputApplyPatchCallItem
  | (OutputCodeInterpreterCallItem & { type: "code_interpreter_call" })
  | (OutputComputerCallItem & { type: "computer_call" })
  | OutputCustomToolCallItem
  | (OutputFileSearchCallItem & { type: "file_search_call" })
  | OutputFunctionCallItem
  | (OutputImageGenerationCallItem & { type: "image_generation_call" })
  | OutputMessageItem
  | (OutputWebSearchServerToolItem & { type: "melara:web_search" })
  | OutputReasoningItem
  | OutputShellCallItem
  | OutputShellCallOutputItem
  | (OutputWebSearchCallItem & { type: "web_search_call" })
  | discriminatedUnionTypes.Unknown<"type">;

/** @internal */
export const OutputItems$inboundSchema: z.ZodType<OutputItems, unknown> =
  discriminatedUnion("type", {
    apply_patch_call: OutputApplyPatchCallItem$inboundSchema,
    code_interpreter_call: OutputCodeInterpreterCallItem$inboundSchema.and(
      z.object({ type: z.literal("code_interpreter_call") }),
    ),
    computer_call: OutputComputerCallItem$inboundSchema.and(
      z.object({ type: z.literal("computer_call") }),
    ),
    custom_tool_call: OutputCustomToolCallItem$inboundSchema,
    file_search_call: OutputFileSearchCallItem$inboundSchema.and(
      z.object({ type: z.literal("file_search_call") }),
    ),
    function_call: OutputFunctionCallItem$inboundSchema,
    image_generation_call: OutputImageGenerationCallItem$inboundSchema.and(
      z.object({ type: z.literal("image_generation_call") }),
    ),
    message: OutputMessageItem$inboundSchema,
    ["melara:web_search"]: OutputWebSearchServerToolItem$inboundSchema.and(
      z.object({ type: z.literal("melara:web_search") }),
    ),
    reasoning: OutputReasoningItem$inboundSchema,
    shell_call: OutputShellCallItem$inboundSchema,
    shell_call_output: OutputShellCallOutputItem$inboundSchema,
    web_search_call: OutputWebSearchCallItem$inboundSchema.and(
      z.object({ type: z.literal("web_search_call") }),
    ),
  });

export function outputItemsFromJSON(
  jsonString: string,
): SafeParseResult<OutputItems, SDKValidationError> {
  return safeParse(
    jsonString,
    (x) => OutputItems$inboundSchema.parse(JSON.parse(x)),
    en.parseModel("OutputItems"),
  );
}
