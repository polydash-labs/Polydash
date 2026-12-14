import assert from "node:assert/strict";
import test from "node:test";
import {
  brokerFeeBps,
  computeBrokerFee,
  PROPOSED_BROKER_FEE_ENV,
  readBrokerFeeConfig,
} from "./broker-fees.ts";
import { buildEscrowCard, buildPayCard, buildQuoteCard } from "./broker-cards.ts";
import { brokerFeeStep, withBrokerFeeStep } from "./broker-signing.ts";

const NOW = Date.parse("2026-12-14T16:00:00Z");
const RECIPIENT = "0x2222222222222222222222222222222222222222";
const SIGNER = "0x1111111111111111111111111111111111111111";
// Simulated nonzero config — tests only. Production stays $0.00.
const ON = { ...PROPOSED_BROKER_FEE_ENV, POLYAGENT_BROKER_FEE_RECIPIENT: RECIPIENT };

test("production default: every card type is $0.00 with no env set", () => {
  for (const type of ["quote", "pay", "escrow", "fund", "receipt"] as const) {
    assert.equal(brokerFeeBps(type, {}), 0);
    assert.equal(computeBrokerFee(type, 1_000, {}).feeUsd, "0.00");
    assert.equal(computeBrokerFee(type, 1_000, {}).recipient, null);
  }
  const config = readBrokerFeeConfig({});
  assert.equal(config.capUsd, 25);
  assert.equal(config.freeUnderUsd, 10);
  assert.equal(config.recipient, null);
});

test("proposed config is a proposal only — it is not the default", () => {
  assert.equal(PROPOSED_BROKER_FEE_ENV.POLYAGENT_BROKER_FEE_BPS_QUOTE, "50");
  assert.equal(PROPOSED_BROKER_FEE_ENV.POLYAGENT_BROKER_FEE_BPS_PAY, "0");
  assert.equal(PROPOSED_BROKER_FEE_ENV.POLYAGENT_BROKER_FEE_BPS_ESCROW, "250");
  assert.equal(PROPOSED_BROKER_FEE_ENV.POLYAGENT_BROKER_FEE_BPS_FUND, "0");
  assert.equal(PROPOSED_BROKER_FEE_ENV.POLYAGENT_BROKER_FEE_CAP_USD, "25");
  assert.equal(PROPOSED_BROKER_FEE_ENV.POLYAGENT_BROKER_FEE_FREE_UNDER_USD, "10");
  assert.equal("POLYAGENT_BROKER_FEE_RECIPIENT" in PROPOSED_BROKER_FEE_ENV, false);
});

test("simulated on: bps math, per-type rates, pay/fund stay free", () => {
  // Quote 50 bps of $200 = $1.00; escrow 250 bps of $50 = $1.25.
  assert.equal(computeBrokerFee("quote", 200, ON).feeUsd, "1.00");
  assert.equal(computeBrokerFee("escrow", 50, ON).feeUsd, "1.25");
  assert.equal(computeBrokerFee("pay", 200, ON).feeUsd, "0.00");
  assert.equal(computeBrokerFee("fund", 200, ON).feeUsd, "0.00");
  assert.equal(computeBrokerFee("receipt", 200, ON).feeUsd, "0.00");
  const fee = computeBrokerFee("quote", 200, ON);
  assert.equal(fee.recipient, RECIPIENT);
  assert.match(fee.note!, /how Polyagent earns/);
});

test("simulated on: under $10 is free, $10 exactly is charged", () => {
  const waived = computeBrokerFee("escrow", 9.99, ON);
  assert.equal(waived.feeUsd, "0.00");
  assert.equal(waived.waivedUnderThreshold, true);
  assert.match(waived.note!, /No Polyagent fee under \$10/);
  assert.equal(computeBrokerFee("escrow", 10, ON).feeUsd, "0.25");
});

test("simulated on: fee is capped at $25 per transaction", () => {
  // 50 bps of $100,000 would be $500 — capped to $25.
  const fee = computeBrokerFee("quote", 100_000, ON);
  assert.equal(fee.feeUsd, "25.00");
  assert.equal(fee.capped, true);
  assert.match(fee.note!, /Capped at \$25\.00/);
  // Custom cap + threshold from env.
  const custom = { ...ON, POLYAGENT_BROKER_FEE_CAP_USD: "5", POLYAGENT_BROKER_FEE_FREE_UNDER_USD: "20" };
  assert.equal(computeBrokerFee("quote", 100_000, custom).feeUsd, "5.00");
  assert.equal(computeBrokerFee("quote", 15, custom).feeUsd, "0.00");
});

