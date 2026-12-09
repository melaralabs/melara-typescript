import { en } from "../locales/en.js";
import type { EasyInputMessage, EasyInputMessageRoleUnion } from '../models/easyinputmessage.js';
import type { FunctionCallItem } from '../models/functioncallitem.js';
import type { FunctionCallOutputItem } from '../models/functioncalloutputitem.js';
import type { InputImage } from '../models/inputimage.js';
import type { InputMessageItem } from '../models/inputmessageitem.js';
import type { InputsUnion } from '../models/inputsunion.js';
import type { InputText } from '../models/inputtext.js';
import type { OutputImageGenerationCallItem } from '../models/outputimagegenerationcallitem.js';
import type {
  ClaudeImageBlockParam,
  ClaudeMessageParam,
  ClaudeTextBlockParam,
  ClaudeToolResultBlockParam,
  ClaudeToolUseBlockParam,
} from '../models/claude-message.js';

import {
  EasyInputMessageRoleAssistant,
  EasyInputMessageRoleUser,
} from '../models/easyinputmessage.js';
import { InputMessageItemRoleUser } from '../models/inputmessageitem.js';
import { convertToClaudeMessage } from './stream-transformers.js';

/**
 * Maps Claude role strings to OpenResponses role types
 */
function mapClaudeRole(role: 'user' | 'assistant'): EasyInputMessageRoleUnion {
  if (role === 'user') {
    return EasyInputMessageRoleUser.User;
  }
  return EasyInputMessageRoleAssistant.Assistant;
}

/**
 * Creates a properly typed EasyInputMessage
 */
function createEasyInputMessage(
  role: 'user' | 'assistant',
  content: string,
): EasyInputMessage {
  return {
    role: mapClaudeRole(role),
    content,
  };
}

/**
 * Creates a properly typed FunctionCallOutputItem
 */
function createFunctionCallOutput(
  callId: string,
  output: string,
): FunctionCallOutputItem {
  return {
    type: "function_call_output" as const,
    callId,
    output,
  };
}

// Tool result conversion is independent of message-role assembly.
function convertToolResult(
  toolResultBlock: ClaudeToolResultBlockParam,
): (FunctionCallOutputItem | OutputImageGenerationCallItem)[] {
  const result: (FunctionCallOutputItem | OutputImageGenerationCallItem)[] = [];
  let toolOutput = '';

  if (typeof toolResultBlock.content === 'string') {
    toolOutput = toolResultBlock.content;
  } else {
    // Extract text and handle images separately
    const textParts: string[] = [];
    const imageParts: ClaudeImageBlockParam[] = [];

    for (const part of toolResultBlock.content) {
      if (part.type === 'text') {
        textParts.push(part.text);
      } else if (part.type === 'image') {
        imageParts.push(part);
      }
    }

    toolOutput = textParts.join('');

    // Map images to image_generation_call items
    imageParts.forEach((imagePart, i) => {
      let imageUrl: string;

      if (imagePart.source.type === 'url') {
        imageUrl = imagePart.source.url;
      } else if (imagePart.source.type === 'base64') {
        imageUrl = `data:${imagePart.source.media_type};base64,${imagePart.source.data}`;
      } else {
        const exhaustiveCheck: never = imagePart.source;
        throw new Error(en.unhandledImageSourceType(exhaustiveCheck));
      }

      result.push({
        type: 'image_generation_call',
        id: `${toolResultBlock.tool_use_id}-image-${i}`,
        result: imageUrl,
        status: 'completed',
      });
    });
  }

  if (typeof toolResultBlock.content === 'string' || result.length === 0 || toolOutput.length > 0) {
    result.push(createFunctionCallOutput(toolResultBlock.tool_use_id, toolOutput));
  }
  return result;
}

