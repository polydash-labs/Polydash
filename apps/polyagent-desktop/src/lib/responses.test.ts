import { describe, expect, it } from "vitest";
import { runTurn } from "./agent";
import { imageRejection, modelAcceptsImages } from "./images";
import { buildChatRequest, getProvider } from "./router";
import {
  buildResponsesRequest,
  collectResponsesSse,
  responsesCompleter,
  streamResponses,
} from "./responses";

const DENIED = "The user denied this action. Do not retry it. Explain what you would have done.";

function frame(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function sseResponse(raw: string): Response {
  const encoded = new TextEncoder().encode(raw);
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoded);
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}

describe("responses request", () => {
  it("builds a streaming request with web search, x search, and client functions", () => {
    const { url, body } = buildResponsesRequest({
      provider: getProvider("xai"),
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "What happened on X today about solana?" },
      ],
      tools: [
        {
          name: "memory_search",
          description: "Search notes",
          parameters: { type: "object", properties: {} },
        },
      ],
      webSearch: true,
      xSearch: true,
    });
    expect(url).toBe("https://api.x.ai/v1/responses");
    expect(body.model).toBe("grok-4.7");
    expect(body.stream).toBe(true);
    expect(body.store).toBe(true);
    expect(body.tools).toEqual([
      { type: "web_search" },
      { type: "x_search" },
      {
        type: "function",
        name: "memory_search",
        description: "Search notes",
        parameters: { type: "object", properties: {} },
      },
    ]);
    expect(body.search_parameters).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("search_parameters");
    expect(body.tool_choice).toBeUndefined();
  });

  it("omits search tools when the toggles are off", () => {
    const { body } = buildResponsesRequest({
      provider: getProvider("xai"),
      messages: [{ role: "user", content: "hi" }],
      webSearch: false,
      xSearch: false,
    });
    expect(body.tools).toBeUndefined();
    expect(body.model).toBe("grok-4.7");
  });

  it("continues a paused response with function_call_output", () => {
    const { body } = buildResponsesRequest({
      provider: getProvider("xai"),
      model: "grok-4.6",
      previousResponseId: "resp_1",
      webSearch: true,
      xSearch: true,
      tools: [{ name: "memory_write", description: "Save a note", parameters: { type: "object" } }],
      messages: [
        { role: "user", content: "Remember my name" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "call_1", name: "memory_write", arguments: "{}" }],
        },
        { role: "tool", toolCallId: "call_1", name: "memory_write", content: DENIED },
      ],
    });
    expect(body.model).toBe("grok-4.6");
    expect(body.previous_response_id).toBe("resp_1");
    expect(body.instructions).toBeUndefined();
    expect(body.input).toEqual([{ type: "function_call_output", call_id: "call_1", output: DENIED }]);
  });
});

describe("responses events", () => {
  it("parses text deltas, a client function call, citations, and usage", () => {
    const raw = [
      frame("response.created", {
        type: "response.created",
        response: { id: "resp_9", status: "in_progress", output: [] },
      }),
      frame("response.output_item.done", {
        type: "response.output_item.done",
        item: { type: "web_search_call", id: "ws_1", status: "completed" },
      }),
      frame("response.output_item.done", {
        type: "response.output_item.done",
        item: {
          type: "custom_tool_call",
          call_id: "x_1",
          name: "x_keyword_search",
          input: "{\"query\":\"solana\"}",
          status: "completed",
        },
      }),
      frame("response.output_text.delta", {
        type: "response.output_text.delta",
        delta: "Hello",
        item_id: "msg_9",
        output_index: 1,
        content_index: 0,
      }),
      frame("response.output_item.done", {
        type: "response.output_item.done",
        item: {
          type: "function_call",
          id: "fc_1",
          call_id: "call_1",
          name: "memory_search",
          arguments: "{\"query\":\"solana\"}",
          status: "completed",
        },
      }),
      frame("response.completed", {
        type: "response.completed",
        response: {
          id: "resp_9",
          status: "completed",
          output: [
            { type: "web_search_call", id: "ws_1", status: "completed" },
            {
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "output_text",
                  text: "Hello[[1]](https://x.ai/news)",
                  annotations: [
                    {
                      type: "url_citation",
                      url: "https://x.ai/news",
                      start_index: 5,
                      end_index: 32,
                      title: "1",
                    },
                    { type: "url_citation", url: "javascript:alert(1)", title: "2" },
                  ],
                },
              ],
            },
            {
              type: "function_call",
              call_id: "call_1",
              name: "memory_search",
              arguments: "{\"query\":\"solana\"}",
            },
          ],
          citations: ["https://x.ai/news", "https://x.com/i/status/1"],
          usage: { input_tokens: 11, output_tokens: 4, total_tokens: 15 },
        },
      }),
    ].join("");
    const snapshot = collectResponsesSse(raw);
    expect(snapshot.done).toBe(true);
    expect(snapshot.content).toBe("Hello[[1]](https://x.ai/news)");
    expect(snapshot.responseId).toBe("resp_9");
    expect(snapshot.toolCalls).toEqual([
      { id: "call_1", name: "memory_search", arguments: "{\"query\":\"solana\"}" },
    ]);
    expect(snapshot.citations).toEqual([
      { url: "https://x.ai/news", title: "1" },
      { url: "https://x.com/i/status/1", title: "" },
    ]);
    expect(snapshot.usage).toEqual({ promptTokens: 11, completionTokens: 4 });
  });
});

