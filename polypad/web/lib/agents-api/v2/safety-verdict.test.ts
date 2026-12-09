// Live safety verdict for fund buys — unit tests.
// Run from the repo root:  npx tsx lib/agents-api/v2/safety-verdict.test.ts
// No network, no DB, no RPC: every live read is stubbed through the
// VerdictDeps seams. The vectors mirror the live checks: a graduated,
// allowlisted, Sourcify-verified launch token with a cheap round trip
// passes; a pre-graduation token, a non-allowlisted token, an
// unsimulatable buy, or a >15% round-trip loss blocks; a 5–15% round trip,
// an unconfirmed lock, an unanswered Sourcify check, or a creator holding
// >25% cautions. Fail-closed is the point: an allowlist read that throws
// blocks instead of passing.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, makeCtx, type Ctx } from './core';
import { TOOLS, visibleTools, visibleToolCount } from './tools';
import {
  decideVerdict, safetyVerdictForFundBuy,
  CREATOR_HOLDING_CAUTION_PCT, ROUND_TRIP_BLOCK_BPS, ROUND_TRIP_CAUTION_BPS,
  type VerdictDeps,
} from './safety-verdict';
import type { LaunchInfo } from './launches';

const TOKEN = '0x2d8d6F4A93AcD7a916A5a654ec8b690bA3B3EAdd'; // STATICS (batch 6)
const HOOK = '0x00000000000000000000000000000000000000aa';
const LAUNCH = '0x00000000000000000000000000000000000000bb';
const FUND = '0x00000000000000000000000000000000000000cc';
const FEED = '0x00000000000000000000000000000000000000dd';

function ctx(): Ctx {
  const client = {
    readContract: async () => { throw new Error('no rpc in tests'); },
  } as never;
  return makeCtx(client);
}

function makeLaunch(overrides: Partial<LaunchInfo> = {}): LaunchInfo {
  return {
    launch: LAUNCH as `0x${string}`,
    token: TOKEN as `0x${string}`,
    factoryId: 'phase6',
    hook: HOOK as `0x${string}`,
    name: 'Statics',
    symbol: 'STATICS',
    imageUri: '',
    description: '',
    creator: '0x00000000000000000000000000000000000000ee' as `0x${string}`,
    creatorFeeBps: 200,
    creatorPayoutWallet: '0x00000000000000000000000000000000000000ee' as `0x${string}`,
    phase: 4,
    phaseName: 'graduated',
    spotPriceWei: 0n,
    realEthRaisedWei: 0n,
    graduationThresholdWei: 0n,
    tokensSoldWei: 0n,
    curveSupplyWei: 0n,
    totalSupplyWei: 1000000n * 10n ** 18n,
    launchTime: 0,
    devBuyTokensWei: 0n,
    totalCommittedWei: 0n,
    socialLinks: [],
    agentLaunched: true,
    progressPct: 100,
    ...overrides,
  };
}

function protectionsStub(creatorHoldingsPct = 5) {
  return async () => ({
    ok: true,
    token: TOKEN,
    launch: LAUNCH,
    name: 'Statics',
    symbol: 'STATICS',
    met: 3,
    of: 5,
    checks: [
      { id: 'liquidity_locked', status: 'met', title: 'Liquidity', plain: 'The token has graduated.' },
      { id: 'creator_holdings', status: 'info', title: 'Creator holdings', plain: `The creator wallet holds ${creatorHoldingsPct}% of the supply right now.` },
      { id: 'creator_vesting', status: 'not_met', title: 'Creator token vesting', plain: 'No creator tokens are locked in a vesting vault.' },
    ],
    plainSummary: 'STATICS: 3 of 5 on-chain protection checks are met.',
  });
}

/** Quote stub: buy 0.01 ETH -> 1000 TOK; sell-back returns sellBackWei. */
function quoteStub(sellBackWei: string, buyOk = true) {
  return async (_c: Ctx, input: Record<string, unknown>) => {
    const tokenIn = String(input.tokenIn ?? '');
    if (tokenIn === 'ETH') {
      if (!buyOk) return { ok: true, best: null, bestAmountOut: null, bestAmountOutDisplay: null };
      return { ok: true, best: 'velora', bestAmountOut: '1000000000000000000000', bestAmountOutDisplay: '1000 STATICS' };
    }
    return { ok: true, best: 'velora', bestAmountOut: sellBackWei, bestAmountOutDisplay: `${Number(BigInt(sellBackWei)) / 1e18} ETH` };
  };
}

function baseDeps(overrides: Partial<VerdictDeps> = {}): VerdictDeps {
  return {
    resolveLaunchFn: (async () => makeLaunch()) as VerdictDeps['resolveLaunchFn'],
    allowlistRead: async () => ({ allowed: true, feed: FEED as `0x${string}` }),
    sourcifyCheck: async () => 'verified' as const,
    poolLiveFn: async () => true,
    protectionsFn: protectionsStub() as unknown as VerdictDeps["protectionsFn"],
    quoteSwapFn: quoteStub('9800000000000000') as VerdictDeps['quoteSwapFn'], // 2% round-trip loss
    dexscreenerFn: (async () => ({ ok: true, pairs: [], pairsFound: 0 })) as VerdictDeps['dexscreenerFn'],
    ...overrides,
  };
}