test("fail closed: nonzero rate without a valid recipient charges $0", () => {
  const noRecipient = { ...PROPOSED_BROKER_FEE_ENV };
  assert.equal(computeBrokerFee("quote", 200, noRecipient).feeUsd, "0.00");
  const badRecipient = { ...ON, POLYAGENT_BROKER_FEE_RECIPIENT: "not-an-address" };
  assert.equal(computeBrokerFee("quote", 200, badRecipient).feeUsd, "0.00");
  // Bad bps values clamp to off, never to a surprise fee.
  assert.equal(brokerFeeBps("quote", { POLYAGENT_BROKER_FEE_BPS_QUOTE: "99999" }), 0);
  assert.equal(brokerFeeBps("quote", { POLYAGENT_BROKER_FEE_BPS_QUOTE: "-5" }), 0);
  assert.equal(brokerFeeBps("quote", { POLYAGENT_BROKER_FEE_BPS_QUOTE: "abc" }), 0);
  // Per-type override beats the global rate, including an explicit 0.
  assert.equal(
    brokerFeeBps("pay", { POLYAGENT_BROKER_FEE_BPS: "50", POLYAGENT_BROKER_FEE_BPS_PAY: "0" }),
    0,
  );
  // Unknown USD value is never guessed.
  assert.equal(computeBrokerFee("quote", null, ON).feeUsd, "0.00");
  assert.equal(computeBrokerFee("fund", null, ON).feeUsd, "0.00");
});

test("cards freeze the quoted fee; default cards stay $0.00 with honest totals", () => {
  const trust = { verified: true, creditScore: 349 };
  const payOff = buildPayCard({ recipientName: "Pilot Agent", amountUsd: "25.00", note: null }, trust, NOW, {});
  assert.equal(payOff.fees.broker_fee_usd, "0.00");
  assert.equal(payOff.fields.total_usd, "25.00");

  const escrowOn = buildEscrowCard(
    { recipientName: "Pilot Agent", amountUsd: "50.00", task: "write 5 product descriptions" },
    trust,
    NOW,
    ON,
  );
  // Buyer pays price + broker fee on top; agent's share is unchanged.
  assert.equal(escrowOn.fees.broker_fee_usd, "1.25");
  assert.equal(escrowOn.fees.broker_fee_recipient, RECIPIENT);
  assert.equal(escrowOn.fields.total_usd, "51.25");
  assert.equal(escrowOn.fields.agent_receives_usd, "48.75");

  const quote = JSON.stringify({
    amountInDisplay: "0.10 ETH",
    tokenIn: { symbol: "ETH" },
    tokenOut: { symbol: "USDG" },
    best: "velora",
    bestAmountOutDisplay: "200.00 USDG",
    routes: [{ aggregator: "velora", amountOutDisplay: "200.00 USDG", gasUsd: "0.12" }],
  });
  const quoteOn = buildQuoteCard(quote, NOW, ON)!;
  assert.equal(quoteOn.fees.broker_fee_usd, "1.00");
  const quoteOff = buildQuoteCard(quote, NOW, {})!;
  assert.equal(quoteOff.fees.broker_fee_usd, "0.00");
});

test("fee signing step: none at $0, one USDG transfer when owed, fail closed without recipient", () => {
  const trust = { verified: true, creditScore: 349 };
  const off = buildEscrowCard(
    { recipientName: "Pilot Agent", amountUsd: "50.00", task: "write 5 product descriptions" },
    trust,
    NOW,
    {},
  );
  assert.equal(brokerFeeStep(off, SIGNER), null);
  assert.deepEqual(withBrokerFeeStep(off, SIGNER, []), []);

  const on = buildEscrowCard(
    { recipientName: "Pilot Agent", amountUsd: "50.00", task: "write 5 product descriptions" },
    trust,
    NOW,
    ON,
  );
  const step = brokerFeeStep(on, SIGNER);
  assert.ok(step && !("error" in step));
  if (step && !("error" in step)) {
    assert.equal(step.kind, "broker_fee");
    assert.equal(step.chain_id, 4663);
    assert.equal(step.value, "0");
    assert.match(step.description, /Polyagent fee of \$1\.25/);
    // transfer(recipient, 1.25 USDG = 1_250_000 base units)
    assert.ok(step.data.toLowerCase().includes(RECIPIENT.slice(2)));
    assert.ok(step.data.endsWith((1_250_000n).toString(16).padStart(64, "0")));
  }
  const orphaned = { ...on, fees: { ...on.fees, broker_fee_recipient: null } };
  const refused = brokerFeeStep(orphaned, SIGNER);
  assert.ok(refused && "error" in refused);
});
