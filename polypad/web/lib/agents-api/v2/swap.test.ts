// polypad_prepare_swap on Arbitrum (Phase 2, Nov 30, 2026) + Hood regression.
// Run from the repo root:  npx tsx lib/agents-api/v2/swap.test.ts
// No network, no DB: global fetch is stubbed in every test, and the chain
// reads use a fake viem client whose chain id matches the chain under test
// (so ctxForChain keeps the fake client instead of opening a real RPC).
// Live vectors are in the build record (real prepare_swap calls against
// Production after deploy).

import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, makeCtx } from './core';
import { TOOLS, runTool } from './tools';
import { prepareSwap } from './prepare-swap';
import { ADDR, ARBITRUM_CHAIN_ID, CHAIN_ADDRESSES, CHAIN_ID } from './config';

const ARB_ADDR = CHAIN_ADDRESSES[ARBITRUM_CHAIN_ID];
const FROM = '0x1111111111111111111111111111111111111111';
const VELORA_ROUTER = '0x2222222222222222222222222222222222222222';
const KYBER_ROUTER = '0x3333333333333333333333333333333333333333';
const META = { ip: 'test', client: null, ref: 'grok', tier: 'free' } as const;

// --- fetch stub -------------------------------------------------------------

type FetchCall = { url: string; init: Record<string, unknown> };
let fetchCalls: FetchCall[] = [];
let fetchImpl: (call: FetchCall) => Promise<{ status: number; text: string }>;

function stubFetch() {
  fetchCalls = [];
  (globalThis as Record<string, unknown>).fetch = async (url: string, init: Record<string, unknown>) => {
    const call = { url, init };
    fetchCalls.push(call);
    const r = await fetchImpl(call);
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: { get: () => null },
      text: async () => r.text,
      json: async () => JSON.parse(r.text) as unknown,
    };
  };
}

const origFetch = globalThis.fetch;
const origEnv = { ...process.env };

function json(status: number, body: unknown) {
  return { status, text: JSON.stringify(body) };
}

test.beforeEach(() => {
  stubFetch();
});

test.afterEach(() => {
  (globalThis as Record<string, unknown>).fetch = origFetch;
  for (const k of Object.keys(process.env)) {
    if (!(k in origEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(origEnv)) process.env[k] = v;
});

// --- fake chain client ------------------------------------------------------

type FakeOpts = {
  ethBalance?: bigint;
  tokenBalance?: bigint;
  allowance?: bigint;
  uniswapOut?: bigint;
};

/** A fake viem client for one chain. Its chain id is what ctxChainId reads, so ctxForChain keeps it. */
function fakeClient(chainId: number, opts: FakeOpts = {}) {
  const ethBalance = opts.ethBalance ?? 10n * 10n ** 18n;
  const tokenBalance = opts.tokenBalance ?? 10n * 10n ** 18n;
  const allowance = opts.allowance ?? 0n;
  const uniswapOut = opts.uniswapOut ?? 0n;
  return {
    chain: { id: chainId },
    getBalance: async () => ethBalance,
    readContract: async (args: { functionName: string; args?: unknown[] }) => {
      if (args.functionName === 'balanceOf') return tokenBalance;
      // Permit2 allowance is a 3-arg read returning (amount, expiration, nonce).
      if (args.functionName === 'allowance' && (args.args?.length ?? 0) === 3) return [0n, 0, 0];
      if (args.functionName === 'allowance') return allowance;
      if (args.functionName === 'decimals') return 18;
      if (args.functionName === 'symbol') return 'TKN';
      throw new Error(`unexpected readContract ${args.functionName}`);
    },
    simulateContract: async () => ({ result: [uniswapOut] }),
    call: async () => undefined,
    estimateGas: async () => 100_000n,
  } as never;
}

function ctx(chainId: number, opts?: FakeOpts) {
  return makeCtx(fakeClient(chainId, opts));
}

// --- aggregator stubs -------------------------------------------------------

function aggregatorStubs(veloraOut: string, kyberOut: string) {
  fetchImpl = async (call) => {
    const url = call.url;
    if (url.includes('apiv5.paraswap.io/prices')) {
      return json(200, { priceRoute: { destAmount: veloraOut, gasCostUSD: '0.01', bestRoute: [] } });
    }
    if (url.includes('apiv5.paraswap.io/transactions/')) {
      return json(200, { to: VELORA_ROUTER, data: `0x12345678${'00'.repeat(32)}` });
    }
    if (url.includes('kyberswap.com') && url.includes('/routes')) {
      return json(200, { data: { routeSummary: { amountOut: kyberOut, gasUsd: '0.02' }, routerAddress: KYBER_ROUTER } });
    }
    if (url.includes('kyberswap.com') && url.includes('/route/build')) {
      return json(200, { data: { data: `0xabcdef${'00'.repeat(32)}`, routerAddress: KYBER_ROUTER, amountOut: kyberOut } });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
}

const ARB_ETH_USDC = {
  from: FROM,
  tokenIn: 'ETH',
  tokenOut: 'USDC',
  amountIn: '10000000000000000', // 0.01 ETH
};

function txs(r: Record<string, unknown>) {
  return r.transactions as { step: number; kind: string; chainId: number; to: string; data: string; value: string; simulated: boolean }[];
}

// --- Arbitrum prepares ------------------------------------------------------

test('Arbitrum prepare via Velora: chain 42161 end to end, link carries ch=arbitrum', async () => {
  aggregatorStubs('16500000', '16400000'); // Velora best: 16.5 USDC
  const r = await prepareSwap(ctx(ARBITRUM_CHAIN_ID), { ...ARB_ETH_USDC, chain: 'arbitrum' }, META);
  assert.equal(r.ok, true);
  assert.equal(r.chainId, 42161);
  assert.equal(r.chain, 'arbitrum');
  const steps = txs(r);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].kind, 'swap');
  assert.equal(steps[0].chainId, 42161);
  assert.equal(steps[0].to.toLowerCase(), VELORA_ROUTER.toLowerCase());
  assert.equal(steps[0].value, '10000000000000000');
  assert.equal(steps[0].simulated, true);
  const urls = fetchCalls.map((c) => c.url);
  assert.ok(urls.some((u) => u.includes('network=42161')), `Velora prices must use network=42161: ${urls.join(' ')}`);
  assert.ok(urls.some((u) => u.includes('/transactions/42161')), `Velora build must use /transactions/42161: ${urls.join(' ')}`);
  assert.ok(!urls.some((u) => u.includes('4663')), 'no Hood chain id in any Arbitrum call');
  const signing = r.signing as { url: string };
  assert.match(signing.url, /a=swap/);
  assert.match(signing.url, /ch=arbitrum/);
  assert.match(signing.url, /ag=velora/);
  const targets = r.targets as string[];
  assert.ok(targets.some((t) => t.toLowerCase() === VELORA_ROUTER.toLowerCase()), 'the Velora router must be in the response allowlist');
  const summary = r.summary as { headline: string };
  assert.match(summary.headline, /Arbitrum One/);
});

test('Arbitrum prepare via KyberSwap: /arbitrum/ path, Kyber router target', async () => {
  aggregatorStubs('16000000', '16400000');
  const r = await prepareSwap(ctx(ARBITRUM_CHAIN_ID), { ...ARB_ETH_USDC, chain: 'arbitrum', aggregator: 'kyberswap' }, META);
  assert.equal(r.chainId, 42161);
  const steps = txs(r);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].to.toLowerCase(), KYBER_ROUTER.toLowerCase());
  assert.equal(steps[0].chainId, 42161);
  const urls = fetchCalls.map((c) => c.url);
  assert.ok(urls.some((u) => u.includes('/arbitrum/api/v1/routes')), `KyberSwap routes must use the /arbitrum/ path: ${urls.join(' ')}`);
  assert.ok(urls.some((u) => u.includes('/arbitrum/api/v1/route/build')), `KyberSwap build must use the /arbitrum/ path: ${urls.join(' ')}`);
  assert.ok(!urls.some((u) => u.includes('/robinhood/')), 'no /robinhood/ path in any Arbitrum call');
});

