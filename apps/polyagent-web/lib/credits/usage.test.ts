import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { MemoryAccountStore } from "../account-store.ts";
import { runHostedChat, runHostedChatStream } from "./hosted.ts";
import { runHostedImage, runHostedSpeak, runHostedTranscribe } from "./voice-image.ts";

/**
 * API-call tracking: every settled hosted call (chat, search inside a
 * chat turn, transcription, read-aloud, image, Polypad tool call) is
 * logged with kind, model, tokens, and cost, and the user and the
 * admin can read it back. Failed or cancelled calls cost $0 and are
 * never usage rows — the ledger already shows their reserve+release.
 */

const NOW = 1_700_000_200_000;

const CHAT_ENV = {
  POLYAGENT_OPENAI_API_KEY: "openai-test-key",
  POLYAGENT_CREDITS_INPUT_USD_PER_MILLION: "2",
  POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION: "10",
  POLYAGENT_CREDITS_MARKUP_BPS: "0",
  POLYAGENT_CREDITS_SEARCH_USD_PER_CALL: "0.01",
};

const VOICE_ENV = {
  POLYAGENT_OPENAI_API_KEY: "test-openai-key",
  POLYAGENT_CREDITS_STT_USD_PER_MINUTE: "0.006",
  POLYAGENT_CREDITS_TTS_USD_PER_MILLION_CHARS: "15",
  POLYAGENT_CREDITS_IMAGE_USD_PER_IMAGE: "0.042",
  POLYAGENT_CREDITS_MARKUP_BPS: "0",
};

let userSeq = 0;

async function fundedStore(cents = 10_000): Promise<{ store: MemoryAccountStore; userId: string }> {
  userSeq += 1;
  const userId = `user-usage-${userSeq}`;
  const store = new MemoryAccountStore();
  await store.putUser({ id: userId, email: `${userId}@example.com`, syncSalt: "salt", createdAt: NOW });
  await store.grantTrial(userId, cents, NOW);
  return { store, userId };
}

