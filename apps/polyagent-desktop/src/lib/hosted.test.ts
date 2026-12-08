import { describe, expect, it } from "vitest";
import { getProvider } from "./router";
import {
  fetchHostedBalance,
  formatCreditBalance,
  hostedBalanceUrl,
  hostedChatUrl,
  hostedPayUrl,
  hostedResponsesCompleter,
  hostedStreamUrl,
  hostedChatMessages,
  parseHostedStreamEvent,
  toolResultsFromMessages,
  InsufficientBalanceError,
  isInsufficientBalanceError,
} from "./hosted";

function sseFrame(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function sseResponse(raw: string, status = 200): Response {
  const encoded = new TextEncoder().encode(raw);
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoded);
        controller.close();
      },
    }),
    { status, headers: { "Content-Type": "text/event-stream" } },
  );
}

describe("hosted urls", () => {
  it("uses the public origin and strips a trailing slash", () => {
    expect(hostedChatUrl("https://polyagent.cloud/")).toBe("https://polyagent.cloud/api/credits/chat");
    expect(hostedStreamUrl("https://polyagent.cloud/")).toBe("https://polyagent.cloud/api/credits/chat/stream");
    expect(hostedBalanceUrl("https://polyagent.cloud")).toBe("https://polyagent.cloud/api/credits/balance");
    expect(hostedPayUrl("https://polyagent.cloud/")).toBe("https://polyagent.cloud/credits/pay");
    expect(hostedPayUrl("https://polyagent.cloud", "sess_abc")).toBe("https://polyagent.cloud/credits/pay?session=sess_abc");
    expect(hostedPayUrl("https://polyagent.cloud", "a/b?c")).toBe("https://polyagent.cloud/credits/pay?session=a%2Fb%3Fc");
    expect(hostedPayUrl("https://polyagent.cloud", "")).toBe("https://polyagent.cloud/credits/pay");
  });

  it("formats a cent balance as dollars", () => {
    expect(formatCreditBalance(1234)).toBe("$12.34");
    expect(formatCreditBalance(0)).toBe("$0.00");
  });
});

describe("fetchHostedBalance", () => {
  it("reads balance_cents with the session token", async () => {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const balance = await fetchHostedBalance(
      "https://polyagent.cloud",
      "session-token",
      (async (url: string | URL, init?: RequestInit) => {
        seen.push({ url: String(url), auth: (init?.headers as Record<string, string> | undefined)?.authorization ?? null });
        return new Response(JSON.stringify({ balance_cents: 2500 }), { status: 200 });
      }) as typeof fetch,
    );
    expect(balance).toEqual({ balanceCents: 2500 });
    expect(seen).toEqual([{ url: "https://polyagent.cloud/api/credits/balance", auth: "Bearer session-token" }]);
  });

  it("returns null on 401 instead of signing the user out", async () => {
    const balance = await fetchHostedBalance(
      "https://polyagent.cloud",
      "stale-token",
      (async () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 })) as typeof fetch,
    );
    expect(balance).toBeNull();
  });

  it("returns null when the server cannot be reached", async () => {
    const balance = await fetchHostedBalance(
      "https://polyagent.cloud",
      "session-token",
      (async () => {
        throw new Error("network down");
      }) as typeof fetch,
    );
    expect(balance).toBeNull();
  });
});