describe("responses tool loop", () => {
  it("keeps server search inside the request and does not run a denied client tool", async () => {
    const executed: string[] = [];
    const bodies: Array<Record<string, unknown>> = [];
    const urls: string[] = [];
    let step = 0;
    const fetchImpl: typeof fetch = async (url, init) => {
      urls.push(String(url));
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer test-key");
      expect(JSON.stringify(init?.body)).not.toContain("test-key");
      step += 1;
      if (step === 1) {
        return sseResponse(
          [
            frame("response.output_item.done", {
              type: "response.output_item.done",
              item: { type: "web_search_call", id: "ws_1", status: "completed" },
            }),
            frame("response.output_item.done", {
              type: "response.output_item.done",
              item: {
                type: "custom_tool_call",
                call_id: "x_1",
                name: "x_keyword_search",
                input: "{\"query\":\"topic\"}",
                status: "completed",
              },
            }),
            frame("response.output_text.delta", { type: "response.output_text.delta", delta: "Checking." }),
            frame("response.output_item.done", {
              type: "response.output_item.done",
              item: {
                type: "function_call",
                call_id: "call_1",
                name: "memory_write",
                arguments: "{\"title\":\"Name\",\"body\":\"Call me Jon\"}",
                status: "completed",
              },
            }),
            frame("response.completed", {
              type: "response.completed",
              response: {
                id: "resp_1",
                status: "completed",
                output: [
                  { type: "web_search_call", id: "ws_1", status: "completed" },
                  {
                    type: "message",
                    role: "assistant",
                    content: [{ type: "output_text", text: "Checking.", annotations: [] }],
                  },
                  {
                    type: "function_call",
                    call_id: "call_1",
                    name: "memory_write",
                    arguments: "{\"title\":\"Name\",\"body\":\"Call me Jon\"}",
                  },
                ],
                usage: { input_tokens: 20, output_tokens: 8, total_tokens: 28 },
              },
            }),
          ].join(""),
        );
      }
      return sseResponse(
        [
          frame("response.output_text.delta", { type: "response.output_text.delta", delta: "I did not save that." }),
          frame("response.completed", {
            type: "response.completed",
            response: {
              id: "resp_2",
              status: "completed",
              output: [
                {
                  type: "message",
                  role: "assistant",
                  content: [
                    {
                      type: "output_text",
                      text: "I did not save that.[[1]](https://x.ai/news)",
                      annotations: [
                        { type: "url_citation", url: "https://x.ai/news", start_index: 20, end_index: 47, title: "1" },
                      ],
                    },
                  ],
                },
              ],
              citations: ["https://x.ai/news", "https://x.com/i/status/1"],
              usage: { input_tokens: 5, output_tokens: 6, total_tokens: 11 },
            },
          }),
        ].join(""),
      );
    };

    const result = await runTurn({
      messages: [{ role: "user", content: "Remember that my name is Jon" }],
      tools: [
        {
          name: "memory_write",
          description: "Save a note the user can edit",
          parameters: { type: "object", properties: { title: { type: "string" }, body: { type: "string" } }, required: ["title", "body"] },
        },
      ],
      approve: async () => false,
      execute: async (call) => {
        executed.push(call.name);
        return "saved";
      },
      complete: responsesCompleter({
        provider: getProvider("xai"),
        webSearch: true,
        xSearch: true,
        getApiKey: async () => "test-key",
        fetchImpl,
      }),
    });

    expect(executed).toEqual([]);
    expect(result.denied.map((call) => call.name)).toEqual(["memory_write"]);
    expect(result.messages.at(-1)?.content).toBe("I did not save that.[[1]](https://x.ai/news)");
    expect(result.citations).toEqual([
      { url: "https://x.ai/news", title: "1" },
      { url: "https://x.com/i/status/1", title: "" },
    ]);
    expect(result.usage).toEqual({ promptTokens: 25, completionTokens: 14 });
    expect(urls).toEqual(["https://api.x.ai/v1/responses", "https://api.x.ai/v1/responses"]);
    const firstTools = bodies[0].tools as Array<{ type: string; name?: string }>;
    expect(firstTools.map((tool) => tool.type)).toEqual(["web_search", "x_search", "function"]);
    expect(firstTools.some((tool) => tool.name === "x_keyword_search")).toBe(false);
    expect(JSON.stringify(bodies[0])).not.toContain("search_parameters");
    expect(bodies[1].previous_response_id).toBe("resp_1");
    expect(bodies[1].input).toEqual([{ type: "function_call_output", call_id: "call_1", output: DENIED }]);
  });

  it("aborts mid-stream and does not return a pending tool", async () => {
    const controller = new AbortController();
    const encoder = new TextEncoder();
    const fetchImpl: typeof fetch = async () =>
      new Response(
        new ReadableStream({
          start(stream) {
            stream.enqueue(encoder.encode(frame("response.output_text.delta", {
              type: "response.output_text.delta",
              delta: "Hello",
            })));
            stream.enqueue(encoder.encode(frame("response.output_item.done", {
              type: "response.output_item.done",
              item: {
                type: "function_call",
                call_id: "call_9",
                name: "memory_write",
                arguments: "{}",
                status: "completed",
              },
            })));
            stream.close();
          },
        }),
        { status: 200 },
      );
    const collected = await streamResponses({
      url: "https://api.x.ai/v1/responses",
      apiKey: "test-key",
      body: { model: "grok-4.7" },
      fetchImpl,
      signal: controller.signal,
      onDelta: () => controller.abort(),
    });
    expect(collected.aborted).toBe(true);
    expect(collected.content).toBe("Hello");
    expect(collected.toolCalls).toEqual([]);
  });

  it("does not execute a tool when the stream was already aborted", async () => {
    let ran = false;
    const result = await runTurn({
      messages: [{ role: "user", content: "hi" }],
      tools: [],
      approve: async () => true,
      execute: async () => {
        ran = true;
        return "ran";
      },
      complete: async () => ({
        content: "partial",
        toolCalls: [{ id: "call_1", name: "memory_write", arguments: "{\"title\":\"A\",\"body\":\"B\"}" }],
        aborted: true,
      }),
    });
    expect(ran).toBe(false);
    expect(result.stopped).toBe(true);
    expect(result.messages.at(-1)).toMatchObject({ role: "assistant", content: "partial" });
    expect(result.messages.at(-1)?.toolCalls).toBeUndefined();
  });

  it("does not run a tool if the user stops while approval is open", async () => {
    const controller = new AbortController();
    let ran = false;
    const result = await runTurn({
      messages: [{ role: "user", content: "save it" }],
      tools: [],
      signal: controller.signal,
      approve: async () => {
        controller.abort();
        return true;
      },
      execute: async () => {
        ran = true;
        return "ran";
      },
      complete: async (messages) => {
        if (messages.some((message) => message.role === "tool")) return { content: "continued", toolCalls: [] };
        return {
          content: "Saving.",
          toolCalls: [{ id: "call_1", name: "memory_write", arguments: "{\"title\":\"Name\",\"body\":\"Jon\"}" }],
        };
      },
    });
    expect(ran).toBe(false);
    expect(result.stopped).toBe(true);
    expect(result.messages.some((message) => message.content === "continued")).toBe(false);
  });
});

