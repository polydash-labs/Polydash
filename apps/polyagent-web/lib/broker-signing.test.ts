import assert from "node:assert/strict";
import test from "node:test";
import { MemoryAccountStore } from "./account-store.ts";
import {
  approveCard,
  buildEscrowCard,
  buildFundCard,
  buildPayCard,
  parseEscrowIntent,
  parseFundIntent,
  type BrokerCard,
} from "./broker-cards.ts";
import {
  escrowCreateArgs,
  escrowReleaseStep,
  executePolypadPrepare,
  parsePreparedAction,
  prepareCallForCard,
  verifySignedSteps,
} from "./broker-signing.ts";

const NOW = Date.parse("2026-12-14T16:00:00Z");
const SIGNER = "0x1111111111111111111111111111111111111111";
const AGENT_WALLET = "0x655E6F7B3392e20F77FFFA40Db2D755F0294065F";

const FUND = JSON.stringify({
  ok: true,
  fund: {
    name: "Polydash Growth Fund",
    symbol: "PDGFUND",
    fund: "0x7C1D31629AC68AebE83F230eDbc7eacFC26285ef",
    status: "raising",
    assets: ["polydash"],
    mintPriceWei: "10000000000000000",
    mintPriceDisplay: "0.01 ETH",
    shares: { minted: 2, burned: 0, maxSupply: 200 },
    raise: { capDisplay: "2 ETH", raisedDisplay: "0.02 ETH", progressPct: 1, deadline: "2026-12-17T06:20:20.000Z" },
    publicMintOpen: true,
    netValuePerShareDisplay: "0.00998 ETH",
    page: "https://polypad.family/funds/0x7C1D31629AC68AebE83F230eDbc7eacFC26285ef",
  },
});

test("escrow intent parses hire sentences and enforces $10–$100", () => {
  assert.deepEqual(parseEscrowIntent("Hire Pilot Agent $50 to write 5 product descriptions"), {
    recipientName: "Pilot Agent",
    amountUsd: "50.00",
    task: "write 5 product descriptions",
  });
  assert.equal(parseEscrowIntent("Hire Pilot Agent $5 to write the report please"), null);
  assert.equal(parseEscrowIntent("Hire Pilot Agent $500 to write the report please"), null);
  assert.equal(parseEscrowIntent("Hire Pilot Agent $50"), null);
  assert.equal(parseEscrowIntent("Pay Pilot Agent $50"), null);
});

test("escrow card shows the split: lock $50, agent $48.75, broker fee $0", () => {
  const card = buildEscrowCard(
    { recipientName: "Pilot Agent", amountUsd: "50.00", task: "write 5 product descriptions" },
    { verified: true, creditScore: 349, creditScoreBand: "New", displayName: "Pilot Agent", handle: "pilot-agent", agentId: 6, wallet: AGENT_WALLET },
    NOW,
    {},
  );
  assert.equal(card.type, "escrow");
  assert.equal(card.fields.escrow_fee_usd, "1.25");
  assert.equal(card.fields.agent_receives_usd, "48.75");
  assert.equal(card.fees.broker_fee_usd, "0.00");
  assert.match(card.fields.release_rule, /held safely in escrow/);
  assert.match(card.fields.release_rule, /72 hours/);
});

test("fund intent and card carry live numbers, risk line, caution gate", () => {
  assert.deepEqual(parseFundIntent("Buy 2 shares of the Polyfund"), { quantity: 2 });
  assert.deepEqual(parseFundIntent("Join the Polyfund"), { quantity: 1 });
  assert.equal(parseFundIntent("Buy 999 shares of the Polyfund"), null);
  const card = buildFundCard(FUND, 2, NOW, {})!;
  assert.equal(card.type, "fund");
  assert.equal(card.state, "pending_approval");
  assert.equal(card.fields.total_eth, "0.02 ETH");
  assert.equal(card.fields.shares_sold, "2 of 200 shares sold");
  assert.equal(card.fields.value_per_share, "0.00998 ETH");
  assert.match(card.fields.risk_line, /not a savings account/);
  assert.equal(card.fees.broker_fee_usd, "0.00");
  // Caution: approve needs the extra I-understand tap.
  assert.equal(approveCard(card, NOW + 1000).ok, false);
  assert.equal(approveCard(card, NOW + 1000, { cautionConfirmed: true }).ok, true);
});

test("ended or sold-out raise builds an expired card, never approvable", () => {
  const ended = buildFundCard(FUND, 1, Date.parse("2026-12-18T00:00:00Z"), {})!;
  assert.equal(ended.state, "expired");
  assert.match(ended.execution.note!, /raise has ended/);
  assert.equal(approveCard(ended, NOW).ok, false);
  const soldOut = buildFundCard(FUND.replace('"minted":2', '"minted":200'), 1, NOW, {})!;
  assert.equal(soldOut.state, "expired");
  assert.match(soldOut.execution.note!, /Sold out/);
  assert.equal(buildFundCard("no json", 1, NOW, {}), null);
});

