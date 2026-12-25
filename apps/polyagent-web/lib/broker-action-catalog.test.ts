import assert from "node:assert/strict";
import test from "node:test";
import {
  BROKER_ACTIONS,
  BROKER_ACTION_TOOLS,
  buildActionCard,
  parseActionIntent,
  validateActionArgs,
} from "./broker-action-catalog.ts";
import { approveCard, parseBrokerCard } from "./broker-cards.ts";
import { PREPARE_TOOLS, executePolypadPrepare, prepareCallForCard } from "./broker-signing.ts";
import { isApprovalClassPolypadTool, polypadActionPrompt } from "./polypad-actions.ts";

const NOW = Date.parse("2026-12-14T22:00:00Z");
const FUND = "0x7C1D31629AC68AebE83F230eDbc7eacFC26285ef";
const POOL = "0x4C87aff7009DE1c58E052FEe202349a10b28Be9c";
// Production fee env (Jon turned fees on Dec 14): quote 50bps,
// escrow 250, pay/fund 0, cap $25, free under $10, recipient set.
const FEE_ENV = {
  POLYAGENT_BROKER_FEE_BPS_QUOTE: "50",
  POLYAGENT_BROKER_FEE_BPS_ESCROW: "250",
  POLYAGENT_BROKER_FEE_BPS_PAY: "0",
  POLYAGENT_BROKER_FEE_BPS_FUND: "0",
  POLYAGENT_BROKER_FEE_CAP_USD: "25",
  POLYAGENT_BROKER_FEE_FREE_UNDER_USD: "10",
  POLYAGENT_BROKER_FEE_RECIPIENT: "0x1111111111111111111111111111111111111111",
};

const PR1_TOOLS = [
  "polypad_prepare_buy",
  "polypad_prepare_sell",
  "polypad_prepare_swap",
  "polypad_prepare_fund_mint",
  "polypad_prepare_nft_buy",
  "polypad_prepare_nft_create",
  "polypad_prepare_fund_create",
  "polypad_prepare_fund_mint_from_earnings",
  "polypad_prepare_fund_redeem",
  "polypad_prepare_token_launch",
  "x402_cross_chain_pay",
  "polypad_stake_stake",
  "polypad_stake_unstake",
  "polypad_stake_claim",
  "polypad_stake_create_pool",
  "polypad_prepare_stock_token_trade",
  // PR 2: Longbow lending + job claim.
  "polypad_prepare_longbow_supply",
  "polypad_prepare_longbow_borrow",
  "polypad_prepare_longbow_repay",
  "polypad_prepare_longbow_add_collateral",
  "polypad_prepare_longbow_withdraw_collateral",
  "polypad_prepare_longbow_close",
  "polypad_prepare_longbow_multiply",
  "polypad_prepare_longbow_stake_bow",
  "polypad_prepare_longbow_claim_rebate",
  "polypad_agent_earn_claim_job",
  // DLMM liquidity.
  "polypad_prepare_add_liquidity",
  "polypad_prepare_create_pool",
  "polypad_prepare_remove_liquidity",
  "polypad_prepare_claim_fees",
];