test('Arbitrum prepare via Uniswap: Arbitrum Universal Router, no Hood addresses', async () => {
  aggregatorStubs('16000000', '15900000');
  const r = await prepareSwap(
    ctx(ARBITRUM_CHAIN_ID, { uniswapOut: 16_300_000n }),
    { ...ARB_ETH_USDC, chain: 'arbitrum', aggregator: 'uniswap' },
    META,
  );
  assert.equal(r.chainId, 42161);
  const steps = txs(r);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].to.toLowerCase(), ARB_ADDR.universalRouter.toLowerCase());
  assert.notEqual(steps[0].to.toLowerCase(), ADDR.universalRouter.toLowerCase());
  // finishPrepared spreads `extra` at the top level of the response.
  assert.match(String(r.route), /Uniswap V4 pool/);
});

test('Arbitrum Uniswap prepare with WETH in: Permit2 approval steps use the Arbitrum router', async () => {
  aggregatorStubs('16000000', '15900000');
  const r = await prepareSwap(
    ctx(ARBITRUM_CHAIN_ID, { uniswapOut: 16_300_000n }),
    { from: FROM, tokenIn: 'WETH', tokenOut: 'USDC', amountIn: '10000000000000000', chain: 'arbitrum', aggregator: 'uniswap' },
    META,
  );
  assert.equal(r.chainId, 42161);
  const steps = txs(r);
  assert.deepEqual(steps.map((s) => s.kind), ['approve', 'permit2_approve', 'swap']);
  assert.ok(steps.every((s) => s.chainId === 42161));
  // Approve WETH -> Permit2 (same address on both chains).
  assert.equal(steps[0].to.toLowerCase(), ARB_ADDR.weth.toLowerCase());
  assert.equal(steps[1].to.toLowerCase(), ARB_ADDR.permit2.toLowerCase());
  // Swap goes to the Arbitrum Universal Router, never the Hood one.
  assert.equal(steps[2].to.toLowerCase(), ARB_ADDR.universalRouter.toLowerCase());
  // The first step is the simulated one; later steps are re-checked by the signing page.
  assert.equal(steps[0].simulated, true);
  assert.equal(steps[2].simulated, false);
});

