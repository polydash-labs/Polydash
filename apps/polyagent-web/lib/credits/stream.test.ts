import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryAccountStore } from "../account-store.ts";
import { allowedModels, hostedPricing, reasoningEffortFor, runHostedChatStream } from "./hosted.ts";
import { wrapUntrustedToolResult } from "../injection-guard.ts";

const NOW = 1_700_000_100_000;
const ENV = {
  POLYAGENT_OPENAI_API_KEY: "openai-test-key",
  POLYAGENT_CREDITS_INPUT_USD_PER_MILLION: "2",
  POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION: "10",
  POLYAGENT_CREDITS_MARKUP_BPS: "0",
};

let userSeq = 0;

async function fundedStore(cents = 10_000): Promise<{ store: MemoryAccountStore; userId: string }> {
  userSeq += 1;
  const userId = `user-stream-${userSeq}`;
  const store = new MemoryAccountStore();
  await store.putUser({ id: userId, email: `${userId}@example.com`, syncSalt: "salt", createdAt: NOW });
  await store.grantTrial(userId, cents, NOW);
  return { store, userId };
}

/** A fake OpenAI Responses stream: the given SSE blocks, in order. */
function sseFetch(blocks: string[], onRequest?: (body: Record<string, unknown>) => void): typeof fetch {
  return (async (_url: string | URL, init?: RequestInit) => {
    if (onRequest) onRequest(JSON.parse(String(init?.body ?? "{}")));
    const stream = new ReadableStream({
      start(controller) {
        for (const block of blocks) {
          controller.enqueue(new TextEncoder().encode(`data: ${block}\n\n`));
        }
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
}

async function collectEvents(stream: ReadableStream<Uint8Array>): Promise<Array<Record<string, unknown>>> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events: Array<Record<string, unknown>> = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      for (const line of block.split("\n")) {
        if (line.startsWith("data:")) events.push(JSON.parse(line.slice(5).trim()) as Record<string, unknown>);
      }
      boundary = buffer.indexOf("\n\n");
    }
  }
  return events;
}

const COMPLETED = JSON.stringify({
  type: "response.completed",
  response: { usage: { input_tokens: 100, output_tokens: 50 } },
});

describe("hosted model allowlist (GET /api/credits/models)", () => {
  it("defaults to GPT-6.2 Sol, GPT-6.3 Astra Max power, GPT-6 Luna economy", () => {
    assert.deepEqual(allowedModels({}), {
      models: ["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6-luna"],
      default: "gpt-6.2-sol",
    });
  });

  it("reads the env list, dedupes, and keeps Sol as the default", () => {
    assert.deepEqual(
      allowedModels({ POLYAGENT_CREDITS_ALLOWED_MODELS: "gpt-6.3-astra, gpt-6.2-sol, gpt-6.3-astra" }),
      { models: ["gpt-6.3-astra", "gpt-6.2-sol"], default: "gpt-6.2-sol" },
    );
  });

  it("falls back to the first listed model when Sol is not listed", () => {
    assert.deepEqual(
      allowedModels({ POLYAGENT_CREDITS_ALLOWED_MODELS: "gpt-6-luna" }),
      { models: ["gpt-6-luna"], default: "gpt-6-luna" },
    );
  });

  it("per-model pricing: Sol, Astra, and Luna each meter at their own rate", () => {
    const env = { POLYAGENT_CREDITS_INPUT_USD_PER_MILLION: "1.75", POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION: "14" };
    // Table wins over the legacy env rates for known models.
    assert.equal(hostedPricing(env, "gpt-6.2-sol").inputUsdPerMillion, 2.0);
    assert.equal(hostedPricing(env, "gpt-6.2-sol").outputUsdPerMillion, 10.0);
    assert.equal(hostedPricing(env, "gpt-6.2-sol").cachedInputUsdPerMillion, 0.1);
    assert.equal(hostedPricing(env, "gpt-6.3-astra").inputUsdPerMillion, 8.0);
    assert.equal(hostedPricing(env, "gpt-6.3-astra").outputUsdPerMillion, 40.0);
    assert.equal(hostedPricing(env, "gpt-6.3-astra").cachedInputUsdPerMillion, 0.4);
    assert.equal(hostedPricing(env, "gpt-6-luna").inputUsdPerMillion, 0.1);
    assert.equal(hostedPricing(env, "gpt-6-luna").outputUsdPerMillion, 0.5);
    assert.equal(hostedPricing(env, "gpt-6-luna").cachedInputUsdPerMillion, 0.01);
    // gpt-4o-mini (economy until Dec 19, 2026) stays priced so an env
    // allowlist still naming it meters correctly until Jan 14, 2027.
    assert.equal(hostedPricing(env, "gpt-4o-mini").outputUsdPerMillion, 0.6);
    // Unknown allowlisted model falls back to the env rates.
    assert.equal(hostedPricing(env, "gpt-4o").inputUsdPerMillion, 1.75);
    assert.equal(hostedPricing(env, "gpt-4o").outputUsdPerMillion, 14);
  });
});

describe("hosted chat stream (POST /api/credits/chat/stream)", () => {
  it("402s before the first event when the balance cannot cover the reserve and never calls OpenAI", async () => {
    const store = new MemoryAccountStore();
    await store.putUser({ id: "user-broke", email: "broke@example.com", syncSalt: "salt", createdAt: NOW });
    let calls = 0;
    const result = await runHostedChatStream(
      store, ENV, "user-broke",
      { messages: [{ role: "user", content: "hello" }], requestId: "req-s402-1" },
      (async () => { calls += 1; return new Response("{}", { status: 200 }); }) as typeof fetch,
      NOW,
    );
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.status, 402);
    assert.equal(calls, 0);
  });

  it("503s when the OpenAI key is missing, and when an unpriced fallback model has no env pricing", async () => {
    const { store, userId } = await fundedStore();
    const noKey = await runHostedChatStream(store, {}, userId, { messages: [{ role: "user", content: "hello" }] }, fetch, NOW);
    assert.equal(noKey.ok, false);
    if (!noKey.ok) assert.equal(noKey.status, 503);
    const noPricing = await runHostedChatStream(store, { POLYAGENT_OPENAI_API_KEY: "sk-test", POLYAGENT_CREDITS_ALLOWED_MODELS: "gpt-4o" }, userId, { messages: [{ role: "user", content: "hello" }] }, fetch, NOW);
    assert.equal(noPricing.ok, false);
    if (!noPricing.ok) assert.equal(noPricing.status, 503);
  });

  it("400s a model that is not on the allowlist and never reserves", async () => {
    const { store, userId } = await fundedStore();
    let calls = 0;
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "hello" }], model: "gpt-4o", requestId: "req-s400-1" },
      (async () => { calls += 1; return new Response("{}", { status: 200 }); }) as typeof fetch,
      NOW,
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 400);
      assert.match(String(result.body.error), /gpt-4o/);
      assert.equal(calls, 0);
      assert.equal((await store.getCreditAccount(userId))?.balanceCents, 10_000);
    }
  });

  it("400s when messages are missing or malformed", async () => {
    const { store, userId } = await fundedStore();
    const empty = await runHostedChatStream(store, ENV, userId, { messages: [] }, fetch, NOW);
    assert.equal(empty.ok, false);
    if (!empty.ok) assert.equal(empty.status, 400);
    const wrong = await runHostedChatStream(store, ENV, userId, { messages: [{ role: "user" }] }, fetch, NOW);
    assert.equal(wrong.ok, false);
    if (!wrong.ok) assert.equal(wrong.status, 400);
  });

  it("streams deltas in order and settles on done from the final usage", async () => {
    const { store, userId } = await fundedStore();
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "hello" }], requestId: "req-sdone-1" },
      sseFetch([
        JSON.stringify({ type: "response.output_text.delta", delta: "hel" }),
        JSON.stringify({ type: "response.output_text.delta", delta: "lo" }),
        COMPLETED,
      ]),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    assert.deepEqual(events, [
      { type: "thinking" },
      { type: "delta", text: "hel" },
      { type: "delta", text: "lo" },
      { type: "done", usage: { inputTokens: 100, outputTokens: 50 }, costCents: 1, balanceCents: 9_999 },
    ]);
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 9_999);
  });

  it("emits a tool_calls final event with parsed arguments and settles that turn", async () => {
    const { store, userId } = await fundedStore();
    let sent: Record<string, unknown> = {};
    const result = await runHostedChatStream(
      store, ENV, userId,
      {
        messages: [{ role: "user", content: "what time is it in Paris?" }],
        tools: [{ name: "get_time", description: "Current time in a city.", input_schema: { type: "object", properties: { city: { type: "string" } } } }],
        requestId: "req-stools-1",
      },
      sseFetch([
        JSON.stringify({ type: "response.output_item.added", item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "get_time", arguments: "" } }),
        JSON.stringify({ type: "response.function_call_arguments.delta", item_id: "fc_1", delta: '{"city":"Paris"}' }),
        JSON.stringify({ type: "response.function_call_arguments.done", item_id: "fc_1", arguments: '{"city":"Paris"}' }),
        COMPLETED,
      ], (body) => { sent = body; }),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    assert.deepEqual(events, [
      { type: "thinking" },
      { type: "tool_calls", calls: [{ id: "call_1", name: "get_time", arguments: { city: "Paris" } }] },
    ]);
    // The turn's usage was still settled even though the reply is a tool call.
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 9_999);
    // The client-supplied tool def was mapped to the Responses API shape.
    assert.deepEqual(sent.tools, [
      { type: "function", name: "get_time", description: "Current time in a city.", parameters: { type: "object", properties: { city: { type: "string" } } } },
    ]);
    assert.equal(sent.stream, true);
  });

  it("passes toolResults back as function_call_output items on the continuation turn", async () => {
    const { store, userId } = await fundedStore();
    let sent: Record<string, unknown> = {};
    const result = await runHostedChatStream(
      store, ENV, userId,
      {
        messages: [{ role: "user", content: "what time is it in Paris?" }],
        toolResults: [{ id: "call_1", output: "14:32 in Paris", name: "get_time", arguments: '{"city":"Paris"}' }],
        requestId: "req-scont-1",
      },
      sseFetch([
        JSON.stringify({ type: "response.output_text.delta", delta: "It is 14:32." }),
        COMPLETED,
      ], (body) => { sent = body; }),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    await collectEvents(result.stream);
    // Stateless Responses API: the function_call item must be
    // replayed before its output or OpenAI ends the stream early
    // (Dec 13, 2026 live failure).
    assert.deepEqual((sent.input as unknown[]).slice(-2), [
      { type: "function_call", call_id: "call_1", name: "get_time", arguments: '{"city":"Paris"}' },
      { type: "function_call_output", call_id: "call_1", output: wrapUntrustedToolResult("get_time", "14:32 in Paris") },
    ]);
  });

  it("surfaces a bare upstream error event instead of a mystery early end", async () => {
    const { store, userId } = await fundedStore();
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "hello" }], requestId: "req-serr-bare" },
      sseFetch([
        JSON.stringify({ type: "response.output_text.delta", delta: "Checking…" }),
        JSON.stringify({ type: "error", code: "invalid_request", message: "No tool output found for function call call_1" }),
        "[DONE]",
      ]),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    const error = events.find((e) => e.type === "error");
    assert.ok(error);
    assert.match(String(error.message), /No tool output found/);
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 10_000);
  });

  it("emits an error event mid-stream and releases the reserve when OpenAI fails", async () => {
    const { store, userId } = await fundedStore();
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "hello" }], requestId: "req-serr-1" },
      sseFetch([
        JSON.stringify({ type: "response.output_text.delta", delta: "hel" }),
        JSON.stringify({ type: "response.failed", response: { error: { message: "model overloaded" } } }),
      ]),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    assert.equal(events[0].type, "thinking");
    assert.equal(events[1].type, "delta");
    assert.equal(events[2].type, "error");
    assert.match(String(events[2].message), /model overloaded/);
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 10_000);
  });

  it("emits an error event when OpenAI rejects the request, and releases the reserve", async () => {
    const { store, userId } = await fundedStore();
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "hello" }], requestId: "req-s502-1" },
      (async () => new Response(JSON.stringify({ error: { message: "bad model" } }), { status: 400 })) as typeof fetch,
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    assert.equal(events.at(-1)?.type, "error");
    assert.match(String(events.at(-1)?.message), /bad model/);
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 10_000);
  });

  it("releases the reserve when the stream ends without a completed event", async () => {
    const { store, userId } = await fundedStore();
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "hello" }], requestId: "req-strunc-1" },
      sseFetch([JSON.stringify({ type: "response.output_text.delta", delta: "hel" })]),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    assert.equal(events.at(-1)?.type, "error");
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 10_000);
  });

  it("emits an error event and releases the reserve when OpenAI sends no event within the first-event deadline", async () => {
    const { store, userId } = await fundedStore();
    // Upstream headers arrived, then silence forever: the watchdog —
    // not the platform, not the user — must end the turn.
    const hangFetch = (async () =>
      new Response(new ReadableStream({ start() { /* never enqueues */ } }), {
        status: 200, headers: { "content-type": "text/event-stream" },
      })) as typeof fetch;
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "hello" }], requestId: "req-watchdog-1" },
      hangFetch,
      NOW,
      undefined,
      { firstEventTimeoutMs: 60, heartbeatMs: 10_000 },
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    assert.equal(events.at(-1)?.type, "error");
    assert.match(String(events.at(-1)?.message), /took too long/);
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 10_000);
  });

  it("emits thinking events while waiting for the first event", async () => {
    const { store, userId } = await fundedStore();
    const delayedFetch = (async () => {
      const stream = new ReadableStream({
        start(controller) {
          setTimeout(() => {
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: "hi" })}\n\n`));
            controller.enqueue(new TextEncoder().encode(`data: ${COMPLETED}\n\n`));
            controller.close();
          }, 150);
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "hello" }], requestId: "req-thinking-1" },
      delayedFetch,
      NOW,
      undefined,
      { firstEventTimeoutMs: 5_000, heartbeatMs: 30 },
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    assert.equal(events[0]?.type, "thinking");
    assert.equal(events.find((e) => e.type === "delta")?.text, "hi");
    assert.equal(events.at(-1)?.type, "done");
  });

  it("streams thinking immediately, then an error event, when OpenAI headers never arrive", async () => {
    const { store, userId } = await fundedStore();
    const neverFetch = (() => new Promise(() => {})) as typeof fetch;
    const started = Date.now();
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "hello" }], requestId: "req-fetch-timeout-1" },
      neverFetch,
      NOW,
      undefined,
      { fetchTimeoutMs: 60, heartbeatMs: 20 },
    );
    // Stream returns at once (heartbeat flushes headers) instead of
    // blocking on upstream headers past the client's deadline.
    assert.equal(Date.now() - started < 2_000, true);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    assert.equal(events[0]?.type, "thinking");
    assert.equal(events.at(-1)?.type, "error");
    assert.match(String(events.at(-1)?.message), /too long/);
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 10_000);
  });

  it("heartbeats before slow upstream headers, then answers the photo in one line", async () => {
    const { store, userId } = await fundedStore();
    let headersArrived = false;
    const slowFetch = (async () => {
      await new Promise((r) => setTimeout(r, 250));
      headersArrived = true;
      return new Response(
        `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "**25**" })}\n\ndata: ${COMPLETED}\n\n`,
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    }) as typeof fetch;
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: [
        { type: "input_text", text: "Answer this photo in one line." },
        { type: "input_image", image_url: "data:image/jpeg;base64,/9j/2Q==" },
      ] }], requestId: "req-slow-vision-1" },
      slowFetch,
      NOW,
      undefined,
      { heartbeatMs: 30 },
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const reader = result.stream.getReader();
    const first = await reader.read();
    assert.equal(headersArrived, false);
    assert.match(new TextDecoder().decode(first.value), /"thinking"/);
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    assert.match(rest, /\*\*25\*\*/);
    assert.match(rest, /"done"/);
  });
});

describe("hosted chat stream input fallback (Responses-style input)", () => {
  it("accepts a plain string input as a user turn", async () => {
    const { store, userId } = await fundedStore();
    let sent: Record<string, unknown> = {};
    const result = await runHostedChatStream(
      store, ENV, userId,
      { input: "hello there", requestId: "req-sinput-1" },
      sseFetch([COMPLETED], (body) => { sent = body; }),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(sent.input, [{ role: "user", content: "hello there" }]);
    const events = await collectEvents(result.stream);
    assert.equal(events.at(-1)?.type, "done");
  });

  it("accepts a Responses item array and drops non-message items", async () => {
    const { store, userId } = await fundedStore();
    let sent: Record<string, unknown> = {};
    const result = await runHostedChatStream(
      store, ENV, userId,
      {
        input: [
          { role: "user", content: [{ type: "input_text", text: "first" }, { type: "input_text", text: "second" }] },
          { role: "assistant", content: "noted" },
          { type: "reasoning", summary: [] },
        ],
        requestId: "req-sinput-2",
      },
      sseFetch([COMPLETED], (body) => { sent = body; }),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(sent.input, [
      { role: "user", content: "first\nsecond" },
      { role: "assistant", content: "noted" },
    ]);
  });

  it("prefers an explicit messages list over input", async () => {
    const { store, userId } = await fundedStore();
    let sent: Record<string, unknown> = {};
    const result = await runHostedChatStream(
      store, ENV, userId,
      {
        messages: [{ role: "user", content: "from messages" }],
        input: "from input",
        requestId: "req-sinput-3",
      },
      sseFetch([COMPLETED], (body) => { sent = body; }),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(sent.input, [{ role: "user", content: "from messages" }]);
  });

  it("accepts an input carrying a photo and forwards it to the vision model", async () => {
    const { store, userId } = await fundedStore();
    let calls = 0;
    const result = await runHostedChatStream(
      store, ENV, userId,
      {
        input: [{ role: "user", content: [{ type: "input_text", text: "what is this?" }, { type: "input_image", image_url: "data:image/jpeg;base64,AAA" }] }],
        requestId: "req-sinput-4",
      },
      sseFetch([COMPLETED], () => { calls += 1; }),
      NOW,
    );
    assert.equal(result.ok, true);
    assert.equal(calls, 1);
    if (result.ok) await collectEvents(result.stream);
  });

  it("400s when neither messages nor input is usable", async () => {
    const { store, userId } = await fundedStore();
    const result = await runHostedChatStream(store, ENV, userId, { input: 42, requestId: "req-sinput-5" }, fetch, NOW);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 400);
  });
});

describe("hosted live search (POST /api/credits/chat/stream, search field)", () => {
  const SEARCH_ENV = {
    ...ENV,
    POLYAGENT_CREDITS_SEARCH_USD_PER_CALL: "0.01",
    POLYAGENT_CREDITS_X_SEARCH_USD_PER_POST: "0.005",
    POLYAGENT_CREDITS_X_SEARCH_USD_PER_PROFILE: "0.01",
  };

  it("503s with a plain-language 'not set up yet' message when search prices are missing — and never calls OpenAI", async () => {
    const { store, userId } = await fundedStore();
    let calls = 0;
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "what is new today?" }], search: "web", requestId: "req-search-503" },
      (async () => { calls += 1; return new Response("{}", { status: 200 }); }) as typeof fetch,
      NOW,
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 503);
      assert.match(String(result.body.error), /Web search isn't set up yet/);
      assert.match(String(result.body.error), /POLYAGENT_CREDITS_SEARCH_USD_PER_CALL/);
    }
    assert.equal(calls, 0);
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 10_000);
  });

  it("503s X search as unavailable even when the web price is set — OpenAI has no X search", async () => {
    const { store, userId } = await fundedStore();
    let calls = 0;
    const result = await runHostedChatStream(
      store, { ...ENV, POLYAGENT_CREDITS_SEARCH_USD_PER_CALL: "0.01" }, userId,
      { messages: [{ role: "user", content: "what is new on X?" }], search: "x", requestId: "req-search-503x" },
      (async () => { calls += 1; return new Response("{}", { status: 200 }); }) as typeof fetch,
      NOW,
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 503);
      assert.match(String(result.body.error), /X search isn't available/);
      assert.match(String(result.body.error), /OpenAI has no X search/);
    }
    assert.equal(calls, 0);
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 10_000);
  });

  it("sends web_search as a server-side tool, forwards citations, and settles tokens + search from the usage details", async () => {
    const { store, userId } = await fundedStore();
    let sent: Record<string, unknown> = {};
    const result = await runHostedChatStream(
      store, SEARCH_ENV, userId,
      { messages: [{ role: "user", content: "what is new today?" }], search: "web", requestId: "req-search-web" },
      sseFetch([
        JSON.stringify({ type: "response.output_text.delta", delta: "News: " }),
        JSON.stringify({
          type: "response.output_text.annotation.added",
          annotation: { type: "url_citation", url: "https://example.com/news", title: "Today's news" },
        }),
        JSON.stringify({ type: "response.output_text.delta", delta: "something happened." }),
        JSON.stringify({
          type: "response.completed",
          response: {
            usage: {
              input_tokens: 100,
              output_tokens: 50,
              server_side_tool_usage_details: { web_search_calls: 2, x_posts_fetched: 0, x_users_fetched: 0 },
            },
            citations: ["https://example.com/other"],
          },
        }),
      ], (body) => { sent = body; }),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    assert.deepEqual(events, [
      { type: "thinking" },
      { type: "delta", text: "News: " },
      { type: "delta", text: "something happened." },
      {
        type: "citations",
        provider: "OpenAI live search",
        citations: [
          { url: "https://example.com/news", title: "Today's news" },
          { url: "https://example.com/other", title: "" },
        ],
      },
      {
        type: "done",
        usage: { inputTokens: 100, outputTokens: 50 },
        // Tokens $0.0007 -> 1 cent; 2 web searches x $0.01 = $0.02 -> 2 cents.
        costCents: 3,
        balanceCents: 9_997,
        searchCents: 2,
        search: { webCalls: 2, xPosts: 0, xProfiles: 0 },
      },
    ]);
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 9_997);
    assert.deepEqual(sent.tools, [{ type: "web_search" }]);
  });

  it("503s an X search turn at the gate — the provider is never called, nothing is charged", async () => {
    const { store, userId } = await fundedStore();
    let calls = 0;
    const result = await runHostedChatStream(
      store, SEARCH_ENV, userId,
      { messages: [{ role: "user", content: "what is new on X?" }], search: "x", requestId: "req-search-x" },
      (async () => { calls += 1; return new Response("{}", { status: 200 }); }) as typeof fetch,
      NOW,
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 503);
      assert.match(String(result.body.error), /X search isn't available/);
    }
    assert.equal(calls, 0);
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 10_000);
  });

  it("402s when the balance covers the tokens but not the search reserve, and never calls OpenAI", async () => {
    const store = new MemoryAccountStore();
    await store.putUser({ id: "user-tight", email: "tight@example.com", syncSalt: "salt", createdAt: NOW });
    // Token reserve is 5 cents; the web search reserve adds 10 cents
    // (10 max calls x $0.01).
    await store.grantTrial("user-tight", 7, NOW);
    let calls = 0;
    const result = await runHostedChatStream(
      store, SEARCH_ENV, "user-tight",
      { messages: [{ role: "user", content: "hello" }], search: "web", requestId: "req-search-402" },
      (async () => { calls += 1; return new Response("{}", { status: 200 }); }) as typeof fetch,
      NOW,
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 402);
      assert.equal(result.body.reserveCents, 15);
    }
    assert.equal(calls, 0);
    assert.equal((await store.getCreditAccount("user-tight"))?.balanceCents, 7);
  });

  it("falls back to counting web_search_call items when OpenAI omits the usage details", async () => {
    const { store, userId } = await fundedStore();
    const result = await runHostedChatStream(
      store, SEARCH_ENV, userId,
      { messages: [{ role: "user", content: "what is new?" }], search: "web", requestId: "req-search-fb" },
      sseFetch([
        JSON.stringify({ type: "response.output_item.done", item: { type: "web_search_call", id: "ws_1" } }),
        JSON.stringify({ type: "response.output_text.delta", delta: "Found it." }),
        JSON.stringify({
          type: "response.completed",
          response: { usage: { input_tokens: 100, output_tokens: 50 } },
        }),
      ]),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    const done = events.at(-1) as Record<string, unknown>;
    assert.equal(done.type, "done");
    assert.equal(done.searchCents, 1);
    assert.deepEqual(done.search, { webCalls: 1, xPosts: 0, xProfiles: 0 });
  });

  it("503s a 'both' search turn too — X is half the ask, so the whole turn refuses honestly", async () => {
    const { store, userId } = await fundedStore();
    let calls = 0;
    const result = await runHostedChatStream(
      store, SEARCH_ENV, userId,
      { messages: [{ role: "user", content: "what is new on X and the web?" }], search: "both", requestId: "req-search-both" },
      (async () => { calls += 1; return new Response("{}", { status: 200 }); }) as typeof fetch,
      NOW,
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 503);
      assert.match(String(result.body.error), /X search isn't available/);
    }
    assert.equal(calls, 0);
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 10_000);
  });

  it("aborts the turn with an honest error when searches exceed the per-reply cap, and releases the reserve", async () => {
    const { store, userId } = await fundedStore();
    const result = await runHostedChatStream(
      store, { ...SEARCH_ENV, POLYAGENT_CREDITS_SEARCH_MAX_CALLS: "1" }, userId,
      { messages: [{ role: "user", content: "research everything" }], search: "web", requestId: "req-search-cap" },
      sseFetch([
        JSON.stringify({ type: "response.output_item.done", item: { type: "web_search_call", id: "ws_1" } }),
        JSON.stringify({ type: "response.output_item.done", item: { type: "web_search_call", id: "ws_2" } }),
        JSON.stringify({
          type: "response.completed",
          response: { usage: { input_tokens: 100, output_tokens: 50 } },
        }),
      ]),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    assert.equal(events.at(-1)?.type, "error");
    assert.match(String(events.at(-1)?.message), /more than 1 searches/);
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 10_000);
  });

  it("settles a search turn at zero search cost when the model never searches", async () => {
    const { store, userId } = await fundedStore();
    const result = await runHostedChatStream(
      store, SEARCH_ENV, userId,
      { messages: [{ role: "user", content: "hello" }], search: "web", requestId: "req-search-zero" },
      sseFetch([
        JSON.stringify({ type: "response.output_text.delta", delta: "hi" }),
        COMPLETED,
      ]),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    const done = events.at(-1) as Record<string, unknown>;
    assert.equal(done.type, "done");
    assert.equal(done.costCents, 1);
    assert.equal(done.searchCents, 0);
    assert.deepEqual(done.search, { webCalls: 0, xPosts: 0, xProfiles: 0 });
  });

  it("treats an unknown search value as no search — no gate, no tools", async () => {
    const { store, userId } = await fundedStore();
    let sent: Record<string, unknown> = {};
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "hello" }], search: "everything", requestId: "req-search-unk" },
      sseFetch([COMPLETED], (body) => { sent = body; }),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(sent.tools, undefined);
    const events = await collectEvents(result.stream);
    assert.equal(events.at(-1)?.type, "done");
  });

  it("includes the search cost in the tool_calls final event when the model also wants a function tool", async () => {
    const { store, userId } = await fundedStore();
    const result = await runHostedChatStream(
      store, SEARCH_ENV, userId,
      {
        messages: [{ role: "user", content: "search then check the time" }],
        search: "web",
        tools: [{ name: "get_time", description: "Current time.", input_schema: { type: "object", properties: {} } }],
        requestId: "req-search-tc",
      },
      sseFetch([
        JSON.stringify({ type: "response.output_item.added", item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "get_time", arguments: "" } }),
        JSON.stringify({
          type: "response.completed",
          response: {
            usage: {
              input_tokens: 100,
              output_tokens: 50,
              server_side_tool_usage_details: { web_search_calls: 1, x_posts_fetched: 0, x_users_fetched: 0 },
            },
          },
        }),
      ]),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    assert.deepEqual(events, [
      { type: "thinking" },
      {
        type: "tool_calls",
        calls: [{ id: "call_1", name: "get_time", arguments: {} }],
        costCents: 2,
        balanceCents: 9_998,
        searchCents: 1,
        search: { webCalls: 1, xPosts: 0, xProfiles: 0 },
      },
    ]);
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 9_998);
  });
});

describe("hosted chat stream cached-input pricing", () => {
  const CACHED_COMPLETED = JSON.stringify({
    type: "response.completed",
    response: {
      usage: {
        input_tokens: 1000,
        output_tokens: 500,
        input_tokens_details: { cached_tokens: 800 },
      },
    },
  });

  it("bills cached input at the cached rate when it is configured, and reports the cached count", async () => {
    const { store, userId } = await fundedStore();
    const result = await runHostedChatStream(
      store, { ...ENV, POLYAGENT_CREDITS_CACHED_INPUT_USD_PER_MILLION: "0.5" }, userId,
      { messages: [{ role: "user", content: "hello" }], requestId: "req-cache-1" },
      sseFetch([CACHED_COMPLETED]),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    const done = events.at(-1) as Record<string, unknown>;
    assert.equal(done.type, "done");
    assert.deepEqual(done.usage, { inputTokens: 1000, outputTokens: 500, cachedTokens: 800 });
    assert.equal(done.cachedInputBilledAtFullRate, undefined);
    // Uncached 200 x $2 + cached 800 x $0.50 + 500 x $10, per 1M =
    // $0.0058 -> 1 cent.
    assert.equal(done.costCents, 1);
  });

  it("bills cached input at the Sol table cached rate with no env var set — no full-rate flag", async () => {
    const { store, userId } = await fundedStore();
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "hello" }], requestId: "req-cache-2" },
      sseFetch([CACHED_COMPLETED]),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    const done = events.at(-1) as Record<string, unknown>;
    assert.equal(done.type, "done");
    assert.deepEqual(done.usage, { inputTokens: 1000, outputTokens: 500, cachedTokens: 800 });
    assert.equal(done.cachedInputBilledAtFullRate, undefined);
    // Sol: uncached 200 x $2 + cached 800 x $0.10 + 500 x $10, per 1M
    // = $0.00548 -> 1 cent.
    assert.equal(done.costCents, 1);
  });
});

describe("reasoning effort per mode (Dec 12, 2026 latency pass)", () => {
  it("guards effort by model so a wrong field never 400s a turn", () => {
    assert.equal(reasoningEffortFor("gpt-5.2", "none"), "none");
    assert.equal(reasoningEffortFor("gpt-5.2", "medium"), "medium");
    assert.equal(reasoningEffortFor("gpt-5.2", "high"), "high");
    // xhigh is never served: unbounded token burn against a fixed reserve.
    assert.equal(reasoningEffortFor("gpt-5.2", "xhigh"), undefined);
    assert.equal(reasoningEffortFor("gpt-5.2", "banana"), undefined);
    assert.equal(reasoningEffortFor("gpt-5.2", undefined), undefined);
    // Pre-GPT-5 models reject the reasoning field entirely.
    assert.equal(reasoningEffortFor("gpt-4o-mini", "none"), undefined);
    assert.equal(reasoningEffortFor("gpt-4o-mini", "medium"), undefined);
    // The economy pick (GPT-6 Luna) accepts "none" — fast chat stays fast.
    assert.equal(reasoningEffortFor("gpt-6-luna", "none"), "none");
    assert.equal(reasoningEffortFor("gpt-6-luna", "medium"), "medium");
    // GPT-6.2/6.3 (Jon's new default + Max power, Dec 12) reject "none"
    // with a 400 and default to medium: fast chat maps to "low", their
    // fastest setting — never omit (that would ride medium) or 400.
    assert.equal(reasoningEffortFor("gpt-6.2-sol", "none"), "low");
    assert.equal(reasoningEffortFor("gpt-6.3-astra", "none"), "low");
    assert.equal(reasoningEffortFor("gpt-6.2-sol", "medium"), "medium");
    assert.equal(reasoningEffortFor("gpt-6-sol", "none"), "none");
    // -pro variants floor at medium; original gpt-5 floors at low.
    assert.equal(reasoningEffortFor("gpt-5.2-pro", "none"), "medium");
    assert.equal(reasoningEffortFor("gpt-5.2-pro", "low"), "medium");
    assert.equal(reasoningEffortFor("gpt-5", "none"), "low");
  });

  it("streams ordinary chat on Sol at its fastest effort (low) with parallel tool calls", async () => {
    const { store, userId } = await fundedStore();
    let sent: Record<string, unknown> = {};
    const result = await runHostedChatStream(
      store, ENV, userId,
      {
        messages: [{ role: "user", content: "hello" }],
        tools: [{ name: "get_time", description: "Current time.", input_schema: { type: "object", properties: {} } }],
        requestId: "req-effort-none-1",
      },
      sseFetch([COMPLETED], (body) => { sent = body; }),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    await collectEvents(result.stream);
    assert.equal(sent.model, "gpt-6.2-sol");
    assert.deepEqual(sent.reasoning, { effort: "low" });
    assert.equal(sent.parallel_tool_calls, true);
  });

  it("streams research turns at medium effort when the client asks", async () => {
    const { store, userId } = await fundedStore();
    let sent: Record<string, unknown> = {};
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "research this" }], reasoning: "medium", requestId: "req-effort-med-1" },
      sseFetch([COMPLETED], (body) => { sent = body; }),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    await collectEvents(result.stream);
    assert.deepEqual(sent.reasoning, { effort: "medium" });
  });

  it("sends the fastest effort (none) for the economy model", async () => {
    const { store, userId } = await fundedStore();
    let sent: Record<string, unknown> = {};
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "hello" }], model: "gpt-6-luna", requestId: "req-effort-luna-1" },
      sseFetch([COMPLETED], (body) => { sent = body; }),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    await collectEvents(result.stream);
    assert.equal(sent.model, "gpt-6-luna");
    assert.deepEqual(sent.reasoning, { effort: "none" });
  });
});

describe("camera/photo vision input (Dec 22, 2026)", () => {
  const PHOTO = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
  it("forwards an attached photo to the vision model as input_image", async () => {
    const { store, userId } = await fundedStore();
    let sent: Record<string, unknown> = {};
    const result = await runHostedChatStream(store, ENV, userId, {
      model: "gpt-6.3-astra",
      messages: [{ role: "user", content: [{ type: "input_text", text: "Answer this photo in one line." }, { type: "input_image", image_url: PHOTO, detail: "high" }] }],
      requestId: "req-photo-1",
    }, sseFetch([JSON.stringify({ type: "response.output_text.delta", delta: "Using Max power (GPT-6.3 Astra) for this one.\n**60%**\nVisible text dump. No QR code." }), COMPLETED], (b) => { sent = b; }), NOW);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const events = await collectEvents(result.stream);
    assert.equal(events.at(-1)?.type, "done");
    assert.match(JSON.stringify(sent.input), /input_image/);
    assert.ok(JSON.stringify(sent.input).includes(PHOTO));
    // Scan guard: forced Luna, capped tokens, one bold line only.
    assert.equal(sent.model, "gpt-6-luna");
    assert.equal(sent.max_output_tokens, 60);
    assert.equal(events.filter((e) => e.type === "delta").map((e) => e.text).join(""), "**60%**");
  });
  it("rejects remote-URL and non-image data URLs without calling OpenAI", async () => {
    const { store, userId } = await fundedStore();
    for (const bad of ["https://example.com/x.jpg", "data:text/html;base64,PHNjcmlwdD4="]) {
      let calls = 0;
      const result = await runHostedChatStream(store, ENV, userId, {
        messages: [{ role: "user", content: [{ type: "input_image", image_url: bad }] }],
        requestId: `req-photo-bad-${calls}`,
      }, (async () => { calls += 1; return new Response("{}"); }) as typeof fetch, NOW);
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.status, 400);
      assert.equal(calls, 0);
    }
  });
});