const VALID_INPUTS: Record<string, Record<string, unknown>> = {
  polypad_prepare_buy: { token: "POLYDASH", amountEth: "0.01", slippageBps: "1" },
  polypad_prepare_sell: { token: "POLYDASH", percentOfBalance: 50 },
  polypad_prepare_swap: { tokenIn: "ETH", tokenOut: "USDG", amountIn: "0.01" },
  polypad_prepare_fund_mint: { fund: FUND, quantity: 2 },
  polypad_prepare_nft_buy: { listingId: 12 },
  polypad_prepare_nft_create: {
    name: "My Collection",
    symbol: "MINE",
    imageUri: "https://example.com/art.png",
    maxSupply: 25,
    mintPriceEth: "0.001",
    royaltyBps: "10",
  },
  polypad_prepare_fund_create: { name: "My Growth Fund", symbol: "MGFUND", assets: "POLYDASH, ETH" },
  polypad_prepare_fund_mint_from_earnings: { fund: FUND, quantity: 2 },
  polypad_prepare_fund_redeem: { fund: FUND },
  polypad_prepare_token_launch: { name: "My Token", symbol: "MINE", creatorFeeBps: "1" },
  x402_cross_chain_pay: { url: "https://api.example.com/paid" },
  polypad_stake_stake: { pool: "Polydash Staking", amount: "100.5" },
  polypad_stake_unstake: { pool: POOL, all: true },
  polypad_stake_claim: { pool: "Polydash Staking" },
  polypad_stake_create_pool: {
    name: "My Pool",
    stakeToken: POOL,
    rewardToken: FUND,
    rewardAmount: "1000000",
    durationDays: 90,
  },
  polypad_prepare_stock_token_trade: {
    symbol: "aapl",
    side: "buy",
    amountUsd: "100",
    nonUsAttestation: true,
  },
  polypad_prepare_longbow_supply: { vault: "core", amountUsdg: "100" },
  polypad_prepare_longbow_borrow: { market: "ETH", amountUsdg: "100", collateralAmountEth: "0.1" },
  polypad_prepare_longbow_repay: { market: "ETH", all: true },
  polypad_prepare_longbow_add_collateral: { market: "ETH", amountEth: "0.1" },
  polypad_prepare_longbow_withdraw_collateral: { market: "ETH", amountEth: "0.05" },
  polypad_prepare_longbow_close: { market: "ETH" },
  polypad_prepare_longbow_multiply: { market: "ETH", borrowAmountUsdg: "100" },
  polypad_prepare_longbow_stake_bow: { amountBow: "100" },
  polypad_prepare_longbow_claim_rebate: { epoch: 3 },
  polypad_agent_earn_claim_job: { jobId: `0x${"a".repeat(64)}` },
  polypad_prepare_add_liquidity: { tokenX: POOL, tokenY: FUND, shape: "curve", rangeBins: 21, binStep: 25, amountX: "0.5", amountY: "100" },
  polypad_prepare_create_pool: { tokenX: POOL, tokenY: FUND, binStep: 25, activeId: 8388608 },
  polypad_prepare_remove_liquidity: { pool: POOL, percent: 100 },
  polypad_prepare_claim_fees: { pool: POOL },
};

test("catalog covers exactly the PR1+PR2 write tools, each with fields and plain copy", () => {
  assert.deepEqual([...BROKER_ACTION_TOOLS].sort(), [...PR1_TOOLS].sort());
  for (const def of BROKER_ACTIONS) {
    assert.ok(def.label && def.blurb && def.trustReason, def.tool);
    assert.ok(def.fields.length > 0, def.tool);
    assert.notEqual(def.verdict, "block" as never, `${def.tool} must never block`);
    // Dedicated-card tools are never duplicated in the generic catalog.
    assert.ok(
      !["polypad_pay_agent", "polypad_agent_earn_create_job"].includes(def.tool),
    );
  }
  const caution = BROKER_ACTIONS.filter((d) => d.verdict === "caution").map((d) => d.tool).sort();
  assert.deepEqual(caution, [
    "polypad_prepare_add_liquidity",
    "polypad_prepare_create_pool",
    "polypad_prepare_fund_create",
    "polypad_prepare_longbow_borrow",
    "polypad_prepare_longbow_multiply",
    "polypad_prepare_stock_token_trade",
    "polypad_prepare_token_launch",
    "x402_cross_chain_pay",
  ]);
});

test("every PR1 tool builds a pending card that parses and round-trips", () => {
  for (const tool of PR1_TOOLS) {
    const built = buildActionCard(tool, VALID_INPUTS[tool], NOW, FEE_ENV);
    assert.ok(built.ok, `${tool}: ${built.ok ? "" : built.error}`);
    if (!built.ok) continue;
    const card = built.card;
    assert.equal(card.type, "action");
    assert.equal(card.state, "pending_approval");
    assert.equal(card.action?.tool, tool);
    assert.ok(card.hero.length > 0);
    assert.ok((card.action?.rows.length ?? 0) > 0, `${tool} rows`);
    const parsed = parseBrokerCard(JSON.parse(JSON.stringify(card)));
    assert.ok(parsed, `${tool} parseBrokerCard (chat-sync path)`);
    assert.equal(parsed?.action?.tool, tool);
  }
});