/** A fake OpenAI Responses stream: the given SSE blocks, in order. */
function sseFetch(blocks: string[]): typeof fetch {
  return (async () => {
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

async function drain(stream: ReadableStream<Uint8Array>): Promise<void> {
  const reader = stream.getReader();
  for (;;) {
    const { done } = await reader.read();
    if (done) break;
  }
}

describe("settle-with-usage (store)", () => {
  it("records the settled call with kind, model, tokens, and cost — and only once", async () => {
    const { store, userId } = await fundedStore();
    const reserved = await store.reserveCredits(userId, "req-usage-1", 100, NOW);
    assert.equal(reserved.ok, true);
    const settled = await store.settleCredits(userId, "req-usage-1", 3, 100, NOW, {
      kind: "chat", model: "gpt-5.2", inputTokens: 100, outputTokens: 50, cachedTokens: 40, searchCalls: 1,
    });
    assert.equal(settled.ok, true);
    assert.equal(settled.balanceAfterCents, 10_000 - 3);

    const calls = await store.listHostedCalls(userId);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].requestId, "req-usage-1");
    assert.equal(calls[0].kind, "chat");
    assert.equal(calls[0].model, "gpt-5.2");
    assert.equal(calls[0].inputTokens, 100);
    assert.equal(calls[0].outputTokens, 50);
    assert.equal(calls[0].cachedTokens, 40);
    assert.equal(calls[0].searchCalls, 1);
    assert.equal(calls[0].costCents, 3);
    assert.equal(calls[0].status, "settled");

    const totals = await store.hostedUsageTotals(userId);
    assert.deepEqual(totals, { calls: 1, costCents: 3, inputTokens: 100, outputTokens: 50 });

    // A replayed settle is a no-op — the call is logged once, not twice.
    const replay = await store.settleCredits(userId, "req-usage-1", 3, 100, NOW + 1000, {
      kind: "chat", model: "gpt-5.2", inputTokens: 100, outputTokens: 50,
    });
    assert.equal(replay.ok, false);
    assert.equal((await store.listHostedCalls(userId)).length, 1);
  });

  it("does not record a released (failed/cancelled) call", async () => {
    const { store, userId } = await fundedStore();
    await store.reserveCredits(userId, "req-usage-2", 100, NOW);
    await store.releaseReserve(userId, "req-usage-2", 100, NOW);
    assert.equal((await store.listHostedCalls(userId)).length, 0);
    assert.deepEqual(await store.hostedUsageTotals(userId), { calls: 0, costCents: 0, inputTokens: 0, outputTokens: 0 });
  });

  it("scopes calls per user and honours the limit", async () => {
    const { store, userId } = await fundedStore();
    const other = new MemoryAccountStore();
    await other.putUser({ id: "user-other", email: "other@example.com", syncSalt: "salt", createdAt: NOW });
    for (let index = 0; index < 3; index += 1) {
      await store.reserveCredits(userId, `req-scope-${index}`, 10, NOW + index);
      await store.settleCredits(userId, `req-scope-${index}`, 1, 10, NOW + index, { kind: "chat", model: "gpt-5.2", inputTokens: 10, outputTokens: 5 });
    }
    assert.equal((await store.listHostedCalls(userId, 1)).length, 1);
    // Newest first.
    assert.equal((await store.listHostedCalls(userId, 1))[0].requestId, "req-scope-2");
    assert.equal((await store.listHostedCalls("nobody")).length, 0);
  });

  it("logs a free Polypad tool call with the tool name as the model", async () => {
    const { store, userId } = await fundedStore();
    await store.recordHostedToolCall(userId, "polypad_what_can_i_do", NOW);
    const calls = await store.listHostedCalls(userId);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, "tool");
    assert.equal(calls[0].model, "polypad_what_can_i_do");
    assert.equal(calls[0].costCents, 0);
    assert.equal(calls[0].inputTokens, null);
    assert.equal(calls[0].outputTokens, null);
    const totals = await store.hostedUsageTotals(userId);
    assert.equal(totals.calls, 1);
    assert.equal(totals.costCents, 0);
  });

  it("adminStats aggregates usage by model and by kind", async () => {
    const { store, userId } = await fundedStore();
    await store.reserveCredits(userId, "req-adm-1", 100, NOW);
    await store.settleCredits(userId, "req-adm-1", 2, 100, NOW, { kind: "chat", model: "gpt-5.2", inputTokens: 100, outputTokens: 50 });
    await store.reserveCredits(userId, "req-adm-2", 100, NOW + 1);
    await store.settleCredits(userId, "req-adm-2", 1, 100, NOW + 1, { kind: "chat", model: "gpt-4o-mini", inputTokens: 200, outputTokens: 10 });
    await store.recordHostedToolCall(userId, "polypad_what_can_i_do", NOW + 2);
    const stats = await store.adminStats();
    assert.equal(stats.usage.calls, 3);
    assert.equal(stats.usage.costCents, 3);
    assert.equal(stats.usage.inputTokens, 300);
    assert.equal(stats.usage.outputTokens, 60);
    assert.deepEqual(stats.usage.byModel, [
      { model: "gpt-5.2", calls: 1, costCents: 2 },
      { model: "gpt-4o-mini", calls: 1, costCents: 1 },
      { model: "polypad_what_can_i_do", calls: 1, costCents: 0 },
    ]);
    assert.deepEqual(stats.usage.byKind, [
      { kind: "chat", calls: 2, costCents: 3 },
      { kind: "tool", calls: 1, costCents: 0 },
    ]);
  });
});

