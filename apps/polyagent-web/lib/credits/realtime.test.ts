import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryAccountStore } from "../account-store.ts";
import {
  billedMinutes,
  DEFAULT_REALTIME_MAX_MINUTES,
  DEFAULT_REALTIME_MODEL,
  endRealtimeSession,
  mintRealtimeSession,
  REALTIME_CALLS_URL,
  REALTIME_CLIENT_SECRETS_URL,
  realtimeConfigError,
  realtimeCostCents,
  realtimePricing,
  safetyIdentifier,
  type RealtimePricing,
} from "./realtime.ts";

const NOW = 1_700_000_100_000;
const ENV = {
  POLYAGENT_OPENAI_API_KEY: "sk-test-openai-key",
  POLYAGENT_CREDITS_REALTIME_ENABLED: "on",
  POLYAGENT_CREDITS_REALTIME_USD_PER_MINUTE: "0.10",
  POLYAGENT_CREDITS_REALTIME_MODEL: "gpt-realtime-2.1-mini",
  POLYAGENT_CREDITS_REALTIME_MAX_MINUTES: "5",
  POLYAGENT_CREDITS_MARKUP_BPS: "0",
};
const PRICING: RealtimePricing = {
  enabled: true,
  usdPerMinute: 0.1,
  model: DEFAULT_REALTIME_MODEL,
  maxMinutes: 5,
  markupBps: 0,
};

let userSeq = 0;

async function fundedStore(cents = 10_000): Promise<{ store: MemoryAccountStore; userId: string }> {
  userSeq += 1;
  const userId = `user-realtime-${userSeq}`;
  const store = new MemoryAccountStore();
  await store.putUser({ id: userId, email: `${userId}@example.com`, syncSalt: "salt", createdAt: NOW });
  await store.grantTrial(userId, cents, NOW);
  return { store, userId };
}

async function balanceOf(store: MemoryAccountStore, userId: string): Promise<number> {
  const found = await store.getCreditAccount(userId);
  return found?.balanceCents ?? -1;
}