test("validation rejects unknown tools, unknown/server-only fields, and bad values", () => {
  assert.equal(validateActionArgs("polypad_longbow_markets", {}).ok, false);
  assert.equal(validateActionArgs("polypad_prepare_swap", {}).ok, false);
  assert.equal(validateActionArgs("polypad_prepare_swap", { tokenIn: "ETH", tokenOut: "USDG", amountIn: "0.01" }).ok, true);
  assert.equal(validateActionArgs(null, {}).ok, false);
  // Server-only args can never come from the client.
  for (const key of ["from", "ref", "walletToken", "returnUrl", "confirmLarge", "chain", "factory"]) {
    const result = validateActionArgs("polypad_prepare_buy", {
      token: "POLYDASH",
      amountEth: "0.01",
      [key]: key === "confirmLarge" ? true : "x",
    });
    assert.equal(result.ok, false, key);
  }
  // Bad numbers / addresses / URLs.
  assert.equal(validateActionArgs("polypad_prepare_buy", { token: "X", amountEth: "-1" }).ok, false);
  assert.equal(validateActionArgs("polypad_prepare_buy", { token: "X", amountEth: "lots" }).ok, false);
  assert.equal(validateActionArgs("polypad_prepare_buy", { token: "X", amountEth: "0" }).ok, false);
  assert.equal(validateActionArgs("polypad_prepare_fund_redeem", { fund: "not-an-address" }).ok, false);
  assert.equal(validateActionArgs("x402_cross_chain_pay", { url: "http://api.example.com/paid" }).ok, false);
  assert.equal(validateActionArgs("x402_cross_chain_pay", { url: "not a url" }).ok, false);
  assert.equal(validateActionArgs("polypad_prepare_sell",
  "polypad_prepare_swap",
  "polypad_prepare_fund_mint", { token: "X", percentOfBalance: 101 }).ok, false);
  assert.equal(validateActionArgs("polypad_prepare_sell",
  "polypad_prepare_swap",
  "polypad_prepare_fund_mint", { token: "X", percentOfBalance: 0 }).ok, false);
  assert.equal(validateActionArgs("polypad_stake_stake", { pool: "P", amount: "1e5" }).ok, false);
  // A private-key-shaped value is refused, never forwarded.
  const keyLike = validateActionArgs("polypad_prepare_buy", {
    token: "ab".repeat(32),
    amountEth: "0.01",
  });
  assert.equal(keyLike.ok, false);
  // Cross-field rules.
  assert.equal(validateActionArgs("polypad_prepare_nft_buy", {}).ok, false);
  assert.equal(
    validateActionArgs("polypad_prepare_nft_buy", { listingId: 1, collection: POOL }).ok,
    false,
  );
  assert.equal(
    validateActionArgs("polypad_prepare_fund_create", { name: "F", symbol: "F" }).ok,
    false,
  );
  assert.equal(validateActionArgs("polypad_stake_unstake", { pool: POOL }).ok, false);
  // PR2 cross-field rules.
  assert.equal(validateActionArgs("polypad_prepare_longbow_supply", { vault: "eth", amountUsdg: "100" }).ok, false);
  assert.equal(validateActionArgs("polypad_prepare_longbow_supply", { vault: "core", amountEth: "0.1" }).ok, false);
  assert.equal(validateActionArgs("polypad_prepare_longbow_supply", { vault: "moon", amountUsdg: "1" }).ok, false);
  assert.equal(validateActionArgs("polypad_prepare_longbow_repay", { market: "ETH" }).ok, false);
  assert.equal(validateActionArgs("polypad_agent_earn_claim_job", { jobId: "0x1234" }).ok, false);
  assert.equal(validateActionArgs("polypad_prepare_longbow_claim_rebate", { epoch: 0 }).ok, false);
});

