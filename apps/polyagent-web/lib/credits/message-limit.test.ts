import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryAccountStore } from "../account-store.ts";
import {
  LOW_BALANCE_ERROR,
  MAX_MESSAGE_CHARS,
  MESSAGE_TOO_LONG_ERROR,
  runHostedChat,
  runHostedChatStream,
} from "./hosted.ts";

const NOW = 1_700_000_200_000;
const ENV = {
  POLYAGENT_OPENAI_API_KEY: "test-key",
  POLYAGENT_CREDITS_INPUT_USD_PER_MILLION: "2",
  POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION: "10",
  POLYAGENT_CREDITS_MARKUP_BPS: "0",
};

let seq = 0;
async function storeWith(cents: number): Promise<{ store: MemoryAccountStore; userId: string }> {
  seq += 1;
  const userId = `user-limit-${seq}`;
  const store = new MemoryAccountStore();
  await store.putUser({ id: userId, email: `${userId}@example.com`, syncSalt: "salt", createdAt: NOW });
  if (cents > 0) await store.grantTrial(userId, cents, NOW);
  return { store, userId };
}

const neverFetch = (async () => {
  throw new Error("OpenAI must not be called");
}) as typeof fetch;

describe("message length guard (Grok live test, Dec 13 2026)", () => {
  it("stream route rejects a >32k user message with a plain 400, no charge", async () => {
    const { store, userId } = await storeWith(10_000);
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "x".repeat(MAX_MESSAGE_CHARS + 1) }] },
      neverFetch, NOW,
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 400);
      assert.equal(result.body.error, MESSAGE_TOO_LONG_ERROR);
    }
    const account = await store.ensureCreditAccount(userId);
    assert.equal(account.balanceCents, 10_000);
  });

  it("JSON route rejects a >32k prompt the same way", async () => {
    const { store, userId } = await storeWith(10_000);
    const result = await runHostedChat(
      store, ENV, userId,
      { input: "x".repeat(50_000) },
      neverFetch, NOW,
    );
    assert.equal(result.ok, false);
    assert.equal(result.status, 400);
    assert.equal(result.body.error, MESSAGE_TOO_LONG_ERROR);
  });

  it("a long system prompt is not capped (only user messages are)", async () => {
    const { store, userId } = await storeWith(0);
    // $0 balance: reaches the reserve (402), proving the length guard
    // did not reject the system message first.
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [
        { role: "system", content: "s".repeat(MAX_MESSAGE_CHARS + 1) },
        { role: "user", content: "hi" },
      ] },
      neverFetch, NOW,
    );
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.status, 402);
  });
});

describe("low balance fails fast (Grok live test, Dec 13 2026)", () => {
  it("stream route 402s immediately at $0 with plain language, OpenAI never called", async () => {
    const { store, userId } = await storeWith(0);
    const started = Date.now();
    const result = await runHostedChatStream(
      store, ENV, userId,
      { messages: [{ role: "user", content: "hello" }] },
      neverFetch, NOW,
    );
    assert.ok(Date.now() - started < 5_000, "must fail fast, not hang on Thinking");
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 402);
      assert.equal(result.body.error, LOW_BALANCE_ERROR);
      assert.equal(result.body.balanceCents, 0);
    }
  });

  it("JSON route 402s the same way at $0", async () => {
    const { store, userId } = await storeWith(0);
    const result = await runHostedChat(store, ENV, userId, { input: "hello" }, neverFetch, NOW);
    assert.equal(result.ok, false);
    assert.equal(result.status, 402);
    assert.equal(result.body.error, LOW_BALANCE_ERROR);
  });
});