function openAiOk(): typeof fetch {
  return async (input) => {
    assert.equal(String(input), REALTIME_CLIENT_SECRETS_URL);
    return new Response(
      JSON.stringify({ value: "ek_test_ephemeral", expires_at: NOW / 1000 + 60, session: { id: "sess_test" } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
}

describe("realtimePricing", () => {
  it("defaults OFF with price 0 — merging ships no new spend", () => {
    assert.deepEqual(realtimePricing({}), {
      enabled: false,
      usdPerMinute: 0,
      model: DEFAULT_REALTIME_MODEL,
      maxMinutes: DEFAULT_REALTIME_MAX_MINUTES,
      markupBps: 0,
    });
  });

  it("reads the flag, price, model, and block length", () => {
    assert.deepEqual(realtimePricing(ENV), PRICING);
  });

  it("needs exactly 'on' — 'true' or '1' do not enable it", () => {
    assert.equal(realtimePricing({ ...ENV, POLYAGENT_CREDITS_REALTIME_ENABLED: "true" }).enabled, false);
    assert.equal(realtimePricing({ ...ENV, POLYAGENT_CREDITS_REALTIME_ENABLED: "1" }).enabled, false);
  });

  it("falls back to the mini model when no model is set", () => {
    const { POLYAGENT_CREDITS_REALTIME_MODEL: _drop, ...rest } = ENV;
    assert.equal(realtimePricing(rest).model, DEFAULT_REALTIME_MODEL);
  });
});

describe("config gates", () => {
  it("503s naming the flag when off, and the price var when unpriced", () => {
    assert.match(realtimeConfigError(realtimePricing({})) ?? "", /isn't enabled yet/);
    assert.match(realtimeConfigError(realtimePricing({})) ?? "", /POLYAGENT_CREDITS_REALTIME_ENABLED/);
    const unpriced = realtimePricing({ ...ENV, POLYAGENT_CREDITS_REALTIME_USD_PER_MINUTE: "0" });
    assert.match(realtimeConfigError(unpriced) ?? "", /needs a price/);
    assert.match(realtimeConfigError(unpriced) ?? "", /POLYAGENT_CREDITS_REALTIME_USD_PER_MINUTE/);
    assert.equal(realtimeConfigError(PRICING), null);
  });
});

describe("realtimeCostCents / billedMinutes", () => {
  it("bills whole cents per minute, ceiled, with markup", () => {
    assert.equal(realtimeCostCents(1, PRICING), 10);
    assert.equal(realtimeCostCents(5, PRICING), 50);
    assert.equal(realtimeCostCents(0, PRICING), 0);
    // 5% markup on 10¢ is 10.5¢, ceiled to 11¢.
    assert.equal(realtimeCostCents(1, { ...PRICING, markupBps: 500 }), 11);
    // $0.105/min ceils to 11¢ for one minute — the server never undercharges.
    assert.equal(realtimeCostCents(1, { ...PRICING, usdPerMinute: 0.105 }), 11);
  });

  it("bills per started minute, minimum one", () => {
    assert.equal(billedMinutes(0), 1);
    assert.equal(billedMinutes(1), 1);
    assert.equal(billedMinutes(60), 1);
    assert.equal(billedMinutes(61), 2);
    assert.equal(billedMinutes(300), 5);
  });
});

describe("safetyIdentifier", () => {
  it("is a stable hash, never the raw user id", () => {
    assert.equal(safetyIdentifier("user-1"), safetyIdentifier("user-1"));
    assert.notEqual(safetyIdentifier("user-1"), safetyIdentifier("user-2"));
    assert.ok(!safetyIdentifier("user-1").includes("user-1"));
    assert.ok(safetyIdentifier("user-1").length <= 128);
  });
});

describe("mintRealtimeSession", () => {
  it("503s when the flag is off — before OpenAI is ever called", async () => {
    const { store, userId } = await fundedStore();
    let called = false;
    const result = await mintRealtimeSession(store, { POLYAGENT_OPENAI_API_KEY: "sk-test-openai-key" }, userId, {}, async () => {
      called = true;
      return new Response("{}", { status: 200 });
    }, NOW);
    assert.equal(result.status, 503);
    assert.match(String(result.body.error), /POLYAGENT_CREDITS_REALTIME_ENABLED/);
    assert.equal(called, false);
    assert.equal(await balanceOf(store, userId), 10_000);
  });

  it("503s when unpriced, and when the OpenAI key is missing", async () => {
    const { store, userId } = await fundedStore();
    const unpriced = await mintRealtimeSession(
      store, { ...ENV, POLYAGENT_CREDITS_REALTIME_USD_PER_MINUTE: "0" }, userId, {}, openAiOk(), NOW,
    );
    assert.equal(unpriced.status, 503);
    assert.match(String(unpriced.body.error), /POLYAGENT_CREDITS_REALTIME_USD_PER_MINUTE/);
    const noKey = await mintRealtimeSession(store, { ...ENV, POLYAGENT_OPENAI_API_KEY: undefined }, userId, {}, openAiOk(), NOW);
    assert.equal(noKey.status, 503);
    assert.match(String(noKey.body.error), /POLYAGENT_OPENAI_API_KEY/);
    assert.equal(await balanceOf(store, userId), 10_000);
  });

  it("400s on a model outside the allowlist (original gpt-realtime is deprecated)", async () => {
    const { store, userId } = await fundedStore();
    const result = await mintRealtimeSession(store, ENV, userId, { model: "gpt-realtime" }, openAiOk(), NOW);
    assert.equal(result.status, 400);
    assert.match(String(result.body.error), /gpt-realtime-2\.1-mini/);
    const full = await mintRealtimeSession(store, ENV, userId, { model: "gpt-realtime-2.1" }, openAiOk(), NOW);
    assert.equal(full.status, 200);
    assert.equal(full.body.model, "gpt-realtime-2.1");
  });

  it("mints an ephemeral key and reserves one block, returning the rate", async () => {
    const { store, userId } = await fundedStore();
    const result = await mintRealtimeSession(store, ENV, userId, {}, openAiOk(), NOW);
    assert.equal(result.status, 200);
    assert.equal(result.body.ephemeralKey, "ek_test_ephemeral");
    assert.equal(result.body.sessionId, "sess_test");
    assert.equal(result.body.minutesReserved, 5);
    assert.equal(result.body.reserveCents, 50);
    assert.equal(result.body.usdPerMinute, 0.1);
    assert.equal(result.body.balanceCents, 10_000 - 50);
    assert.equal(typeof result.body.requestId, "string");
    assert.equal(await balanceOf(store, userId), 10_000 - 50);
  });

  it("402s when the balance cannot cover one block — OpenAI never called", async () => {
    const { store, userId } = await fundedStore(40);
    let called = false;
    const result = await mintRealtimeSession(store, ENV, userId, {}, async () => {
      called = true;
      return new Response("{}", { status: 200 });
    }, NOW);
    assert.equal(result.status, 402);
    assert.equal(called, false);
    assert.equal(await balanceOf(store, userId), 40);
  });

  it("releases the reserve when OpenAI fails", async () => {
    const { store, userId } = await fundedStore();
    const failing = async (): Promise<Response> =>
      new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 });
    const result = await mintRealtimeSession(store, ENV, userId, {}, failing, NOW);
    assert.equal(result.status, 502);
    assert.match(String(result.body.error), /bad key/);
    assert.equal(await balanceOf(store, userId), 10_000);
  });

  it("mints against the GA client-secrets endpoint, not the deprecated sessions endpoint", async () => {
    const { store, userId } = await fundedStore();
    let sawUrl = "";
    let sawBody = "";
    const fetchImpl: typeof fetch = async (input, init) => {
      sawUrl = String(input);
      sawBody = typeof init?.body === "string" ? init.body : "";
      return new Response(JSON.stringify({ value: "ek_x", expires_at: NOW / 1000 + 60 }), { status: 200 });
    };
    const result = await mintRealtimeSession(store, ENV, userId, {}, fetchImpl, NOW);
    assert.equal(result.status, 200);
    assert.equal(sawUrl, REALTIME_CLIENT_SECRETS_URL);
    assert.ok(!sawUrl.includes("/sessions"));
    const sent = JSON.parse(sawBody) as { session: Record<string, unknown> };
    assert.equal(sent.session.type, "realtime");
    assert.equal(sent.session.model, DEFAULT_REALTIME_MODEL);
    assert.equal(typeof sent.session.instructions, "string");
    // The browser connects over WebRTC at /v1/realtime/calls, not here.
    assert.ok(REALTIME_CALLS_URL.endsWith("/v1/realtime/calls"));
  });

  it("lazy-settles a never-ended session at the full block on the next mint", async () => {
    const { store, userId } = await fundedStore();
    const first = await mintRealtimeSession(store, ENV, userId, { requestId: "req_realtime_expire" }, openAiOk(), NOW);
    assert.equal(first.status, 200);
    assert.equal(await balanceOf(store, userId), 10_000 - 50);
    // Six minutes later the first block is past its deadline.
    const second = await mintRealtimeSession(store, ENV, userId, {}, openAiOk(), NOW + 6 * 60_000);
    assert.equal(second.status, 200);
    // First session settled at the full 50¢, second reserved another 50¢.
    assert.equal(await balanceOf(store, userId), 10_000 - 50 - 50);
    const calls = await store.listHostedCalls(userId, 10);
    assert.equal(calls.filter((c) => c.kind === "realtime").length, 1);
    assert.equal(calls.find((c) => c.kind === "realtime")?.costCents, 50);
  });
});

describe("endRealtimeSession", () => {
  it("settles ceiled wall-clock minutes from the server clock and releases the rest", async () => {
    const { store, userId } = await fundedStore();
    const minted = await mintRealtimeSession(store, ENV, userId, {}, openAiOk(), NOW);
    assert.equal(minted.status, 200);
    // 90 seconds of talking bills 2 minutes (20¢); 30¢ comes back.
    const ended = await endRealtimeSession(store, ENV, userId, {
      requestId: minted.body.requestId,
      startedAtMs: NOW,
      inputTokens: 900,
      outputTokens: 1800,
    }, NOW + 90_000);
    assert.equal(ended.status, 200);
    assert.equal(ended.body.minutesBilled, 2);
    assert.equal(ended.body.costCents, 20);
    assert.equal(ended.body.balanceCents, 10_000 - 20);
    assert.equal(await balanceOf(store, userId), 10_000 - 20);
    const calls = await store.listHostedCalls(userId, 10);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, "realtime");
    assert.equal(calls[0].model, DEFAULT_REALTIME_MODEL);
    assert.equal(calls[0].inputTokens, 900);
    assert.equal(calls[0].outputTokens, 1800);
  });

  it("caps the settle at the reserved block when the session overruns", async () => {
    const { store, userId } = await fundedStore();
    const minted = await mintRealtimeSession(store, ENV, userId, {}, openAiOk(), NOW);
    const ended = await endRealtimeSession(store, ENV, userId, {
      requestId: minted.body.requestId,
    }, NOW + 60 * 60_000);
    assert.equal(ended.status, 200);
    assert.equal(ended.body.minutesBilled, 5);
    assert.equal(ended.body.costCents, 50);
    assert.equal(await balanceOf(store, userId), 10_000 - 50);
  });

  it("a second end is a 409 — no double settle", async () => {
    const { store, userId } = await fundedStore();
    const minted = await mintRealtimeSession(store, ENV, userId, {}, openAiOk(), NOW);
    const first = await endRealtimeSession(store, ENV, userId, { requestId: minted.body.requestId }, NOW + 30_000);
    assert.equal(first.status, 200);
    const second = await endRealtimeSession(store, ENV, userId, { requestId: minted.body.requestId }, NOW + 31_000);
    assert.equal(second.status, 409);
    assert.equal(second.body.costCents, 10);
    assert.equal(await balanceOf(store, userId), 10_000 - 10);
  });

  it("400s without a requestId, and 404s for another user's session", async () => {
    const { store, userId } = await fundedStore();
    const noId = await endRealtimeSession(store, ENV, userId, {}, NOW);
    assert.equal(noId.status, 400);
    const minted = await mintRealtimeSession(store, ENV, userId, {}, openAiOk(), NOW);
    const other = await endRealtimeSession(store, ENV, "user-realtime-other", { requestId: minted.body.requestId }, NOW + 10_000);
    assert.equal(other.status, 404);
  });

  it("falls back to the client-reported start when the server has no record, capped at the block", async () => {
    const { store, userId } = await fundedStore();
    // Reserve directly (no mint, so no in-process session entry).
    const reserved = await store.reserveCredits(userId, "req_realtime_fallback", 50, NOW);
    assert.equal(reserved.ok, true);
    const ended = await endRealtimeSession(store, ENV, userId, {
      requestId: "req_realtime_fallback",
      startedAtMs: NOW,
    }, NOW + 61_000);
    assert.equal(ended.status, 200);
    assert.equal(ended.body.minutesBilled, 2);
    assert.equal(ended.body.costCents, 20);
    assert.equal(await balanceOf(store, userId), 10_000 - 20);
  });

  it("bills the full block when no start time can be established at all", async () => {
    const { store, userId } = await fundedStore();
    await store.reserveCredits(userId, "req_realtime_nostart", 50, NOW);
    const ended = await endRealtimeSession(store, ENV, userId, { requestId: "req_realtime_nostart" }, NOW + 10_000);
    assert.equal(ended.status, 200);
    assert.equal(ended.body.minutesBilled, 5);
    assert.equal(ended.body.costCents, 50);
  });

  it("a cancelled mint that never connected releases the reserve", async () => {
    const { store, userId } = await fundedStore();
    const minted = await mintRealtimeSession(store, ENV, userId, {}, openAiOk(), NOW);
    const ended = await endRealtimeSession(store, ENV, userId, {
      requestId: minted.body.requestId, cancelled: true,
    }, NOW + 10_000);
    assert.equal(ended.status, 200);
    assert.equal(ended.body.cancelled, true);
    assert.equal(ended.body.costCents, 0);
    assert.equal(await balanceOf(store, userId), 10_000);
  });

  it("cancelling after the grace window, or with usage reported, settles normally", async () => {
    const { store, userId } = await fundedStore();
    const minted = await mintRealtimeSession(store, ENV, userId, {}, openAiOk(), NOW);
    const late = await endRealtimeSession(store, ENV, userId, {
      requestId: minted.body.requestId, cancelled: true,
    }, NOW + 31_000);
    assert.equal(late.status, 200);
    assert.equal(late.body.costCents, 10);
    assert.equal(await balanceOf(store, userId), 10_000 - 10);

    const minted2 = await mintRealtimeSession(store, ENV, userId, {}, openAiOk(), NOW + 60_000);
    const withUsage = await endRealtimeSession(store, ENV, userId, {
      requestId: minted2.body.requestId, cancelled: true, inputTokens: 100,
    }, NOW + 65_000);
    assert.equal(withUsage.status, 200);
    assert.equal(withUsage.body.costCents, 10);
  });
});
