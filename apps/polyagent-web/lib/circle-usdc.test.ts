import assert from "node:assert/strict";
import { test } from "node:test";
import { parseBrokerCard } from "./broker-cards.ts";
import {
  buildUsdcPayCard,
  buildUsdcReceiptCard,
  capRefusal,
  circleDemoGate,
  parseUsdcPayIntent,
  readCircleCaps,
  spentTodayFromCards,
} from "./circle-usdc.ts";
import { executeUsdcTransfer, type CircleClientLike } from "./circle-exec.ts";

const ADDR = "0x161824039a4b9e248b50ffae2fa5ce8e3ff337ba";
const HASH = `0x${"a".repeat(64)}`;
const NOW = Date.parse("2026-12-14T23:00:00Z");
const DEMO_ENV = {
  POLYAGENT_CIRCLE_DEMO_MODE: "testnet",
  CIRCLE_API_KEY: "TEST_API_KEY:id:secret",
  CIRCLE_ENTITY_SECRET: "entity-secret",
  CIRCLE_WALLET_ID: "wallet-1",
};

test("parses USDC pay intents, never plain USDG pay", () => {
  assert.deepEqual(parseUsdcPayIntent(`Pay 0.10 USDC to ${ADDR}`), {
    amountUsdc: "0.10",
    recipient: ADDR,
    note: null,
  });
  assert.deepEqual(parseUsdcPayIntent("Send 5 USDC to @pilot for the logo"), {
    amountUsdc: "5.00",
    recipient: "@pilot",
    note: "the logo",
  });
  assert.equal(parseUsdcPayIntent("Pay Pilot Agent 2 USDC")?.recipient, "Pilot Agent");
  assert.equal(parseUsdcPayIntent("Pay Pilot Agent $25"), null);
  assert.equal(parseUsdcPayIntent("Pay 0 USDC to @pilot"), null);
});