test("percent and ETH fields convert to tool units; rows stay plain", () => {
  const built = buildActionCard(
    "polypad_prepare_token_launch",
    { name: "My Token", symbol: "MINE", creatorFeeBps: "2.5", devBuyEth: "0.05" },
    NOW,
    FEE_ENV,
  );
  assert.ok(built.ok);
  if (!built.ok) return;
  assert.equal(built.card.action?.args.creatorFeeBps, 250);
  assert.equal(built.card.action?.args.devBuyEth, "50000000000000000");
  const rows = Object.fromEntries((built.card.action?.rows ?? []).map((r) => [r.label, r.value]));
  assert.equal(rows["Creator fee (%)"], "2.5%");
  assert.equal(rows["Buy some at launch (ETH, optional)"], "0.05 ETH");
});

test("stock token fails closed without non-US attestation, at build and at signing", () => {
  for (const input of [
    { symbol: "AAPL", side: "buy", amountUsd: "100" },
    { symbol: "AAPL", side: "buy", amountUsd: "100", nonUsAttestation: false },
    { symbol: "AAPL", side: "buy", amountUsd: "100", nonUsAttestation: "yes" },
  ]) {
    const built = buildActionCard("polypad_prepare_stock_token_trade", input, NOW, FEE_ENV);
    assert.equal(built.ok, false);
    if (!built.ok) assert.match(built.error, /not available to US persons/);
  }
  const built = buildActionCard(
    "polypad_prepare_stock_token_trade",
    VALID_INPUTS.polypad_prepare_stock_token_trade,
    NOW,
    FEE_ENV,
  );
  assert.ok(built.ok);
  if (!built.ok) return;
  assert.equal(built.card.action?.attested_non_us, true);
  assert.equal(built.card.action?.args.nonUsAttestation, undefined);
  assert.match(built.card.trust.safety_reason, /not available to US persons/);
  // Tampered stored card (attestation stripped) cannot prepare.
  const tampered = {
    ...built.card,
    state: "approved" as const,
    action: { ...built.card.action!, attested_non_us: false },
  };
  const call = prepareCallForCard(tampered);
  assert.ok("error" in call);
});

test("fee line is honest: $0.00 except the mapped known-USD stock trade fee", () => {
  // ETH/token amounts never get a guessed fee, even with fees ON.
  for (const tool of PR1_TOOLS.filter((t) => t !== "polypad_prepare_stock_token_trade")) {
    const built = buildActionCard(tool, VALID_INPUTS[tool], NOW, FEE_ENV);
    assert.ok(built.ok, tool);
    if (built.ok) assert.equal(built.card.fees.broker_fee_usd, "0.00", tool);
  }
  // Stock trade: known USD, trade rate 50bps, cap $25, free under $10.
  const stock = (amountUsd: string) =>
    buildActionCard(
      "polypad_prepare_stock_token_trade",
      { symbol: "AAPL", side: "buy", amountUsd, nonUsAttestation: true },
      NOW,
      FEE_ENV,
    );
  const hundred = stock("100");
  assert.ok(hundred.ok && hundred.card.fees.broker_fee_usd === "0.50");
  assert.ok(hundred.ok && hundred.card.fees.broker_fee_recipient === FEE_ENV.POLYAGENT_BROKER_FEE_RECIPIENT);
  const small = stock("5");
  assert.ok(small.ok && small.card.fees.broker_fee_usd === "0.00");
  const capped = stock("25000");
  assert.ok(capped.ok && capped.card.fees.broker_fee_usd === "25.00");
});

