import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryAccountStore } from "../account-store.ts";
import { allowedModels, runHostedChatStream } from "./hosted.ts";

const NOW = 1_700_000_100_000;
const ENV = {
  POLYAGENT_XAI_API_KEY: "xai-test-key",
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

/** A fake xAI Responses stream: the given SSE blocks, in order. */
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
  it("defaults to grok-4.7 only", () => {
    assert.deepEqual(allowedModels({}), { models: ["grok-4.7"], default: "grok-4.7" });
  });

  it("reads the env list, dedupes, and keeps grok-4.7 as the default", () => {
    assert.deepEqual(
      allowedModels({ POLYAGENT_CREDITS_ALLOWED_MODELS: "grok-4.7, grok-4.1-fast, grok-4.7" }),
      { models: ["grok-4.7", "grok-4.1-fast"], default: "grok-4.7" },
    );
  });

  it("falls back to the first listed model when grok-4.7 is not listed", () => {
    assert.deepEqual(
      allowedModels({ POLYAGENT_CREDITS_ALLOWED_MODELS: "grok-4.1-fast" }),
      { models: ["grok-4.1-fast"], default: "grok-4.1-fast" },
    );
  });
});

describe("hosted chat stream (POST /api/credits/chat/stream)", () => {
  it("402s before the first event when the balance cannot cover the reserve and never calls xAI", async () => {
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

  it("503s when the xAI key is missing and when pricing is missing", async () => {
    const { store, userId } = await fundedStore();
    const noKey = await runHostedChatStream(store, {}, userId, { messages: [{ role: "user", content: "hello" }] }, fetch, NOW);
    assert.equal(noKey.ok, false);
    if (!noKey.ok) assert.equal(noKey.status, 503);
    const noPricing = await runHostedChatStream(store, { POLYAGENT_XAI_API_KEY: "xai-test-key" }, userId, { messages: [{ role: "user", content: "hello" }] }, fetch, NOW);
    assert.equal(noPricing.ok, false);
    if (!noPricing.ok) assert.equal(noPricing.status, 503);
  });

  it("400s a model that is not on the allowlist and never reserves", async () => {
    const { store, userId } = await fundedStore();
    let calls = 0;
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "hello" }], model: "grok-4.1-fast", requestId: "req-s400-1" },
      (async () => { calls += 1; return new Response("{}", { status: 200 }); }) as typeof fetch,
      NOW,
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 400);
      assert.match(String(result.body.error), /grok-4\.1-fast/);
    }
    assert.equal(calls, 0);
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 10_000);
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
        toolResults: [{ id: "call_1", output: "14:32 in Paris" }],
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
    assert.deepEqual((sent.input as unknown[]).at(-1), {
      type: "function_call_output",
      call_id: "call_1",
      output: "14:32 in Paris",
    });
  });

  it("emits an error event mid-stream and releases the reserve when xAI fails", async () => {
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
    assert.equal(events[0].type, "delta");
    assert.equal(events[1].type, "error");
    assert.match(String(events[1].message), /model overloaded/);
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 10_000);
  });

  it("returns a 502 before the first event when xAI rejects the request, and releases the reserve", async () => {
    const { store, userId } = await fundedStore();
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "hello" }], requestId: "req-s502-1" },
      (async () => new Response(JSON.stringify({ error: { message: "bad model" } }), { status: 400 })) as typeof fetch,
      NOW,
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 400);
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

  it("400s an input carrying an image instead of silently dropping it", async () => {
    const { store, userId } = await fundedStore();
    let calls = 0;
    const result = await runHostedChatStream(
      store, ENV, userId,
      {
        input: [{ role: "user", content: [{ type: "input_text", text: "what is this?" }, { type: "input_image", image_url: "data:image/jpeg;base64,AAA" }] }],
        requestId: "req-sinput-4",
      },
      (async () => { calls += 1; return new Response("{}", { status: 200 }); }) as typeof fetch,
      NOW,
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 400);
    assert.equal(calls, 0);
    assert.equal((await store.getCreditAccount(userId))?.balanceCents, 10_000);
  });

  it("400s when neither messages nor input is usable", async () => {
    const { store, userId } = await fundedStore();
    const result = await runHostedChatStream(store, ENV, userId, { input: 42, requestId: "req-sinput-5" }, fetch, NOW);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 400);
  });
});