test('Arbitrum prepare requesting Bitget refuses clearly, never fakes a tx', async () => {
  aggregatorStubs('16500000', '16400000');
  await assert.rejects(
    prepareSwap(ctx(ARBITRUM_CHAIN_ID), { ...ARB_ETH_USDC, chain: 'arbitrum', aggregator: 'bitget' }, META),
    (e: unknown) => e instanceof ApiError && e.code === 'aggregator_no_quote',
  );
});

test('Arbitrum prepare: 25 ETH cap and confirmLarge apply to native ETH', async () => {
  aggregatorStubs('16500000', '16400000');
  await assert.rejects(
    prepareSwap(ctx(ARBITRUM_CHAIN_ID), { ...ARB_ETH_USDC, chain: 'arbitrum', amountIn: '26000000000000000000' }, META),
    (e: unknown) => e instanceof ApiError && e.code === 'amount_too_large',
  );
  await assert.rejects(
    prepareSwap(ctx(ARBITRUM_CHAIN_ID), { ...ARB_ETH_USDC, chain: 'arbitrum', amountIn: '2000000000000000000' }, META),
    (e: unknown) => e instanceof ApiError && e.code === 'confirm_large_required',
  );
  const r = await prepareSwap(
    ctx(ARBITRUM_CHAIN_ID, { ethBalance: 5n * 10n ** 18n }),
    { ...ARB_ETH_USDC, chain: 'arbitrum', amountIn: '2000000000000000000', confirmLarge: true },
    META,
  );
  assert.equal(r.chainId, 42161);
});

test('Arbitrum prepare: insufficient balance refuses', async () => {
  aggregatorStubs('16500000', '16400000');
  await assert.rejects(
    prepareSwap(ctx(ARBITRUM_CHAIN_ID, { ethBalance: 10n ** 15n }), { ...ARB_ETH_USDC, chain: 'arbitrum' }, META),
    (e: unknown) => e instanceof ApiError && e.code === 'insufficient_balance',
  );
});

test('Unknown chain refuses with invalid_params', async () => {
  aggregatorStubs('16500000', '16400000');
  await assert.rejects(
    prepareSwap(ctx(CHAIN_ID), { ...ARB_ETH_USDC, chain: 'solana' }, META),
    (e: unknown) => e instanceof ApiError && e.code === 'invalid_params',
  );
});

// --- Hood regression --------------------------------------------------------

test('Hood prepare (no chain): unchanged — 4663, Velora network=4663, link ch=hood', async () => {
  aggregatorStubs('16500000', '16400000');
  const r = await prepareSwap(ctx(CHAIN_ID), { from: FROM, tokenIn: 'ETH', tokenOut: 'USDG', amountIn: '10000000000000000' }, META);
  assert.equal(r.ok, true);
  assert.equal(r.chainId, 4663);
  const steps = txs(r);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].chainId, 4663);
  assert.equal(steps[0].to.toLowerCase(), VELORA_ROUTER.toLowerCase());
  const urls = fetchCalls.map((c) => c.url);
  assert.ok(urls.some((u) => u.includes('network=4663')), `Velora prices must use network=4663: ${urls.join(' ')}`);
  assert.ok(!urls.some((u) => u.includes('42161')), 'no Arbitrum chain id in any Hood call');
  const signing = r.signing as { url: string };
  assert.match(signing.url, /ch=hood/);
  const summary = r.summary as { headline: string };
  assert.doesNotMatch(summary.headline, /Arbitrum/);
});

test('Hood Uniswap prepare with WETH in: Hood Universal Router + Permit2', async () => {
  aggregatorStubs('16000000', '15900000');
  const r = await prepareSwap(
    ctx(CHAIN_ID, { uniswapOut: 16_300_000n }),
    { from: FROM, tokenIn: 'WETH', tokenOut: 'USDG', amountIn: '10000000000000000', aggregator: 'uniswap' },
    META,
  );
  assert.equal(r.chainId, 4663);
  const steps = txs(r);
  assert.deepEqual(steps.map((s) => s.kind), ['approve', 'permit2_approve', 'swap']);
  assert.ok(steps.every((s) => s.chainId === 4663));
  assert.equal(steps[0].to.toLowerCase(), ADDR.weth.toLowerCase());
  assert.equal(steps[1].to.toLowerCase(), ADDR.permit2.toLowerCase());
  assert.equal(steps[2].to.toLowerCase(), ADDR.universalRouter.toLowerCase());
});

// --- runTool: the handler must actually receive chain ------------------------

test('runTool passes chain through to polypad_prepare_swap (no stripping)', async () => {
  aggregatorStubs('16500000', '16400000');
  const tool = TOOLS.find((t) => t.name === 'polypad_prepare_swap');
  assert.ok(tool);
  const r = (await runTool(ctx(ARBITRUM_CHAIN_ID), tool, { ...ARB_ETH_USDC, chain: 'arbitrum' }, META)) as Record<string, unknown>;
  assert.equal(r.chainId, 42161);
  assert.equal(txs(r)[0].chainId, 42161);
});
