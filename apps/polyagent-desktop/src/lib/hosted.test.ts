import { describe, expect, it } from "vitest";
import { getProvider } from "./router";
import {
  fetchHostedBalance,
  formatCreditBalance,
  hostedBalanceUrl,
  hostedChatUrl,
  hostedPayUrl,
  hostedResponsesCompleter,
  InsufficientBalanceError,
  isInsufficientBalanceError,
} from "./hosted";

function frame(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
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

function completedSse(text: string): string {
  return frame("response.completed", {
    response: {
      id: "resp_hosted_1",
      output: [{ type: "message", content: [{ type: "output_text", text }] }],
      usage: { input_tokens: 12, output_tokens: 4 },
    },
  });
}

describe("hosted urls", () => {
  it("uses the public origin and strips a trailing slash", () => {
    expect(hostedChatUrl("https://polyagent.cloud/")).toBe("https://polyagent.cloud/api/credits/chat");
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

describe("hostedResponsesCompleter", () => {
  it("posts the Responses payload to the proxy with the session token and no search tools", async () => {
    const seen: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
    const complete = hostedResponsesCompleter({
      baseUrl: "https://polyagent.cloud",
      provider: getProvider("xai"),
      getSessionToken: async () => "session-token",
      fetchImpl: (async (url: string | URL, init?: RequestInit) => {
        seen.push({
          url: String(url),
          auth: (init?.headers as Record<string, string> | undefined)?.Authorization ?? null,
          body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
        });
        return sseResponse(completedSse("Hosted hello."));
      }) as typeof fetch,
    });
    const result = await complete(
      [{ role: "user", content: "hi" }],
      [{ name: "memory_search", description: "Search notes", parameters: { type: "object", properties: {} } }],
    );
    expect(result.content).toBe("Hosted hello.");
    expect(result.usage).toEqual({ promptTokens: 12, completionTokens: 4 });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("https://polyagent.cloud/api/credits/chat");
    expect(seen[0]?.auth).toBe("Bearer session-token");
    expect(seen[0]?.body.model).toBe("grok-4.7");
    expect(seen[0]?.body.stream).toBe(true);
    // Plain chat only on hosted turns in v1: no function tools are sent.
    expect(seen[0]?.body.tools).toBeUndefined();
    expect(JSON.stringify(seen[0]?.body)).not.toContain("web_search");
    expect(JSON.stringify(seen[0]?.body)).not.toContain("x_search");
    expect(JSON.stringify(seen[0]?.body)).not.toContain("xai-api-key");
  });

  it("accepts the proxy's JSON completion and maps its usage", async () => {
    const deltas: string[] = [];
    const complete = hostedResponsesCompleter({
      baseUrl: "https://polyagent.cloud",
      provider: getProvider("xai"),
      getSessionToken: async () => "session-token",
      onDelta: (text) => {
        deltas.push(text);
      },
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            ok: true,
            text: "Hosted hello.",
            model: "grok-4.7",
            usage: { input_tokens: 12, output_tokens: 4 },
            costCents: 1,
            balanceCents: 999,
            requestId: "req_1",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch,
    });
    const result = await complete([{ role: "user", content: "hi" }], []);
    expect(result.content).toBe("Hosted hello.");
    expect(result.usage).toEqual({ promptTokens: 12, completionTokens: 4 });
    expect(result.toolCalls).toEqual([]);
    expect(deltas).toEqual(["Hosted hello."]);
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
      fetchImpl: (async () => sseResponse(completedSse("nope"))) as typeof fetch,
    });
    await expect(complete([{ role: "user", content: "hi" }], [])).rejects.toThrow("Sign in");
  });

  it("recognises the insufficient-balance marker", () => {
    expect(isInsufficientBalanceError(new InsufficientBalanceError())).toBe(true);
    expect(isInsufficientBalanceError(new Error("other"))).toBe(false);
  });
});
