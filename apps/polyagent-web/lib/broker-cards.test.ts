import assert from "node:assert/strict";
import test from "node:test";
import {
  approveCard,
  brokerFeeBps,
  buildPayCard,
  buildQuoteCard,
  buildReceiptCard,
  cancelCard,
  parsePayIntent,
} from "./broker-cards.ts";

const NOW = Date.parse("2026-12-14T16:00:00Z");
const QUOTE = JSON.stringify({
  amountInDisplay: "0.10 ETH",
  routes: [
    { aggregator: "KyberSwap", amountOutDisplay: "340.00 USDG", gasUsd: "0.20" },
    { aggregator: "Velora", amountOutDisplay: "342.10 USDG", gasUsd: "0.12" },
  ],
});

test("quote card is server-built from the tool result, fee off", () => {
  const card = buildQuoteCard(QUOTE, NOW, {});
  assert.ok(card);
  assert.equal(card.type, "quote");
  assert.equal(card.state, "pending_approval");
  assert.match(card.hero, /0\.10 ETH/);
  assert.equal(card.fees.broker_fee_bps, 0);
  assert.equal(card.fees.broker_fee_usd, "0.00");
  assert.equal(card.fees.network_estimate_usd, "0.20");
  assert.equal(Date.parse(card.expires_at!) - NOW, 60_000);
});

test("quote card refuses unusable results instead of inventing numbers", () => {
  assert.equal(buildQuoteCard("no json here", NOW, {}), null);
  assert.equal(buildQuoteCard(JSON.stringify({ routes: [] }), NOW, {}), null);
});

test("fee flag defaults off and clamps bad values", () => {
  assert.equal(brokerFeeBps("quote", {}), 0);
  assert.equal(brokerFeeBps("quote", { POLYAGENT_BROKER_FEE_BPS: "50" }), 50);
  assert.equal(
    brokerFeeBps("pay", { POLYAGENT_BROKER_FEE_BPS: "50", POLYAGENT_BROKER_FEE_BPS_PAY: "0" }),
    0,
  );
  assert.equal(brokerFeeBps("quote", { POLYAGENT_BROKER_FEE_BPS: "99999" }), 0);
});

test("pay intent parses name, amount, note; rejects junk", () => {
  assert.deepEqual(parsePayIntent("Pay Pilot Agent $25 for the logo job"), {
    recipientName: "Pilot Agent",
    amountUsd: "25.00",
    note: "the logo job",
  });
  assert.equal(parsePayIntent("pay everyone everything"), null);
  assert.equal(parsePayIntent("Pay Pilot Agent $99999"), null);
});

test("pay card carries honest trust state", () => {
  const card = buildPayCard(
    { recipientName: "Pilot Agent", amountUsd: "25.00", note: null },
    { verified: true, creditScore: null },
    NOW,
    {},
  );
  assert.equal(card.counterparty?.verified, true);
  assert.equal(card.counterparty?.credit_score, null);
  assert.equal(card.fees.broker_fee_usd, "0.00");
  const unknown = buildPayCard(
    { recipientName: "Stranger", amountUsd: "5.00", note: null },
    { verified: null, creditScore: null },
    NOW,
    {},
  );
  assert.equal(unknown.trust.safety_verdict, "unknown");
  assert.match(unknown.trust.safety_reason, /can't be undone/);
});

test("approve is idempotent and never executes", () => {
  const card = buildQuoteCard(QUOTE, NOW, {})!;
  const once = approveCard(card, NOW + 1000);
  assert.ok(once.ok);
  assert.equal(once.card.state, "approved");
  assert.equal(once.card.execution.tx_hash, null);
  assert.match(once.card.execution.note!, /nothing has moved/);
  const twice = approveCard(once.card, NOW + 2000);
  assert.ok(twice.ok);
  assert.equal(twice.card.execution.approved_at, once.card.execution.approved_at);
});

test("expired and blocked cards cannot be approved", () => {
  const card = buildQuoteCard(QUOTE, NOW, {})!;
  const expired = approveCard(card, NOW + 61_000);
  assert.equal(expired.ok, false);
  assert.equal(expired.card.state, "expired");
  const blocked = { ...card, trust: { ...card.trust, safety_verdict: "block" as const } };
  assert.equal(approveCard(blocked, NOW + 1000).ok, false);
});

test("cancel only from pending; receipt needs a real tx hash", () => {
  const card = buildQuoteCard(QUOTE, NOW, {})!;
  assert.equal(cancelCard(card).state, "cancelled");
  assert.equal(buildReceiptCard(card, "not-a-hash", NOW), null);
  const receipt = buildReceiptCard(card, `0x${"a".repeat(64)}`, NOW);
  assert.equal(receipt?.type, "receipt");
  assert.equal(receipt?.state, "done");
});