describe("image messages", () => {
  const image = { mediaType: "image/png" as const, dataUrl: "data:image/png;base64,aaaa" };

  it("maps images to responses and chat-completions content parts", () => {
    expect(modelAcceptsImages("xai", "grok-4.7")).toBe(true);
    expect(modelAcceptsImages("xai", "grok-imagine-image")).toBe(false);
    expect(imageRejection("image/gif", 10)).toMatch(/PNG/);
    expect(imageRejection("image/png", 4 * 1024 * 1024 + 1)).toMatch(/4 MB/);
    expect(imageRejection("image/jpeg", 12)).toBeNull();

    const responses = buildResponsesRequest({
      provider: getProvider("xai"),
      messages: [{ role: "user", content: "What is this?", images: [image] }],
      webSearch: false,
      xSearch: false,
    });
    expect(responses.body.input).toEqual([
      {
        role: "user",
        content: [
          { type: "input_image", image_url: image.dataUrl },
          { type: "input_text", text: "What is this?" },
        ],
      },
    ]);

    const chat = buildChatRequest({
      provider: getProvider("openai"),
      messages: [{ role: "user", content: "What is this?", images: [image] }],
    });
    expect(chat.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(chat.body.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "What is this?" },
          { type: "image_url", image_url: { url: image.dataUrl } },
        ],
      },
    ]);

    const blind = buildResponsesRequest({
      provider: getProvider("xai"),
      model: "grok-imagine-image",
      messages: [{ role: "user", content: "What is this?", images: [image] }],
      webSearch: false,
      xSearch: false,
    });
    expect(blind.body.input).toEqual([{ role: "user", content: "What is this?" }]);
  });
});
