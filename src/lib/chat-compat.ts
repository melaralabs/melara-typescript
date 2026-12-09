import { en } from "../locales/en.js";
import type { ChatAssistantMessage } from "../models/chatassistantmessage.js";
import type { ChatMessages } from "../models/chatmessages.js";
import type { ChatToolMessage } from "../models/chattoolmessage.js";
import type { EasyInputMessage, EasyInputMessageRoleUnion } from "../models/easyinputmessage.js";
import type { FunctionCallItem } from "../models/functioncallitem.js";
import type { FunctionCallOutputItem } from "../models/functioncalloutputitem.js";
import type { InputsUnion, InputsUnion1 } from "../models/inputsunion.js";
import {
  EasyInputMessageRoleUser,
  EasyInputMessageRoleSystem,
  EasyInputMessageRoleAssistant,
  EasyInputMessageRoleDeveloper,
} from "../models/easyinputmessage.js";
import { extractMessageFromResponse } from "./stream-transformers.js";

function isToolResponseMessage(
  msg: ChatMessages
): msg is ChatToolMessage {
  return msg.role === "tool";
}

function isAssistantMessage(
  msg: ChatMessages
): msg is ChatAssistantMessage {
  return msg.role === "assistant";
}

function mapChatRole(
  role: "user" | "system" | "assistant" | "developer"
): EasyInputMessageRoleUnion {
  switch (role) {
    case "user":
      return EasyInputMessageRoleUser.User;
    case "system":
      return EasyInputMessageRoleSystem.System;
    case "assistant":
      return EasyInputMessageRoleAssistant.Assistant;
    case "developer":
      return EasyInputMessageRoleDeveloper.Developer;
    default: {
      const exhaustiveCheck: never = role;
      throw new Error(en.unhandledRoleType(exhaustiveCheck));
    }
  }
}

function contentToString(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (content === null || content === undefined) {
    return "";
  }
  if (Array.isArray(content)) {
    const texts: string[] = [];
    for (const part of content) {
      if (typeof part === "object" && part !== null && "text" in part && typeof (part as { text?: unknown }).text === "string") {
        texts.push((part as { text: string }).text);
      }
    }
    if (texts.length > 0) {
      return texts.join("");
    }
  }
  return JSON.stringify(content);
}

function mapContentParts(content: unknown): EasyInputMessage["content"] {
  if (typeof content === "string") {
    return content;
  }
  if (content === null || content === undefined) {
    return "";
  }
  if (!Array.isArray(content)) {
    return JSON.stringify(content);
  }

  const mapped: Array<Record<string, unknown>> = [];
  for (const part of content) {
    if (typeof part !== "object" || part === null) {
      continue;
    }
    const rec = part as Record<string, unknown>;
    switch (rec["type"]) {
      case "text":
        if (typeof rec["text"] === "string") {
          mapped.push({ type: "input_text", text: rec["text"] });
        }
        break;
      case "image_url": {
        const img = (rec["imageUrl"] ?? rec["image_url"]) as Record<string, unknown> | undefined;
        if (img && typeof img["url"] === "string") {
          mapped.push({
            type: "input_image",
            detail: typeof img["detail"] === "string" ? img["detail"] : "auto",
            imageUrl: img["url"],
          });
        }
        break;
      }
      case "file": {
        const file = rec["file"] as Record<string, unknown> | undefined;
        if (file) {
          mapped.push({
            type: "input_file",
            ...(typeof file["filename"] === "string" ? { filename: file["filename"] } : {}),
            ...(typeof file["fileData"] === "string"
              ? { fileData: file["fileData"] }
              : typeof file["file_data"] === "string"
                ? { fileData: file["file_data"] }
                : {}),
            ...(typeof file["fileId"] === "string"
              ? { fileId: file["fileId"] }
              : typeof file["file_id"] === "string"
                ? { fileId: file["file_id"] }
                : {}),
          });
        }
        break;
      }
      case "input_audio": {
        const audio = (rec["inputAudio"] ?? rec["input_audio"]) as Record<string, unknown> | undefined;
        if (audio && typeof audio["data"] === "string" && typeof audio["format"] === "string") {
          mapped.push({
            type: "input_audio",
            inputAudio: { data: audio["data"], format: audio["format"] },
          });
        }
        break;
      }
      default:
        mapped.push({ type: "input_text", text: JSON.stringify(part) });
        break;
    }
  }
  return mapped as EasyInputMessage["content"];
}

export function fromChatMessages(
  messages: ChatMessages[]
): InputsUnion {
  const items: InputsUnion1[] = [];

  for (const msg of messages) {
    if (isToolResponseMessage(msg)) {
      const outputItem: FunctionCallOutputItem = {
        type: "function_call_output" as const,
        callId: msg.toolCallId,
        output: contentToString(msg.content),
      };
      items.push(outputItem);
      continue;
    }

    if (isAssistantMessage(msg)) {
      const textContent = msg.content !== undefined && msg.content !== null
        ? mapContentParts(msg.content)
        : (typeof msg.refusal === "string" && msg.refusal.length > 0 ? msg.refusal : "");

      const hasContent =
        typeof textContent === "string"
          ? textContent.length > 0
          : Array.isArray(textContent) && textContent.length > 0;

      if (hasContent || !msg.toolCalls?.length) {
        items.push({
          role: mapChatRole("assistant"),
          content: textContent,
        });
      }

      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const tc of msg.toolCalls) {
          const callItem: FunctionCallItem = {
            type: "function_call" as const,
            id: tc.id,
            callId: tc.id,
            name: tc.function.name,
            arguments: tc.function.arguments ?? "{}",
            status: "completed",
          };
          items.push(callItem);
        }
      }
      continue;
    }

    items.push({
      role: mapChatRole(msg.role),
      content: mapContentParts(msg.content),
    });
  }

  return items;
}

export const toChatMessage = extractMessageFromResponse;