describe("chat usage (JSON + stream)", () => {
  it("logs a JSON chat turn with tokens, cached tokens, and search calls", async () => {
    const { store, userId } = await fundedStore();
    const fetchImpl = (async () => new Response(JSON.stringify({
      model: "gpt-5.2",
      output: [
        { type: "web_search_call" },
        { type: "message", content: [{ type: "output_text", text: "hi" }] },
      ],
      usage: { input_tokens: 100, output_tokens: 50, input_tokens_details: { cached_tokens: 40 } },
    }), { status: 200 })) as typeof fetch;
    const result = await runHostedChat(store, CHAT_ENV, userId, { input: "hello", requestId: "req-chat-1", search: "web" }, fetchImpl, NOW);
    assert.equal(result.status, 200);
    // 100 in + 50 out at $2/$10 per M = 1c, plus 1 web search at $0.01 = 1c.
    assert.equal(result.body.costCents, 2);
    const calls = await store.listHostedCalls(userId);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, "chat");
    assert.equal(calls[0].model, "gpt-5.2");
    assert.equal(calls[0].inputTokens, 100);
    assert.equal(calls[0].outputTokens, 50);
    assert.equal(calls[0].cachedTokens, 40);
    assert.equal(calls[0].searchCalls, 1);
    assert.equal(calls[0].costCents, 2);
  });

  it("logs a streamed chat turn and logs nothing when OpenAI fails", async () => {
    const { store, userId } = await fundedStore();
    const completed = JSON.stringify({
      type: "response.completed",
      response: { model: "gpt-5.2", usage: { input_tokens: 100, output_tokens: 50 } },
    });
    const result = await runHostedChatStream(
      store, CHAT_ENV, userId,
      { messages: [{ role: "user", content: "hello" }], requestId: "req-stream-1" },
      sseFetch([
        JSON.stringify({ type: "response.output_text.delta", delta: "hi" }),
        completed,
      ]),
      NOW,
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    await drain(result.stream);
    const calls = await store.listHostedCalls(userId);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, "chat");
    assert.equal(calls[0].model, "gpt-5.2");
    assert.equal(calls[0].inputTokens, 100);
    assert.equal(calls[0].outputTokens, 50);
    assert.equal(calls[0].costCents, 1);

    // A failed turn releases the reserve and leaves no usage row.
    const failing = (async () => new Response(JSON.stringify({ error: { message: "no usage left" } }), { status: 402 })) as typeof fetch;
    const failed = await runHostedChat(store, CHAT_ENV, userId, { input: "hello", requestId: "req-chat-fail" }, failing, NOW);
    assert.equal(failed.ok, false);
    assert.equal((await store.listHostedCalls(userId)).length, 1);
  });
});

describe("voice and image usage", () => {
  it("logs a transcription with the STT model and the settled cost", async () => {
    const { store, userId } = await fundedStore();
    const fetchImpl = (async () => new Response(JSON.stringify({ text: "hello there" }), { status: 200 })) as typeof fetch;
    const result = await runHostedTranscribe(store, VOICE_ENV, userId, {
      audioBase64: readFileSync(new URL("./fixtures/voice-3s.wav", import.meta.url)).toString("base64"),
      mimeType: "audio/wav",
      durationSeconds: 3,
    }, fetchImpl, NOW);
    assert.equal(result.ok, true);
    assert.equal(result.body.costCents, 1); // 3 s verified = 1 ceiled minute at $0.006/min
    const calls = await store.listHostedCalls(userId);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, "transcribe");
    assert.equal(calls[0].model, "gpt-4o-transcribe");
    assert.equal(calls[0].inputTokens, null);
    assert.equal(calls[0].costCents, 1);
  });

  it("logs a read-aloud with the TTS model and the settled cost", async () => {
    const { store, userId } = await fundedStore();
    const fetchImpl = (async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { "content-type": "audio/mpeg" } })) as typeof fetch;
    const text = "Hello there, this is a test.";
    const result = await runHostedSpeak(store, VOICE_ENV, userId, { text, voiceId: "eve", speed: 1 }, fetchImpl, NOW);
    assert.equal(result.ok, true);
    assert.equal(result.body.costCents, 1);
    const calls = await store.listHostedCalls(userId);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, "speak");
    assert.equal(calls[0].model, "tts-1");
    assert.equal(calls[0].costCents, 1);
  });

  it("logs an image with the image model and the flat per-image cost", async () => {
    const { store, userId } = await fundedStore();
    const fetchImpl = (async () => new Response(JSON.stringify({ data: [{ b64_json: "aGVsbG8=", mime_type: "image/jpeg" }] }), { status: 200 })) as typeof fetch;
    const result = await runHostedImage(store, VOICE_ENV, userId, { prompt: "draw me a red panda" }, fetchImpl, NOW);
    assert.equal(result.ok, true);
    assert.equal(result.body.costCents, 5);
    const calls = await store.listHostedCalls(userId);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, "image");
    assert.equal(calls[0].model, "gpt-image-1");
    assert.equal(calls[0].inputTokens, null);
    assert.equal(calls[0].costCents, 5);
  });
});