describe("parseHostedStreamEvent", () => {
  it("parses delta, done, tool_calls, and error events", () => {
    expect(parseHostedStreamEvent(sseFrame({ type: "delta", text: "hel" }))).toEqual({ type: "delta", text: "hel" });
    expect(parseHostedStreamEvent(sseFrame({
      type: "done",
      usage: { inputTokens: 12, outputTokens: 4 },
      costCents: 1,
      balanceCents: 999,
    }))).toEqual({
      type: "done",
      usage: { promptTokens: 12, completionTokens: 4 },
      costCents: 1,
      balanceCents: 999,
      searchCents: undefined,
      search: undefined,
    });
    expect(parseHostedStreamEvent(sseFrame({
      type: "tool_calls",
      calls: [{ id: "call_1", name: "polypad_get_token", arguments: { address: "0xabc" } }],
    }))).toEqual({
      type: "tool_calls",
      calls: [{ id: "call_1", name: "polypad_get_token", arguments: { address: "0xabc" } }],
      costCents: undefined,
      searchCents: undefined,
      balanceCents: undefined,
      search: undefined,
    });
    expect(parseHostedStreamEvent(sseFrame({ type: "error", message: "OpenAI is down." }))).toEqual({
      type: "error",
      message: "OpenAI is down.",
    });
  });

  it("parses citations events and search cost fields on done and tool_calls", () => {
    expect(parseHostedStreamEvent(sseFrame({
      type: "citations",
      provider: "OpenAI live search",
      citations: [
        { url: "https://example.com/a", title: "A" },
        { url: "javascript:alert(1)", title: "evil" },
        { url: "https://example.com/a", title: "A again" },
        { url: "not a url", title: "N" },
      ],
    }))).toEqual({
      type: "citations",
      provider: "OpenAI live search",
      citations: [{ url: "https://example.com/a", title: "A" }],
    });
    expect(parseHostedStreamEvent(sseFrame({
      type: "done",
      usage: { inputTokens: 100, outputTokens: 50 },
      costCents: 2,
      balanceCents: 9998,
      searchCents: 1,
      search: { webCalls: 2, xPosts: 0, xProfiles: 0 },
    }))).toEqual({
      type: "done",
      usage: { promptTokens: 100, completionTokens: 50 },
      costCents: 2,
      balanceCents: 9998,
      searchCents: 1,
      search: { webCalls: 2, xPosts: 0, xProfiles: 0 },
    });
  });

  it("ignores unknown events and malformed data", () => {
    expect(parseHostedStreamEvent(sseFrame({ type: "ping" }))).toBeNull();
    expect(parseHostedStreamEvent("data: not json\n\n")).toBeNull();
    expect(parseHostedStreamEvent("data: [DONE]\n\n")).toBeNull();
  });
});

describe("hostedChatMessages and toolResultsFromMessages", () => {
  it("sends chat history without tool-role messages", () => {
    expect(hostedChatMessages([
      { role: "system", content: "Be brief." },
      { role: "user", content: "hi" },
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "polypad_get_token", arguments: "{}" }] },
      { role: "tool", content: "result", toolCallId: "c1" },
    ])).toEqual([
      { role: "system", content: "Be brief." },
      { role: "user", content: "hi" },
      { role: "assistant", content: "" },
    ]);
  });

  it("collects tool results for a continuation turn", () => {
    expect(toolResultsFromMessages([
      { role: "user", content: "price?" },
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "polypad_get_token", arguments: "{}" }] },
      { role: "tool", content: "{\"price\": 1}", toolCallId: "c1" },
    ])).toEqual([{ id: "c1", output: "{\"price\": 1}" }]);
    expect(toolResultsFromMessages([{ role: "user", content: "hi" }])).toEqual([]);
  });
});