test("prepare calls are built from stored card fields only", () => {
  const pay = buildPayCard(
    { recipientName: "Pilot Agent", amountUsd: "25.00", note: "logo" },
    { verified: true, creditScore: null, agentId: 6, wallet: AGENT_WALLET },
    NOW,
    {},
  );
  assert.deepEqual(prepareCallForCard(pay), {
    tool: "polypad_pay_agent",
    args: { recipient: "6", amountUsd: "25.00", note: "logo" },
  });
  const fund = buildFundCard(FUND, 3, NOW, {})!;
  assert.deepEqual(prepareCallForCard(fund), {
    tool: "polypad_prepare_fund_mint",
    args: { fund: "0x7C1D31629AC68AebE83F230eDbc7eacFC26285ef", quantity: 3 },
  });
  const escrow = buildEscrowCard(
    { recipientName: "Pilot Agent", amountUsd: "50.00", task: "write 5 product descriptions" },
    { verified: true, creditScore: null, wallet: AGENT_WALLET },
    NOW,
    {},
  );
  const args = escrowCreateArgs(escrow);
  assert.ok(!("error" in args));
  if (!("error" in args)) {
    assert.equal(args.priceUsd, "50.00");
    assert.equal(args.assignedAgentWallet, AGENT_WALLET);
  }
});

test("prepared steps are validated: chain, signer, target, value", () => {
  const good = JSON.stringify({
    ok: true,
    transactions: [
      { step: 1, kind: "mint", description: "Mint", chainId: 4663, from: SIGNER, to: AGENT_WALLET, data: "0x1234", value: "10000000000000000" },
    ],
    signing: { url: "https://polypad.family/sign?v=1" },
  });
  const parsed = parsePreparedAction(good, SIGNER);
  assert.ok(!("error" in parsed));
  if (!("error" in parsed)) assert.equal(parsed.steps[0].value, "10000000000000000");
  const wrongSigner = parsePreparedAction(good, AGENT_WALLET);
  assert.ok("error" in wrongSigner);
  const wrongChain = parsePreparedAction(good.replace("4663", "8453"), SIGNER);
  assert.ok("error" in wrongChain);
  const refused = parsePreparedAction(JSON.stringify({ ok: false, error: { message: "Insufficient balance" } }), SIGNER);
  assert.deepEqual(refused, { error: "Insufficient balance" });
});

test("prepare executor refuses tools outside the allowlist without calling", async () => {
  let called = false;
  const fetchImpl = (async () => {
    called = true;
    throw new Error("must not be called");
  }) as typeof fetch;
  // Longbow prepare tools are not catalogued yet (all-features PR 2).
  const result = await executePolypadPrepare("polypad_prepare_longbow_borrow", {}, SIGNER, fetchImpl);
  assert.ok("error" in result);
  assert.equal(called, false);
});

test("release step targets the escrow contract with release(jobId)", () => {
  const escrow = buildEscrowCard(
    { recipientName: "Pilot Agent", amountUsd: "50.00", task: "write 5 product descriptions" },
    { verified: true, creditScore: null, displayName: "Pilot Agent", wallet: AGENT_WALLET },
    NOW,
    {},
  );
  escrow.execution.job_id = `0x${"b".repeat(64)}`;
  const step = escrowReleaseStep(escrow, SIGNER);
  assert.ok(!("error" in step));
  if (!("error" in step)) {
    assert.equal(step.to, "0x4fce4b5f7f3ce323861883a2449b172ca792918b");
    assert.equal(step.value, "0");
    assert.ok(step.data.endsWith("b".repeat(64)));
    assert.match(step.description, /48\.75/);
  }
});

function rpcFetch(receipt: unknown, tx: unknown): typeof fetch {
  return (async (_url: string, init: { body: string }) => {
    const { method } = JSON.parse(init.body) as { method: string };
    return {
      ok: true,
      json: async () => ({ result: method === "eth_getTransactionReceipt" ? receipt : tx }),
    };
  }) as unknown as typeof fetch;
}

test("receipt verification: match passes, pending waits, mismatch never passes", async () => {
  const steps = [
    { kind: "mint", description: "Mint", chain_id: 4663, from: SIGNER, to: AGENT_WALLET, data: "0x12", value: "100" },
  ];
  const hash = `0x${"a".repeat(64)}`;
  const ok = await verifySignedSteps(
    steps, [hash], "https://rpc.example",
    rpcFetch({ status: "0x1" }, { from: SIGNER, to: AGENT_WALLET, value: "0x64" }),
  );
  assert.deepEqual(ok, { ok: true });
  const pending = await verifySignedSteps(steps, [hash], "https://rpc.example", rpcFetch(null, null));
  assert.ok(!pending.ok && pending.pending);
  const mismatch = await verifySignedSteps(
    steps, [hash], "https://rpc.example",
    rpcFetch({ status: "0x1" }, { from: AGENT_WALLET, to: AGENT_WALLET, value: "0x64" }),
  );
  assert.ok(!mismatch.ok && !mismatch.pending);
  const reverted = await verifySignedSteps(
    steps, [hash], "https://rpc.example",
    rpcFetch({ status: "0x0" }, { from: SIGNER, to: AGENT_WALLET, value: "0x64" }),
  );
  assert.ok(!reverted.ok && /failed on-chain/.test(reverted.error));
});

test("broker cards store server-side per account, isolated by user", async () => {
  const store = new MemoryAccountStore();
  const card: BrokerCard = buildFundCard(FUND, 1, NOW, {})!;
  await store.putBrokerCard("user-1", card, NOW);
  assert.equal((await store.getBrokerCard("user-1", card.card_id))?.card_id, card.card_id);
  assert.equal(await store.getBrokerCard("user-2", card.card_id), null);
  const approved = approveCard(card, NOW + 1000, { cautionConfirmed: true });
  assert.ok(approved.ok);
  if (approved.ok) await store.putBrokerCard("user-1", approved.card, NOW + 1000);
  assert.equal((await store.getBrokerCard("user-1", card.card_id))?.state, "approved");
});