test("prepareCallForCard reads the stored card only; confirmLarge only after approval", () => {
  const built = buildActionCard(
    "polypad_prepare_buy",
    { token: "POLYDASH", amountEth: "2" },
    NOW,
    FEE_ENV,
  );
  assert.ok(built.ok);
  if (!built.ok) return;
  assert.match(built.card.warnings?.join(" ") ?? "", /Approving this card is your confirmation/);
  // Before approval: no confirmLarge is attached.
  const pending = prepareCallForCard(built.card);
  assert.ok(!("error" in pending) && pending.args.confirmLarge === undefined);
  // After the explicit approval tap: confirmLarge rides along.
  const approved = approveCard(built.card, NOW);
  assert.ok(approved.ok);
  if (!approved.ok) return;
  const call = prepareCallForCard(approved.card);
  assert.ok(!("error" in call));
  if (!("error" in call)) {
    assert.equal(call.tool, "polypad_prepare_buy");
    assert.equal(call.args.confirmLarge, true);
    assert.equal(call.args.amountEth, "2");
  }
  // Small buy never gets confirmLarge.
  const small = buildActionCard("polypad_prepare_buy", { token: "POLYDASH", amountEth: "0.01" }, NOW, FEE_ENV);
  assert.ok(small.ok);
  if (small.ok) {
    const smallApproved = approveCard(small.card, NOW);
    assert.ok(smallApproved.ok);
    if (smallApproved.ok) {
      const smallCall = prepareCallForCard(smallApproved.card);
      assert.ok(!("error" in smallCall) && smallCall.args.confirmLarge === undefined);
    }
  }
  // Tampered stored args fail closed instead of preparing.
  const tampered = {
    ...approved.card,
    action: { ...approved.card.action!, args: { token: "POLYDASH", amountEth: "-5" } },
  };
  assert.ok("error" in prepareCallForCard(tampered));
  const injected = {
    ...approved.card,
    action: { ...approved.card.action!, args: { token: "POLYDASH", amountEth: "0.01", from: POOL } },
  };
  assert.ok("error" in prepareCallForCard(injected));
});

test("caution actions need the extra confirmation tap; nothing blocks", () => {
  const built = buildActionCard("polypad_prepare_token_launch", VALID_INPUTS.polypad_prepare_token_launch, NOW, FEE_ENV);
  assert.ok(built.ok);
  if (!built.ok) return;
  const first = approveCard(built.card, NOW);
  assert.equal(first.ok, false);
  if (!first.ok) assert.equal(first.needsCautionConfirm, true);
  const second = approveCard(built.card, NOW, { cautionConfirmed: true });
  assert.ok(second.ok);
});

test("signing allowlist is exactly dedicated tools + catalog; others refused without a call", async () => {
  assert.deepEqual(
    [...PREPARE_TOOLS].sort(),
    [
      "polypad_agent_earn_create_job",
      "polypad_pay_agent",
      ...PR1_TOOLS,
    ].sort(),
  );
  let called = false;
  const refused = await executePolypadPrepare(
    "polypad_longbow_markets",
    {},
    "0x1111111111111111111111111111111111111111",
    (async () => {
      called = true;
      throw new Error("must not be called");
    }) as typeof fetch,
  );
  assert.ok("error" in refused);
  assert.equal(called, false);
});