function verdictOf(body: Record<string, unknown>): string {
  return String(body.verdict);
}

function checkStatus(body: Record<string, unknown>, id: string): string | undefined {
  const checks = body.checks as { id: string; status: string }[];
  return checks.find((c) => c.id === id)?.status;
}

// --- aggregation ------------------------------------------------------------

test('decideVerdict: block wins over caution, caution over pass', () => {
  assert.deepEqual(decideVerdict(['b'], ['c']), { verdict: 'block', reasons: ['b', 'c'] });
  assert.deepEqual(decideVerdict([], ['c']), { verdict: 'caution', reasons: ['c'] });
  assert.deepEqual(decideVerdict([], []), { verdict: 'pass', reasons: [] });
});

test('thresholds: caution at 5%, block above 15%', () => {
  assert.equal(ROUND_TRIP_CAUTION_BPS, 500);
  assert.equal(ROUND_TRIP_BLOCK_BPS, 1500);
  assert.equal(CREATOR_HOLDING_CAUTION_PCT, 25);
});

// --- full verdicts ----------------------------------------------------------

test('pass: graduated, allowlisted, verified, locked, cheap round trip', async () => {
  const body = await safetyVerdictForFundBuy(ctx(), { token: TOKEN, amountEth: '0.01' }, baseDeps());
  assert.equal(verdictOf(body), 'pass');
  assert.equal(checkStatus(body, 'token_verified'), 'met');
  assert.equal(checkStatus(body, 'liquidity_locked'), 'met');
  assert.equal(checkStatus(body, 'simulated_buy_sell'), 'met');
  const sim = body.simulated as { roundTripLossBps: number };
  assert.equal(sim.roundTripLossBps, 200);
  assert.equal((body.token as { symbol: string }).symbol, 'STATICS');
});

test('block: token not on the allowlist', async () => {
  const body = await safetyVerdictForFundBuy(ctx(), { token: TOKEN }, baseDeps({
    allowlistRead: async () => ({ allowed: false, feed: null }),
  }));
  assert.equal(verdictOf(body), 'block');
  assert.equal(checkStatus(body, 'token_verified'), 'not_met');
  assert.match(String((body.reasons as string[]).join(' ')), /not on the fund allowlist/);
});

test('block: allowlist read fails — fail closed, never silently pass', async () => {
  const body = await safetyVerdictForFundBuy(ctx(), { token: TOKEN }, baseDeps({
    allowlistRead: async () => { throw new Error('rpc down'); },
  }));
  assert.equal(verdictOf(body), 'block');
  assert.equal(checkStatus(body, 'token_verified'), 'unknown');
});

test('block: pre-graduation token has no locked liquidity', async () => {
  const body = await safetyVerdictForFundBuy(ctx(), { token: TOKEN }, baseDeps({
    resolveLaunchFn: (async () => makeLaunch({ phase: 2, phaseName: 'bonding', progressPct: 40 })) as VerdictDeps['resolveLaunchFn'],
  }));
  assert.equal(verdictOf(body), 'block');
  assert.equal(checkStatus(body, 'liquidity_locked'), 'not_met');
  assert.match(String((body.reasons as string[]).join(' ')), /has not graduated/);
});

test('block: pool read fails — cannot confirm the pool is live', async () => {
  const body = await safetyVerdictForFundBuy(ctx(), { token: TOKEN }, baseDeps({
    poolLiveFn: async () => null,
  }));
  assert.equal(verdictOf(body), 'block');
  assert.equal(checkStatus(body, 'liquidity_locked'), 'unknown');
});

test('block: round-trip loss above 15%', async () => {
  const body = await safetyVerdictForFundBuy(ctx(), { token: TOKEN }, baseDeps({
    quoteSwapFn: quoteStub('8000000000000000') as VerdictDeps['quoteSwapFn'], // 20% loss
  }));
  assert.equal(verdictOf(body), 'block');
  assert.match(String((body.reasons as string[]).join(' ')), /20\.00%/);
});

test('caution: round-trip loss between 5% and 15%', async () => {
  const body = await safetyVerdictForFundBuy(ctx(), { token: TOKEN }, baseDeps({
    quoteSwapFn: quoteStub('9000000000000000') as VerdictDeps['quoteSwapFn'], // 10% loss
  }));
  assert.equal(verdictOf(body), 'caution');
  assert.equal(checkStatus(body, 'simulated_buy_sell'), 'met');
});

test('block: no route can quote the buy', async () => {
  const body = await safetyVerdictForFundBuy(ctx(), { token: TOKEN }, baseDeps({
    quoteSwapFn: quoteStub('9800000000000000', false) as VerdictDeps['quoteSwapFn'],
  }));
  assert.equal(verdictOf(body), 'block');
  assert.equal(checkStatus(body, 'simulated_buy_sell'), 'unknown');
});