// Text and image assembly is shared independently of tool-call ordering.
function convertMessageContent(
  role: 'user' | 'assistant',
  textBlocks: ClaudeTextBlockParam[],
  imageBlocks: ClaudeImageBlockParam[],
): EasyInputMessage | InputMessageItem | undefined {
  const contentItems: (InputText | InputImage)[] = textBlocks.map((block) => ({
    type: 'input_text',
    text: block.text,
  }));

  for (const imageBlock of imageBlocks) {
    let imageUrl: string;
    if (imageBlock.source.type === 'url') {
      imageUrl = imageBlock.source.url;
    } else if (imageBlock.source.type === 'base64') {
      imageUrl = `data:${imageBlock.source.media_type};base64,${imageBlock.source.data}`;
    } else {
      const exhaustiveCheck: never = imageBlock.source;
      throw new Error(en.unhandledImageSourceType(exhaustiveCheck));
    }
    contentItems.push({ type: 'input_image', detail: 'auto', imageUrl });
  }

  if (imageBlocks.length > 0) {
    if (role === 'user') {
      return {
        type: 'message',
        role: InputMessageItemRoleUser.User,
        content: contentItems,
      };
    }
    return {
      role: EasyInputMessageRoleAssistant.Assistant,
      content: contentItems,
    };
  }
  const textContent = textBlocks.map((block) => block.text).join('');
  return textContent.length > 0 ? createEasyInputMessage(role, textContent) : undefined;
}

/**
 * Convert Anthropic Claude-style messages to OpenResponses input format.
 *
 * This function transforms ClaudeMessageParam[] (Anthropic SDK format) to
 * OpenResponsesInput format that can be passed directly to callModel().
 *
 * Note: Some Claude features are lost in conversion as Melara doesn't support them:
 * - cache_control on content blocks
 * - is_error flag on tool_result blocks
 *
 * @example
 * ```typescript
 * import { fromClaudeMessages } from '@melara/sdk';
 *
 * const claudeMessages = [
 *   { role: "user", content: "Hello!" },
 *   { role: "assistant", content: "Hi there!" },
 * ];
 *
 * const response = melara.callModel({
 *   model: "anthropic/claude-3-sonnet",
 *   input: fromClaudeMessages(claudeMessages),
 * });
 * ```
 */
export function fromClaudeMessages(
  messages: ClaudeMessageParam[],
): InputsUnion {
  const result: (
    | EasyInputMessage
    | InputMessageItem
    | FunctionCallOutputItem
    | FunctionCallItem
    | OutputImageGenerationCallItem
  )[] = [];

  for (const msg of messages) {
    const { role, content } = msg;

    if (typeof content === 'string') {
      result.push(createEasyInputMessage(role, content));
      continue;
    }

    // Separate content blocks into categories for clearer processing
    const textBlocks: ClaudeTextBlockParam[] = [];
    const imageBlocks: ClaudeImageBlockParam[] = [];
    const toolUseBlocks: ClaudeToolUseBlockParam[] = [];
    const toolResultBlocks: ClaudeToolResultBlockParam[] = [];

    for (const block of content) {
      const blockType = (block as { type?: string }).type;
      switch (blockType) {
        case 'text':
          textBlocks.push(block as ClaudeTextBlockParam);
          break;
        case 'image':
          imageBlocks.push(block as ClaudeImageBlockParam);
          break;
        case 'tool_use':
          toolUseBlocks.push(block as ClaudeToolUseBlockParam);
          break;
        case 'tool_result':
          toolResultBlocks.push(block as ClaudeToolResultBlockParam);
          break;
        case 'thinking':
        case 'redacted_thinking':
        case 'server_tool_use':
          break;
        default: {
          throw new Error(en.unhandledContentBlockType(JSON.stringify(block)));
        }
      }
    }

    // Process tool use blocks first (they go directly to result)
    for (const toolUseBlock of toolUseBlocks) {
      result.push({
        type: 'function_call',
        callId: toolUseBlock.id,
        name: toolUseBlock.name,
        arguments: JSON.stringify(toolUseBlock.input),
        id: toolUseBlock.id,
        status: 'completed',
      });
    }

    // Process tool result blocks
    for (const toolResultBlock of toolResultBlocks) {
      result.push(...convertToolResult(toolResultBlock));
    }

    const message = convertMessageContent(role, textBlocks, imageBlocks);
    if (message) result.push(message);
  }

  return result;
}

/**
 * Convert an OpenResponses response to Anthropic Claude message format.
 *
 * This function transforms OpenResponsesResult to ClaudeMessage
 * (Anthropic SDK format) for compatibility with code expecting Claude responses.
 *
 * @example
 * ```typescript
 * import { toClaudeMessage } from '@melara/sdk';
 *
 * const response = await melara.callModel({
 *   model: "anthropic/claude-3-sonnet",
 *   input: "Hello!",
 * });
 *
 * const openResponsesResult = await response.getResponse();
 * const claudeMessage = toClaudeMessage(openResponsesResult);
 * // claudeMessage is now compatible with Anthropic SDK types
 * ```
 */
export const toClaudeMessage = convertToClaudeMessage;