test("intent routing opens the right form prefilled; questions stay chat", () => {
  const cases: Array<[string, string]> = [
    ["Buy 0.01 ETH of POLYDASH", "polypad_prepare_buy"],
    ["buy POLYDASH with 0.01 ETH", "polypad_prepare_buy"],
    ["Sell 50% of my POLYDASH", "polypad_prepare_sell"],
    ["Sell all of my OAK", "polypad_prepare_sell"],
    ["Swap 0.01 ETH for USDG", "polypad_prepare_swap"],
    ["Buy 2 shares of the fund 0x7C1D31629AC68AebE83F230eDbc7eacFC26285ef", "polypad_prepare_fund_mint"],
    ["Buy NFT listing 12", "polypad_prepare_nft_buy"],
    ["Mint an NFT from 0x4C87aff7009DE1c58E052FEe202349a10b28Be9c", "polypad_prepare_nft_buy"],
    ["Create an NFT collection", "polypad_prepare_nft_create"],
    ["Create a tokenized fund", "polypad_prepare_fund_create"],
    ["Redeem my fund shares", "polypad_prepare_fund_redeem"],
    ["Invest my earnings in a fund", "polypad_prepare_fund_mint_from_earnings"],
    ["Launch a token called Moon Cat (MCAT)", "polypad_prepare_token_launch"],
    ["Pay this x402 link: https://api.example.com/paid", "x402_cross_chain_pay"],
    ["Stake 100 in Polydash Staking", "polypad_stake_stake"],
    ["Unstake everything from the pool", "polypad_stake_unstake"],
    ["Claim my staking rewards", "polypad_stake_claim"],
    ["Create a staking pool", "polypad_stake_create_pool"],
    ["Buy $100 of AAPL stock", "polypad_prepare_stock_token_trade"],
    ["Sell TSLA stock tokens", "polypad_prepare_stock_token_trade"],
    ["All transactions", "picker"],
    ["Borrow 100 USDG on Longbow against my ETH", "polypad_prepare_longbow_borrow"],
    ["Repay my Longbow loan in full", "polypad_prepare_longbow_repay"],
    ["Supply 100 USDG to the Longbow core vault", "polypad_prepare_longbow_supply"],
    ["Add 0.1 ETH collateral", "polypad_prepare_longbow_add_collateral"],
    ["Withdraw all my collateral", "polypad_prepare_longbow_withdraw_collateral"],
    ["Close my Longbow position", "polypad_prepare_longbow_close"],
    ["Multiply my ETH on Longbow", "polypad_prepare_longbow_multiply"],
    ["Stake 100 BOW", "polypad_prepare_longbow_stake_bow"],
    ["Claim my Longbow rebate for epoch 3", "polypad_prepare_longbow_claim_rebate"],
    [`Claim this job 0x${"a".repeat(64)}`, "polypad_agent_earn_claim_job"],
  ];
  for (const [text, tool] of cases) {
    assert.equal(parseActionIntent(text)?.tool, tool, text);
  }
  assert.deepEqual(parseActionIntent("Buy 0.01 ETH of POLYDASH")?.prefill, {
    token: "POLYDASH",
    amountEth: "0.01",
  });
  assert.equal(parseActionIntent("Buy $100 of AAPL stock")?.prefill.symbol, "AAPL");
  assert.equal(parseActionIntent("Launch a token called Moon Cat (MCAT)")?.prefill.symbol, "MCAT");
  // Lookups and ordinary chat never become forms.
  for (const text of [
    "How do I stake POLYDASH?",
    "What is the price of POLYDASH?",
    "Tell me about the Polyfund",
    "Is Pilot Agent verified?",
    "Write me a poem about staking",
    "Buy groceries for dinner",
    "Sell my car",
  ]) {
    assert.equal(parseActionIntent(text), null, text);
  }
});

test("hosted prompt offers cards for PR1 features and never claims US stock availability", () => {
  const prompt = polypadActionPrompt(true);
  assert.match(prompt, /never say you can't do it in chat/);
  assert.match(prompt, /All transactions/);
  assert.match(prompt, /Stock tokens are not available to US persons/);
  assert.equal(isApprovalClassPolypadTool("x402_cross_chain_pay"), true);
});

test("DLMM cards render shape, range, and the fee line; intents route to them", () => {
  const built = buildActionCard("polypad_prepare_add_liquidity", VALID_INPUTS.polypad_prepare_add_liquidity, NOW, FEE_ENV);
  assert.ok(built.ok, built.ok ? "" : built.error);
  if (built.ok) {
    assert.match(built.card.hero, /DLMM/);
    assert.match(built.card.hero, /curve/);
    assert.match(built.card.hero, /21 bins/);
    const rows = built.card.action?.rows ?? [];
    assert.ok(rows.some((r) => r.label === "Shape" && /Curve/.test(r.value)), JSON.stringify(rows));
    assert.ok(rows.some((r) => r.label === "Range (bins)"), JSON.stringify(rows));
    assert.ok(built.card.warnings.some((w) => /Fee line:/.test(w)), JSON.stringify(built.card.warnings));
    assert.equal(built.card.fees.broker_fee_usd, '0.00');
  }
  assert.equal(parseActionIntent("add DLMM liquidity curve shape 21 bins")?.tool, "polypad_prepare_add_liquidity");
  assert.equal(parseActionIntent("create a DLMM pool")?.tool, "polypad_prepare_create_pool");
  assert.equal(parseActionIntent("remove my DLMM liquidity")?.tool, "polypad_prepare_remove_liquidity");
  assert.equal(parseActionIntent("claim my DLMM fees")?.tool, "polypad_prepare_claim_fees");
  assert.equal(parseActionIntent("what is DLMM liquidity?"), null);
});