test('caution: Sourcify check does not answer', async () => {
  const body = await safetyVerdictForFundBuy(ctx(), { token: TOKEN }, baseDeps({
    sourcifyCheck: async () => 'unknown' as const,
  }));
  assert.equal(verdictOf(body), 'caution');
  assert.equal(checkStatus(body, 'token_verified'), 'unknown');
});

test('caution: contract source not verified on Sourcify', async () => {
  const body = await safetyVerdictForFundBuy(ctx(), { token: TOKEN }, baseDeps({
    sourcifyCheck: async () => 'not_verified' as const,
  }));
  assert.equal(verdictOf(body), 'caution');
  assert.match(String((body.reasons as string[]).join(' ')), /not verified on Sourcify/);
});

test('caution: creator holds more than 25% of supply', async () => {
  const body = await safetyVerdictForFundBuy(ctx(), { token: TOKEN }, baseDeps({
    protectionsFn: protectionsStub(40) as unknown as VerdictDeps["protectionsFn"],
  }));
  assert.equal(verdictOf(body), 'caution');
  assert.match(String((body.reasons as string[]).join(' ')), /holds 40%/);
});

test('caution: non-launch token — lock status cannot be confirmed on-chain', async () => {
  const body = await safetyVerdictForFundBuy(ctx(), { token: TOKEN }, baseDeps({
    resolveLaunchFn: (async () => { throw new ApiError(404, 'not_found', 'not a launch'); }) as VerdictDeps['resolveLaunchFn'],
    dexscreenerFn: (async () => ({
      ok: true, pairs: [{ liquidityUsd: 50000 }], pairsFound: 1,
    })) as VerdictDeps['dexscreenerFn'],
  }));
  assert.equal(verdictOf(body), 'caution');
  assert.equal(checkStatus(body, 'liquidity_locked'), 'unknown');
});

test('fund membership: token outside the fund\'s approved assets blocks', async () => {
  const body = await safetyVerdictForFundBuy(ctx(), { token: TOKEN, fund: FUND }, baseDeps({
    findFundFn: (async () => ({
      address: FUND, name: 'Test Fund', assets: [{ address: '0x00000000000000000000000000000000000000ff', symbol: 'OTHER' }],
    })) as unknown as VerdictDeps["findFundFn"],
  }));
  assert.equal(verdictOf(body), 'block');
  assert.equal(checkStatus(body, 'fund_membership'), 'not_met');
});

test('fund membership: token in the fund\'s approved assets passes that check', async () => {
  const body = await safetyVerdictForFundBuy(ctx(), { token: TOKEN, fund: FUND }, baseDeps({
    findFundFn: (async () => ({
      address: FUND, name: 'Test Fund', assets: [{ address: TOKEN, symbol: 'STATICS' }],
    })) as unknown as VerdictDeps["findFundFn"],
  }));
  assert.equal(verdictOf(body), 'pass');
  assert.equal(checkStatus(body, 'fund_membership'), 'met');
});

test('input validation: missing token, zero amount, oversized amount', async () => {
  await assert.rejects(safetyVerdictForFundBuy(ctx(), {}, baseDeps()), (e: unknown) => e instanceof ApiError && e.code === 'invalid_params');
  await assert.rejects(safetyVerdictForFundBuy(ctx(), { token: TOKEN, amountEth: '0' }, baseDeps()), (e: unknown) => e instanceof ApiError && e.code === 'invalid_params');
  await assert.rejects(safetyVerdictForFundBuy(ctx(), { token: TOKEN, amountEth: '26' }, baseDeps()), (e: unknown) => e instanceof ApiError && e.code === 'amount_too_large');
});

// --- registration -----------------------------------------------------------

test('tool registered: polypad_fund_buy_verdict is a visible GET read tool', () => {
  const tool = TOOLS.find((t) => t.name === 'polypad_fund_buy_verdict');
  assert.ok(tool, 'tool must be registered');
  assert.equal(tool?.kind, 'read');
  assert.equal(tool?.method, 'GET');
  assert.equal(tool?.path, 'fund-buy-verdict');
  assert.ok((tool?.inputSchema.required as string[]).includes('token'));
  // Other workstreams add tools in parallel, so assert a floor, not an exact count.
  assert.ok(TOOLS.length >= 85, `tree should have at least 85 tools, got ${TOOLS.length}`);
  assert.ok(visibleTools().some((t) => t.name === 'polypad_fund_buy_verdict'), 'verdict tool must be visible in tools/list');
  // Lockdown: the public count excludes the 4 owner-only tools.
  assert.equal(visibleToolCount(), visibleTools().filter((t) => !['polypad_slack_search', 'polypad_notion_search', 'polypad_stripe_reads', 'polypad_meta_ads'].includes(t.name)).length);
});
