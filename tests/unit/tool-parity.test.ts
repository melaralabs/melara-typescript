import { describe, expect, it } from "vitest";
import { z } from "zod/v4";
import { Melara } from "../../src/index.js";
import { ReusableReadableStream } from "../../src/lib/reusable-stream.js";
import {
  MELARA_SERVER_TOOL_NAMES,
  melaraServerTool,
  melaraServerTools,
} from "../../src/lib/server-tools.js";
import { buildToolCallStream } from "../../src/lib/stream-transformers.js";
import { tool } from "../../src/lib/tool.js";
import { convertToolsToAPIFormat } from "../../src/lib/tool-executor.js";
import type { StreamEvents } from "../../src/models/streamevents.js";

describe("TypeScript SDK tool parity", () => {
  it("forwards strict flag from tool() to API format", () => {
    const strictTool = tool({
      name: "get_weather",
      description: "Get weather",
      strict: true,
      inputSchema: z.object({ city: z.string() }),
      execute: async ({ city }) => ({ city }),
    });
    const nonStrictTool = tool({
      name: "get_time",
      strict: false,
      inputSchema: z.object({ tz: z.string() }),
      execute: false,
    });
    const defaultTool = tool({
      name: "ping",
      inputSchema: z.object({}),
      execute: async () => ({ ok: true }),
    });

    const apiTools = convertToolsToAPIFormat([
      strictTool,
      nonStrictTool,
      defaultTool,
    ]);
    expect(apiTools[0]?.strict).toBe(true);
    expect(apiTools[1]?.strict).toBe(false);
    expect(apiTools[2]?.strict).toBeNull();
  });

  it("does not drop tool calls in buildToolCallStream when output_item.added is absent", async () => {
    const events: StreamEvents[] = [
      {
        type: "response.function_call_arguments.delta",
        itemId: "fc_1",
        outputIndex: 0,
        delta: '{"city":"Pra',
        sequenceNumber: 1,
      } as StreamEvents,
      {
        type: "response.function_call_arguments.delta",
        itemId: "fc_1",
        outputIndex: 0,
        delta: 'gue"}',
        sequenceNumber: 2,
      } as StreamEvents,
      {
        type: "response.function_call_arguments.done",
        itemId: "fc_1",
        name: "get_weather",
        outputIndex: 0,
        arguments: '{"city":"Prague"}',
        sequenceNumber: 3,
      } as StreamEvents,
      {
        type: "response.function_call_arguments.done",
        itemId: "fc_2",
        name: "get_time",
        outputIndex: 1,
        arguments: "",
        sequenceNumber: 4,
      } as StreamEvents,
    ];

    const stream = new ReadableStream<StreamEvents>({
      start(controller) {
        for (const ev of events) {
          controller.enqueue(ev);
        }
        controller.close();
      },
    });

    const calls = [];
    for await (const call of buildToolCallStream(
      new ReusableReadableStream(stream),
    )) {
      calls.push(call);
    }

    expect(calls).toEqual([
      { id: "fc_1", name: "get_weather", arguments: { city: "Prague" } },
      { id: "fc_2", name: "get_time", arguments: {} },
    ]);
  });

  it("exposes all 12 shipped melara:* server tools and mixes them with client tools in callModel", async () => {
    expect(MELARA_SERVER_TOOL_NAMES).toEqual([
      "web_search",
      "web_fetch",
      "advisor",
      "subagent",
      "fusion",
      "apply_patch",
      "files",
      "image_generation",
      "datetime",
      "docs_search",
      "tool_search",
      "search_models",
    ]);

    const capturedBodies: Array<Record<string, unknown>> = [];
    const customFetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
      const bodyText =
        typeof init?.body === "string"
          ? init.body
          : init?.body instanceof Uint8Array
            ? new TextDecoder().decode(init.body)
            : "";
      if (bodyText) {
        capturedBodies.push(JSON.parse(bodyText));
      }
      return new Response(
        JSON.stringify({
          id: "resp_1",
          object: "response",
          created_at: 1700000000,
          status: "completed",
          model: "openai/gpt-5",
          output: [
            {
              type: "message",
              id: "msg_1",
              role: "assistant",
              status: "completed",
              content: [{ type: "output_text", text: "Done", annotations: [] }],
            },
          ],
          usage: {
            input_tokens: 10,
            output_tokens: 5,
            total_tokens: 15,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const client = new Melara({
      apiKey: "test-key",
      serverURL: "https://api.melara.test/v1",
      httpClient: {
        request: async (req) => {
          const text = req.body ? await req.clone().text() : "";
          return customFetch(req.url, { method: req.method, body: text });
        },
      } as never,
    });

    const weatherTool = tool({
      name: "get_weather",
      description: "Get weather",
      strict: true,
      inputSchema: z.object({ city: z.string() }),
      execute: async ({ city }) => ({ city, tempC: 20 }),
    });

    const result = client.callModel({
      model: "openai/gpt-5",
      input: "Check weather and search docs",
      tools: [
        weatherTool,
        melaraServerTools.webSearch({ max_uses: 2 }),
        melaraServerTools.docsSearch(),
        melaraServerTool("search_models", { max_results: 5 }),
      ],
    });

    const text = await result.getText();
    expect(text).toBe("Done");
    expect(capturedBodies.length).toBe(1);
    expect(capturedBodies[0]?.tools).toEqual([
      {
        type: "function",
        name: "get_weather",
        description: "Get weather",
        strict: true,
        parameters: expect.objectContaining({
          type: "object",
          properties: expect.objectContaining({
            city: expect.objectContaining({ type: "string" }),
          }),
        }),
      },
      { type: "melara:web_search", parameters: { max_uses: 2 } },
      { type: "melara:docs_search" },
      { type: "melara:search_models", parameters: { max_results: 5 } },
    ]);
  });
});