describe("hostedResponsesCompleter", () => {
  it("streams deltas to /stream and reports the done cost and balance", async () => {
    const seen: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
    const deltas: string[] = [];
    const complete = hostedResponsesCompleter({
      baseUrl: "https://polyagent.cloud",
      provider: getProvider("xai"),
      model: "gpt-5.2",
      getSessionToken: async () => "session-token",
      onDelta: (text) => {
        deltas.push(text);
      },
      fetchImpl: (async (url: string | URL, init?: RequestInit) => {
        seen.push({
          url: String(url),
          auth: (init?.headers as Record<string, string> | undefined)?.Authorization ?? null,
          body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
        });
        return sseResponse(
          sseFrame({ type: "delta", text: "Hosted " })
          + sseFrame({ type: "delta", text: "hello." })
          + sseFrame({ type: "done", usage: { inputTokens: 12, outputTokens: 4 }, costCents: 1, balanceCents: 999 }),
        );
      }) as typeof fetch,
    });
    const result = await complete([{ role: "user", content: "hi" }], []);
    expect(result.content).toBe("Hosted hello.");
    expect(result.usage).toEqual({ promptTokens: 12, completionTokens: 4 });
    expect(result.costCents).toBe(1);
    expect(result.balanceCents).toBe(999);
    expect(deltas).toEqual(["Hosted ", "hello."]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("https://polyagent.cloud/api/credits/chat/stream");
    expect(seen[0]?.auth).toBe("Bearer session-token");
    expect(seen[0]?.body.model).toBe("gpt-5.2");
    expect(seen[0]?.body.messages).toEqual([{ role: "user", content: "hi" }]);
    expect(seen[0]?.body.tools).toBeUndefined();
    expect(seen[0]?.body.toolResults).toBeUndefined();
  });

  it("sends tools and toolResults on continuation turns", async () => {
    const seen: Array<{ body: Record<string, unknown> }> = [];
    const complete = hostedResponsesCompleter({
      baseUrl: "https://polyagent.cloud",
      provider: getProvider("xai"),
      getSessionToken: async () => "session-token",
      fetchImpl: (async (_url: string | URL, init?: RequestInit) => {
        seen.push({ body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
        return sseResponse(sseFrame({ type: "done", usage: { inputTokens: 1, outputTokens: 1 }, costCents: 0, balanceCents: 5 }));
      }) as typeof fetch,
    });
    const result = await complete(
      [
        { role: "user", content: "price?" },
        { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "polypad_get_token", arguments: "{\"address\":\"0xabc\"}" }] },
        { role: "tool", content: "{\"price\": 1}", toolCallId: "c1" },
      ],
      [{ name: "polypad_get_token", description: "Get a token", parameters: { type: "object", properties: {} } }],
    );
    expect(result.content).toBe("");
    expect(seen[0]?.body.toolResults).toEqual([{ id: "c1", output: "{\"price\": 1}" }]);
    expect(seen[0]?.body.tools).toEqual([{
      name: "polypad_get_token",
      description: "Get a token",
      input_schema: { type: "object", properties: {} },
    }]);
    // Tool-role messages stay out of `messages`.
    expect(seen[0]?.body.messages).toEqual([
      { role: "user", content: "price?" },
      { role: "assistant", content: "" },
    ]);
  });

  it("returns tool_calls from the final event with object arguments", async () => {
    const complete = hostedResponsesCompleter({
      baseUrl: "https://polyagent.cloud",
      provider: getProvider("xai"),
      getSessionToken: async () => "session-token",
      fetchImpl: (async () =>
        sseResponse(sseFrame({
          type: "tool_calls",
          calls: [{ id: "call_1", name: "polypad_get_token", arguments: { address: "0xabc" } }],
        }))) as typeof fetch,
    });
    const result = await complete([{ role: "user", content: "price?" }], []);
    expect(result.toolCalls).toEqual([
      { id: "call_1", name: "polypad_get_token", arguments: "{\"address\":\"0xabc\"}" },
    ]);
    expect(result.content).toBe("");
  });

  it("throws the mid-stream error event as a plain-language failure", async () => {
    const complete = hostedResponsesCompleter({
      baseUrl: "https://polyagent.cloud",
      provider: getProvider("xai"),
      getSessionToken: async () => "session-token",
      fetchImpl: (async () =>
        sseResponse(
          sseFrame({ type: "delta", text: "partial " })
          + sseFrame({ type: "error", message: "OpenAI is unavailable right now." }),
        )) as typeof fetch,
    });
    await expect(complete([{ role: "user", content: "hi" }], [])).rejects.toThrow("OpenAI is unavailable right now.");
  });

  it("throws InsufficientBalanceError on 402 and never calls OpenAI", async () => {
    let calls = 0;
    const complete = hostedResponsesCompleter({
      baseUrl: "https://polyagent.cloud",
      provider: getProvider("xai"),
      getSessionToken: async () => "session-token",
      fetchImpl: (async () => {
        calls += 1;
        return new Response(JSON.stringify({ error: "insufficient_balance" }), { status: 402 });
      }) as typeof fetch,
    });
    await expect(complete([{ role: "user", content: "hi" }], [])).rejects.toBeInstanceOf(InsufficientBalanceError);
    await expect(complete([{ role: "user", content: "hi" }], [])).rejects.toMatchObject({ code: "insufficient_balance" });
    expect(calls).toBe(2);
  });

  it("reports OpenAI downtime as a 503 without debiting", async () => {
    const complete = hostedResponsesCompleter({
      baseUrl: "https://polyagent.cloud",
      provider: getProvider("xai"),
      getSessionToken: async () => "session-token",
      fetchImpl: (async () => new Response("upstream down", { status: 503 })) as typeof fetch,
    });
    await expect(complete([{ role: "user", content: "hi" }], [])).rejects.toThrow("OpenAI is unavailable");
  });

  it("surfaces the proxy's plain-language 503 when search is not set up yet", async () => {
    const complete = hostedResponsesCompleter({
      baseUrl: "https://polyagent.cloud",
      provider: getProvider("xai"),
      getSessionToken: async () => "session-token",
      fetchImpl: (async () => new Response(
        JSON.stringify({ error: "Web search isn't set up yet — it needs a search key. Set POLYAGENT_CREDITS_SEARCH_USD_PER_CALL." }),
        { status: 503 },
      )) as typeof fetch,
    });
    await expect(complete([{ role: "user", content: "hi" }], [])).rejects.toThrow("Web search isn't set up yet");
  });

  it("sends the search flags the user toggled, and nothing when both are off", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
      seen.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return sseResponse(sseFrame({ type: "done", usage: { inputTokens: 1, outputTokens: 1 }, costCents: 0, balanceCents: 5 }));
    }) as typeof fetch;
    const webOnly = hostedResponsesCompleter({
      baseUrl: "https://polyagent.cloud",
      provider: getProvider("xai"),
      webSearch: true,
      getSessionToken: async () => "session-token",
      fetchImpl,
    });
    await webOnly([{ role: "user", content: "hi" }], []);
    expect(seen[0]?.search).toBe("web");
    const both = hostedResponsesCompleter({
      baseUrl: "https://polyagent.cloud",
      provider: getProvider("xai"),
      webSearch: true,
      xSearch: true,
      getSessionToken: async () => "session-token",
      fetchImpl,
    });
    await both([{ role: "user", content: "hi" }], []);
    expect(seen[1]?.search).toBe("both");
    const neither = hostedResponsesCompleter({
      baseUrl: "https://polyagent.cloud",
      provider: getProvider("xai"),
      getSessionToken: async () => "session-token",
      fetchImpl,
    });
    await neither([{ role: "user", content: "hi" }], []);
    expect(seen[2]?.search).toBeUndefined();
  });

  it("returns citations and the metered search cost from a search turn", async () => {
    const complete = hostedResponsesCompleter({
      baseUrl: "https://polyagent.cloud",
      provider: getProvider("xai"),
      webSearch: true,
      getSessionToken: async () => "session-token",
      fetchImpl: (async () =>
        sseResponse(
          sseFrame({ type: "delta", text: "News: " })
          + sseFrame({
              type: "citations",
              provider: "OpenAI live search",
              citations: [{ url: "https://example.com/news", title: "Today's news" }],
            })
          + sseFrame({ type: "delta", text: "something happened." })
          + sseFrame({
              type: "done",
              usage: { inputTokens: 100, outputTokens: 50 },
              costCents: 2,
              balanceCents: 9998,
              searchCents: 1,
              search: { webCalls: 2, xPosts: 0, xProfiles: 0 },
            }),
        )) as typeof fetch,
    });
    const result = await complete([{ role: "user", content: "what is new?" }], []);
    expect(result.content).toBe("News: something happened.");
    expect(result.citations).toEqual([{ url: "https://example.com/news", title: "Today's news" }]);
    expect(result.costCents).toBe(2);
    expect(result.searchCents).toBe(1);
    expect(result.search).toEqual({ webCalls: 2, xPosts: 0, xProfiles: 0 });
    expect(result.balanceCents).toBe(9998);
  });

  it("requires a session instead of asking for an xAI key", async () => {
    const complete = hostedResponsesCompleter({
      baseUrl: "https://polyagent.cloud",
      provider: getProvider("xai"),
      getSessionToken: async () => null,
      fetchImpl: (async () => sseResponse(sseFrame({ type: "done" }))) as typeof fetch,
    });
    await expect(complete([{ role: "user", content: "hi" }], [])).rejects.toThrow("Sign in");
  });

  it("recognises the insufficient-balance marker", () => {
    expect(isInsufficientBalanceError(new InsufficientBalanceError())).toBe(true);
    expect(isInsufficientBalanceError(new Error("other"))).toBe(false);
  });
});
