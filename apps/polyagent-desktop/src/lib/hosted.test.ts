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
    });
    expect(parseHostedStreamEvent(sseFrame({
      type: "tool_calls",
      calls: [{ id: "call_1", name: "polypad_get_token", arguments: { address: "0xabc" } }],
    }))).toEqual({
      type: "tool_calls",
      calls: [{ id: "call_1", name: "polypad_get_token", arguments: { address: "0xabc" } }],
    });
    expect(parseHostedStreamEvent(sseFrame({ type: "error", message: "xAI is down." }))).toEqual({
      type: "error",
      message: "xAI is down.",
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
    expect(seen[0]?.body.model).toBe("grok-4.7");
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
          + sseFrame({ type: "error", message: "xAI is unavailable right now." }),
        )) as typeof fetch,
    });
    await expect(complete([{ role: "user", content: "hi" }], [])).rejects.toThrow("xAI is unavailable right now.");
  });

  it("throws InsufficientBalanceError on 402 and never calls xAI", async () => {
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

  it("reports xAI downtime as a 503 without debiting", async () => {
    const complete = hostedResponsesCompleter({
      baseUrl: "https://polyagent.cloud",
      provider: getProvider("xai"),
      getSessionToken: async () => "session-token",
      fetchImpl: (async () => new Response("upstream down", { status: 503 })) as typeof fetch,
    });
    await expect(complete([{ role: "user", content: "hi" }], [])).rejects.toThrow("xAI is unavailable");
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
