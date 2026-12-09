import { describe, expect, it } from "vitest";
import {
  addUsage,
  buildChatRequest,
  defaultProvider,
  deltaFromSseEvent,
  estimateCost,
  finalizeToolCalls,
  formatUsd,
  getProvider,
  isRetryableError,
  isServerError,
  mergeToolDeltas,
  PROVIDERS,
  readSseStream,
  streamChat,
  takeSseEvents,
} from "./router";

describe("router", () => {
  it("defaults to xAI Grok 4.7", () => {
    const provider = defaultProvider();
    expect(provider.id).toBe("xai");
    expect(provider.baseUrl).toBe("https://api.x.ai/v1");
    expect(provider.defaultModel).toBe("grok-4.7");
    expect(provider.keyAccount).toBe("provider:xai");
    expect(PROVIDERS.map((item) => item.id)).toEqual(["xai", "openai", "openrouter", "custom"]);
    // OpenRouter's default is the same Grok 4.7 the hosted path uses.
    expect(getProvider("openrouter").defaultModel).toBe("x-ai/grok-4.7");
  });

  it("builds a streaming chat request with tools", () => {
    const { url, body } = buildChatRequest({
      provider: getProvider("openai"),
      messages: [
        { role: "system", content: "Be brief." },
        { role: "user", content: "List tokens" },
      ],
      tools: [
        {
          name: "polypad_list_tokens",
          description: "Browse tokens",
          parameters: { type: "object", properties: {} },
        },
      ],
    });
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(body.model).toBe("gpt-5.2");
    expect(body.stream).toBe(true);
    const tools = body.tools as Array<{ function: { name: string } }>;
    expect(tools[0].function.name).toBe("polypad_list_tokens");
  });

  it("uses a custom base URL and model, and refuses an empty URL", () => {
    const custom = getProvider("custom");
    const { url, body } = buildChatRequest({
      provider: custom,
      customBaseUrl: "http://127.0.0.1:8080/v1/",
      model: "local-model",
      messages: [{ role: "user", content: "hi" }],
      stream: false,
    });
    expect(url).toBe("http://127.0.0.1:8080/v1/chat/completions");
    expect(body.model).toBe("local-model");
    expect(body.stream).toBe(false);
    expect(() =>
      buildChatRequest({
        provider: custom,
        messages: [{ role: "user", content: "hi" }],
      }),
    ).toThrow(/base URL/);
  });

  it("parses SSE content, tool-call fragments, usage, and DONE", () => {
    const raw = [
      'data: {"choices":[{"delta":{"content":"Hello"}}]}',
      "",
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"polypad_list_tokens","arguments":""}}]}}]}',
      "",
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"limit\\":5}"}}]},"finish_reason":"tool_calls"}]}',
      "",
      'data: {"usage":{"prompt_tokens":11,"completion_tokens":4}}',
      "",
      "data: [DONE]",
      "",
    ].join("\n");
    const { events, rest } = takeSseEvents(`${raw}\n`);
    expect(rest).toBe("");
    expect(events).toHaveLength(5);
    const first = deltaFromSseEvent(events[0]);
    expect(first).toMatchObject({ content: "Hello" });
    let partial = mergeToolDeltas([], []);
    let usage = { promptTokens: 0, completionTokens: 0 };
    for (const event of events) {
      const delta = deltaFromSseEvent(event);
      if (delta === "done" || !delta) continue;
      partial = mergeToolDeltas(partial, delta.toolCalls);
      if (delta.usage) usage = delta.usage;
    }
    const calls = finalizeToolCalls(partial);
    expect(calls).toEqual([
      { id: "call_1", name: "polypad_list_tokens", arguments: '{"limit":5}' },
    ]);
    expect(usage).toEqual({ promptTokens: 11, completionTokens: 4 });
    expect(deltaFromSseEvent(events[4])).toBe("done");
  });

  it("reads a stream and sums a configurable cost", async () => {
    const encoded = new TextEncoder().encode(
      'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n' +
        'data: {"usage":{"prompt_tokens":1000,"completion_tokens":500}}\n\n' +
        "data: [DONE]\n\n",
    );
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoded);
        controller.close();
      },
    });
    const collected = await readSseStream(stream);
    expect(collected.content).toBe("Hi");
    expect(collected.usage).toEqual({ promptTokens: 1000, completionTokens: 500 });
    const cost = estimateCost(collected.usage, { usdPerMillionInput: 3, usdPerMillionOutput: 15 });
    expect(cost).toBeCloseTo(0.0105);
    expect(formatUsd(cost)).toBe("$0.01");
    expect(formatUsd(0)).toBe("$0.00");
    expect(addUsage(collected.usage, { promptTokens: 1, completionTokens: 2 })).toEqual({
      promptTokens: 1001,
      completionTokens: 502,
    });
    expect(collected.aborted).toBe(false);
  });

  it("aborts a chat stream and drops a tool call that has not run", async () => {
    const controller = new AbortController();
    const encoder = new TextEncoder();
    const fetchImpl: typeof fetch = async () =>
      new Response(
        new ReadableStream({
          start(stream) {
            stream.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n'));
            stream.enqueue(
              encoder.encode(
                'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"memory_write","arguments":"{}"}}]}}]}\n\n',
              ),
            );
            stream.enqueue(encoder.encode("data: [DONE]\n\n"));
            stream.close();
          },
        }),
        { status: 200 },
      );
    const collected = await streamChat({
      url: "https://example.test/v1/chat/completions",
      apiKey: "test-key",
      body: { model: "gpt-4o" },
      fetchImpl,
      signal: controller.signal,
      onDelta: (delta) => {
        if (delta.content) controller.abort();
      },
    });
    expect(collected.aborted).toBe(true);
    expect(collected.content).toBe("Hi");
    expect(collected.toolCalls).toEqual([]);
  });
});

describe("retry classification", () => {
  it("retries network failures and 5xx, never 401/402/403", () => {
    expect(isRetryableError(new TypeError("fetch failed"))).toBe(true);
    expect(isRetryableError(new Error("The provider returned 503: down"))).toBe(true);
    expect(isRetryableError(new Error("The hosted chat proxy returned 502."))).toBe(true);
    expect(isRetryableError(new Error("OpenAI is unavailable right now."))).toBe(true);
    expect(isRetryableError(new Error("The Polyagent session expired. Sign in again."))).toBe(false);
    expect(isRetryableError(new Error("The hosted chat proxy returned 402."))).toBe(false);
    expect(isRetryableError(new Error("The provider returned 401."))).toBe(false);
    expect(isRetryableError(new Error("The hosted chat rate limit was hit."))).toBe(false);
    expect(isRetryableError(new Error("something else broke"))).toBe(false);
  });

  it("flags 503/5xx for the fallback model", () => {
    expect(isServerError(new Error("The provider returned 503: down"))).toBe(true);
    expect(isServerError(new Error("OpenAI is unavailable right now."))).toBe(true);
    expect(isServerError(new Error("The hosted chat proxy returned 402."))).toBe(false);
    expect(isServerError(new TypeError("fetch failed"))).toBe(false);
  });
});