test("caps fail closed: per-payment, daily, expiry", () => {
  const caps = readCircleCaps({});
  assert.equal(caps.perPaymentUsdc, 1);
  assert.equal(caps.dailyUsdc, 5);
  assert.equal(capRefusal(caps, 0.1, 0, NOW), null);
  assert.match(capRefusal(caps, 2, 0, NOW)!, /per-payment cap/);
  assert.match(capRefusal(caps, 0.5, 4.8, NOW)!, /today's cap/);
  const expired = readCircleCaps({ POLYAGENT_CIRCLE_CAP_EXPIRES_AT: "2026-01-01T00:00:00Z" });
  assert.match(capRefusal(expired, 0.1, 0, NOW)!, /expired/);
});

test("demo gate: off by default, LIVE key refused", () => {
  assert.equal(circleDemoGate({}).on, false);
  assert.equal(circleDemoGate(DEMO_ENV).on, true);
  const live = circleDemoGate({ ...DEMO_ENV, CIRCLE_API_KEY: "LIVE_API_KEY:id:secret" });
  assert.equal(live.on, false);
  assert.match((live as { reason: string }).reason, /TEST key/);
});

test("card shows network, caps, fee line; over-cap card is blocked", () => {
  const recipient = {
    displayName: "Pilot Agent",
    address: ADDR,
    handle: "pilot-agent",
    agentId: 6,
    verified: true,
    creditScore: 349,
  };
  const card = buildUsdcPayCard(
    { amountUsdc: "0.10", recipient: "@pilot-agent", note: null },
    recipient,
    { caps: readCircleCaps({}), spentTodayUsdc: 0, gate: circleDemoGate(DEMO_ENV), now: NOW, env: {} },
  );
  assert.equal(card.type, "usdc_pay");
  assert.equal(card.fields.network, "Arc testnet");
  assert.equal(card.fees.broker_fee_usd, "0.00");
  assert.equal(card.trust.safety_verdict, "caution");
  assert.ok(parseBrokerCard(card));
  const over = buildUsdcPayCard(
    { amountUsdc: "2.00", recipient: "@pilot-agent", note: null },
    recipient,
    { caps: readCircleCaps({}), spentTodayUsdc: 0, gate: circleDemoGate(DEMO_ENV), now: NOW, env: {} },
  );
  assert.equal(over.trust.safety_verdict, "block");
  assert.match(over.warnings![0], /per-payment cap/);
});

test("spent today counts only submitted transfers", () => {
  const recipient = {
    displayName: "Pilot Agent", address: ADDR, handle: null,
    agentId: null, verified: null, creditScore: null,
  };
  const card = buildUsdcPayCard(
    { amountUsdc: "0.10", recipient: ADDR, note: null },
    recipient,
    { caps: readCircleCaps({}), spentTodayUsdc: 0, gate: circleDemoGate(DEMO_ENV), now: NOW, env: {} },
  );
  assert.equal(spentTodayFromCards([card], NOW), 0);
  const receipt = buildUsdcReceiptCard(card, HASH, "tx-1", NOW)!;
  assert.equal(spentTodayFromCards([receipt], NOW), 0.1);
  assert.equal(receipt.fields.explorer_url, `https://testnet.arcscan.app/tx/${HASH}`);
  assert.equal(buildUsdcReceiptCard(card, "not-a-hash", "tx-1", NOW), null);
});

function fakeClient(balance: string, states: string[]): CircleClientLike {
  let poll = 0;
  return {
    async getWalletTokenBalance() {
      return { data: { tokenBalances: [{ amount: balance, token: { id: "usdc-token", symbol: "USDC" } }] } };
    },
    async createTransaction() {
      return { data: { id: "circle-tx-1" } };
    },
    async getTransaction() {
      const state = states[Math.min(poll++, states.length - 1)];
      return { data: { transaction: { state, txHash: state === "COMPLETE" ? HASH : undefined } } };
    },
  };
}

test("execution: gate off and low balance refuse; COMPLETE returns hash", async () => {
  const off = await executeUsdcTransfer(
    { amountUsdc: "0.10", destinationAddress: ADDR, cardId: "c1" },
    { env: {}, client: fakeClient("20", ["COMPLETE"]) },
  );
  assert.equal(off.ok, false);
  const low = await executeUsdcTransfer(
    { amountUsdc: "0.10", destinationAddress: ADDR, cardId: "c1" },
    { env: DEMO_ENV, client: fakeClient("0.05", ["COMPLETE"]) },
  );
  assert.equal(low.ok, false);
  assert.match((low as { error: string }).error, /less than/);
  const done = await executeUsdcTransfer(
    { amountUsdc: "0.10", destinationAddress: ADDR, cardId: "c1" },
    { env: DEMO_ENV, client: fakeClient("20", ["QUEUED", "COMPLETE"]), sleep: async () => {} },
  );
  assert.deepEqual(done, { ok: true, circleTxId: "circle-tx-1", txHash: HASH });
  const failed = await executeUsdcTransfer(
    { amountUsdc: "0.10", destinationAddress: ADDR, cardId: "c1" },
    { env: DEMO_ENV, client: fakeClient("20", ["FAILED"]), sleep: async () => {} },
  );
  assert.equal(failed.ok, false);
});

test("same-second double approval: reservation counts, second is refused", async () => {
  const { MemoryAccountStore } = await import("./account-store.ts");
  const store = new MemoryAccountStore();
  const recipient = {
    displayName: "Pilot Agent", address: ADDR, handle: null,
    agentId: null, verified: null, creditScore: null,
  };
  // Daily cap $5, per-payment $5: two $3 payments each fit alone,
  // together they pass the daily cap.
  const caps = { perPaymentUsdc: 5, dailyUsdc: 5, expiresAt: null };
  const mk = () => buildUsdcPayCard(
    { amountUsdc: "3.00", recipient: ADDR, note: null },
    recipient,
    { caps, spentTodayUsdc: 0, gate: circleDemoGate(DEMO_ENV), now: NOW, env: {} },
  );
  const a = mk(); const b = mk();
  await store.putBrokerCard("u1", a, NOW);
  await store.putBrokerCard("u1", b, NOW);
  // Mirror the route: check + write executing reservation under lock.
  const reserve = (card: typeof a) => store.withBrokerCardLock("u1", async () => {
    const cards = await store.listBrokerCards("u1");
    const refusal = capRefusal(caps, 3, spentTodayFromCards(cards.filter((c) => c.card_id !== card.card_id), NOW), NOW);
    if (refusal) return refusal;
    await store.putBrokerCard("u1", { ...card, state: "executing" as const }, NOW);
    return null;
  });
  const [ra, rb] = await Promise.all([reserve(a), reserve(b)]);
  const results = [ra, rb];
  assert.equal(results.filter((r) => r === null).length, 1, "exactly one reservation succeeds");
  assert.match(results.find((r) => r !== null)!, /today's cap/);
  // Executing reservation alone counts toward spent today.
  assert.equal(spentTodayFromCards(await store.listBrokerCards("u1"), NOW), 3);
});
