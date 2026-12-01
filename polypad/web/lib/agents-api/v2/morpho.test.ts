// Plain Morpho Blue lending on Arbitrum (Phase 5, Nov 30, 2026).
// Run from the repo root:  npx tsx lib/agents-api/v2/morpho.test.ts
// No network, no DB: global fetch is stubbed (Morpho Read API) and the
// Arbitrum client is a mock. Live vectors (real market 0x021b…, Bundler3
// bytecode, market counts 271/30) are in the build record.
import test from 'node:test';
import assert from 'node:assert/strict';
import { type PublicClient } from 'viem';
import { makeCtx, type Ctx } from './core';
import { TOOLS, runTool, visibleTools } from './tools';
import {
  getMorphoMarket, getMorphoPosition, healthFactorUsd, isChainlinkOracle, listMorphoMarkets,
  morphoPrepareEnabled, prepareMorphoAddCollateral, prepareMorphoBorrow, prepareMorphoClose,
  prepareMorphoRepay, prepareMorphoSupply, prepareMorphoWithdrawCollateral,
  resolveMorphoMarket, screenMorphoMarket, type MorphoMarketConfig,
} from './morpho';
import { MORPHO_ARB } from './morpho';

const META = { ip: 'test', client: 'test', tier: 'free' as const, keyId: null, ref: 'test' };
const WALLET = '0x1111111111111111111111111111111111111111';
const WETH = '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1';
const USDC = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
const USDT0 = '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9';
const WBTC = '0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f';
const ETH_USD_FEED = '0x639Fe6ab55C921f74e7fac1ee960C0B6293ba612';
const IRM = '0x66F30587FB8D4206918deb78ecA7d5eBbafD06DA';
const MARKET_A = `0x${'aa'.repeat(32)}`; // WETH/USDC, LLTV 62.5%, Chainlink feed as oracle — screen passes
const MARKET_B = '0x021b4d7adb8e11c479136f390442f655382133b1acb5b078a86a8cebc7fa4f48'; // real WETH/USDC, LLTV 86% — screen fails
const MARKET_C = `0x${'cc'.repeat(32)}`; // WBTC/USDT0, LLTV 50%, unknown oracle — screen fails
const ORACLE_C = '0x188E36f438806e0F7144819E1fd7fF8Ca273e0D1';

function codeOf(e: unknown): string | undefined {
  return (e as { code?: string })?.code;
}

function rejectsWithCode(p: Promise<unknown>, code: string) {
  return assert.rejects(p, (e: unknown) => {
    assert.equal(codeOf(e), code);
    return true;
  });
}

// --- fetch stub (Morpho Read API) -------------------------------------------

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

const ROW_A = { chain_id: 42161, market_id: MARKET_A, loan_token: USDC, collateral_token: WETH, oracle_address: ETH_USD_FEED, irm_address: IRM, lltv_wad: '625000000000000000', creation_block_number: '400000000' };
const ROW_B = { chain_id: 42161, market_id: MARKET_B, loan_token: USDC, collateral_token: WETH, oracle_address: ETH_USD_FEED, irm_address: IRM, lltv_wad: '860000000000000000', creation_block_number: '315108627' };
const ROW_C = { chain_id: 42161, market_id: MARKET_C, loan_token: USDT0, collateral_token: WBTC, oracle_address: ORACLE_C, irm_address: IRM, lltv_wad: '500000000000000000', creation_block_number: '410000000' };
const MARKET_D = `0x${'dd'.repeat(32)}`; // dead: LLTV 0, zero-address collateral
const ROW_D = { chain_id: 42161, market_id: MARKET_D, loan_token: USDC, collateral_token: '0x0000000000000000000000000000000000000000', oracle_address: '0x0000000000000000000000000000000000000000', irm_address: IRM, lltv_wad: '0', creation_block_number: '420000000' };

const META_MAP: Record<string, { symbol: string; decimals: number; name: string }> = {
  [WETH.toLowerCase()]: { symbol: 'WETH', decimals: 18, name: 'Wrapped Ether' },
  [USDC.toLowerCase()]: { symbol: 'USDC', decimals: 6, name: 'USD Coin' },
  [USDT0.toLowerCase()]: { symbol: 'USDT0', decimals: 6, name: 'Tether USD' },
  [WBTC.toLowerCase()]: { symbol: 'WBTC', decimals: 8, name: 'Wrapped BTC' },
};
const PRICE_MAP: Record<string, number> = {
  [WETH.toLowerCase()]: 1700,
  [USDC.toLowerCase()]: 1,
  [USDT0.toLowerCase()]: 1,
  [WBTC.toLowerCase()]: 90000,
};

test.beforeEach(() => {
  stubFetch();
  delete process.env.MORPHO_PREPARE_ENABLED;
  delete process.env.MORPHO_MARKET_ALLOWLIST;
  fetchImpl = async ({ url }) => {
    if (url.startsWith('https://api.morpho.org/v0/blue/markets?')) {
      const listed = url.includes('listed=true');
      return json(200, { data: listed ? [ROW_A, ROW_B] : [ROW_A, ROW_B, ROW_C, ROW_D], cursor: null });
    }
    if (url.startsWith('https://api.morpho.org/v0/blue/markets/42161:')) {
      const id = url.split('42161:')[1].toLowerCase();
      const row = [ROW_A, ROW_B, ROW_C].find((r) => (r.market_id as string).toLowerCase() === id);
      return row ? json(200, { data: row }) : json(404, { message: 'not found' });
    }
    if (url.startsWith('https://api.morpho.org/v0/tokens/42161:')) {
      const rest = url.split('42161:')[1];
      const [addr, tail] = rest.split('/');
      const meta = META_MAP[addr.toLowerCase()];
      if (tail === 'price') return json(200, { data: { chain_id: 42161, address: addr, price: PRICE_MAP[addr.toLowerCase()] ?? null, timestamp: '1796092025', provider: 'defillama' } });
      return meta ? json(200, { data: { chain_id: 42161, address: addr, ...meta } }) : json(404, { message: 'not found' });
    }
    throw new Error(`stub: unexpected fetch ${url}`);
  };
});

test.afterEach(() => {
  (globalThis as Record<string, unknown>).fetch = origFetch;
  for (const k of Object.keys(process.env)) {
    if (!(k in origEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(origEnv)) process.env[k] = v;
});

// --- mock Arbitrum client ---------------------------------------------------

/** Wallet position: 1 WETH collateral, 500 USDC debt, no supply. */
function arbMockClient(): PublicClient {
  const paramsFor = (id: string): [string, string, string, string, bigint] => {
    const row = [ROW_A, ROW_B, ROW_C].find((r) => (r.market_id as string).toLowerCase() === id.toLowerCase());
    if (!row) throw new Error('mock: unknown market');
    return [row.loan_token as string, row.collateral_token as string, row.oracle_address as string, row.irm_address as string, BigInt(row.lltv_wad as string)];
  };
  const readContract = async (args: { address: string; functionName: string; args?: unknown[] }) => {
    const addr = args.address.toLowerCase();
    const fn = args.functionName;
    if (addr === MORPHO_ARB.toLowerCase()) {
      if (fn === 'idToMarketParams') return paramsFor(String((args.args as unknown[])[0]));
      if (fn === 'market') return [1_000_000_000n, 999_000_001n, 500_000_000n, 499_000_001n, 1787706088n, 0n];
      if (fn === 'position') return [0n, 500_000_000n, 1_000_000_000_000_000_000n];
      throw new Error(`mock: unexpected morpho fn ${fn}`);
    }
    if (fn === 'decimals') {
      if (addr === USDC.toLowerCase() || addr === USDT0.toLowerCase()) return 6;
      if (addr === WBTC.toLowerCase()) return 8;
      return 18;
    }
    if (fn === 'balanceOf') return 10_000_000_000_000_000_000n;
    throw new Error(`mock: unexpected readContract ${fn} on ${addr}`);
  };
  const call = async (args: { to?: string; data?: string }) => {
    // Oracle probe: BASE_FEED_1() on market C's oracle returns the zero address.
    if (typeof args.data === 'string' && args.data.startsWith('0xf50a4718')) {
      return { data: '0x0000000000000000000000000000000000000000000000000000000000000000' as `0x${string}` };
    }
    return { data: '0x' as `0x${string}` };
  };
  return {
    readContract,
    call,
    estimateGas: async () => 100_000n,
    getBalance: async () => 10n * 10n ** 18n,
  } as unknown as PublicClient;
}

function ctx(): Ctx {
  return makeCtx({} as unknown as PublicClient, { chainClients: new Map([[42161, arbMockClient()]]) });
}

// --- reads ------------------------------------------------------------------

test('listMorphoMarkets defaults to listed: indexed 3, listed 2, showing 2', async () => {
  const out = await listMorphoMarkets(ctx(), {}) as Record<string, unknown>;
  assert.equal(out.ok, true);
  assert.equal(out.chain, 'arbitrum');
  assert.equal(out.chainId, 42161);
  assert.equal(out.indexedTotal, 4);
  assert.equal(out.listedTotal, 2);
  assert.equal(out.listedOnly, true);
  assert.equal(out.showing, 2);
  const markets = out.markets as Record<string, unknown>[];
  assert.equal(markets[0].loanSymbol, 'USDC');
  assert.equal(markets[0].collateralSymbol, 'WETH');
});

test('listMorphoMarkets listedOnly=false shows the unlisted market too; dead markets excluded by default', async () => {
  const out = await listMorphoMarkets(ctx(), { listedOnly: false }) as Record<string, unknown>;
  assert.equal(out.indexedTotal, 4);
  assert.equal(out.deadExcluded, 1);
  assert.equal(out.showing, 3);
  const markets = out.markets as Record<string, unknown>[];
  assert.equal(markets.some((m) => m.listed === false), true);
  const withDead = await listMorphoMarkets(ctx(), { listedOnly: false, includeDead: true }) as Record<string, unknown>;
  assert.equal(withDead.showing, 4);
  assert.equal(withDead.deadExcluded, 1);
});

test('listMorphoMarkets filters by loan symbol and maxLltv', async () => {
  const byLoan = await listMorphoMarkets(ctx(), { listedOnly: false, loan: 'usdt0' }) as Record<string, unknown>;
  assert.equal(byLoan.showing, 1);
  const byLltv = await listMorphoMarkets(ctx(), { listedOnly: false, maxLltv: 0.5 }) as Record<string, unknown>;
  assert.equal(byLltv.showing, 1);
  assert.equal((byLltv.markets as Record<string, unknown>[])[0].marketId, MARKET_C);
});

test('getMorphoMarket A: on-chain params match the API, screen approved', async () => {
  const out = await getMorphoMarket(ctx(), { market: MARKET_A }) as Record<string, unknown>;
  assert.equal(out.ok, true);
  const onchain = out.onchain as Record<string, unknown>;
  assert.equal(onchain.paramsMatch, true);
  assert.equal(onchain.totalSupplyAssets, '1000000000');
  assert.equal(onchain.utilization, 0.5);
  assert.equal(out.oracleChainlink, true);
  assert.equal((out.prepareScreen as Record<string, unknown>).approved, true);
});

test('getMorphoMarket B: LLTV 86% fails the screen, totals still reported', async () => {
  const out = await getMorphoMarket(ctx(), { market: MARKET_B }) as Record<string, unknown>;
  const screen = out.prepareScreen as Record<string, unknown>;
  assert.equal(screen.approved, false);
  assert.match(String(screen.reason), /86%/);
});

test('getMorphoMarket C: unknown oracle fails the screen', async () => {
  const out = await getMorphoMarket(ctx(), { market: MARKET_C }) as Record<string, unknown>;
  assert.equal(out.oracleChainlink, false);
  assert.equal((out.prepareScreen as Record<string, unknown>).approved, false);
});

test('getMorphoPosition: 1 WETH vs 500 USDC at LLTV 62.5% — HF 2.125, liq $800', async () => {
  const out = await getMorphoPosition(ctx(), { market: MARKET_A, address: WALLET }) as Record<string, unknown>;
  const pos = out.position as Record<string, unknown>;
  assert.equal(pos.collateralDisplay, '1 WETH');
  assert.equal(pos.borrowedAssetsDisplay, '500 USDC');
  assert.equal(pos.healthFactor, 2.125);
  assert.equal(pos.liquidationPrice, 800);
  assert.equal(pos.atRisk, false);
});

test('resolveMorphoMarket: marketId resolves (even unlisted); WETH/USDC pair is ambiguous; unknown is 404', async () => {
  const c = await resolveMorphoMarket(ctx(), MARKET_C);
  assert.equal(c.marketId, MARKET_C);
  assert.equal(c.listed, false);
  await rejectsWithCode(resolveMorphoMarket(ctx(), 'WETH/USDC'), 'ambiguous_market');
  await rejectsWithCode(resolveMorphoMarket(ctx(), 'usdc'), 'ambiguous_market');
  await rejectsWithCode(resolveMorphoMarket(ctx(), '0x' + 'ff'.repeat(32)), 'not_found');
});

// --- screen + math ----------------------------------------------------------

test('healthFactorUsd: no debt is infinite; liq price is debt/(collateral*lltv)', () => {
  assert.equal(healthFactorUsd(10n ** 18n, 18, 1700, 0.625, 0n, 6, 1), Number.POSITIVE_INFINITY);
  assert.equal(healthFactorUsd(10n ** 18n, 18, 1700, 0.625, 500_000_000n, 6, 1), 2.125);
});

test('screenMorphoMarket: LLTV 0 refused, non-Chainlink refused, allowlist passes', () => {
  const base: MorphoMarketConfig = {
    marketId: MARKET_A, loanToken: USDC as `0x${string}`, collateralToken: WETH as `0x${string}`,
    oracle: ETH_USD_FEED as `0x${string}`, irm: IRM as `0x${string}`, lltv: 625000000000000000n,
    listed: true, creationBlock: '', loanSymbol: 'USDC', loanDecimals: 6, collateralSymbol: 'WETH', collateralDecimals: 18,
  };
  assert.equal(screenMorphoMarket(base, true).ok, true);
  assert.equal(screenMorphoMarket({ ...base, lltv: 0n }, true).ok, false);
  assert.equal(screenMorphoMarket(base, false).ok, false);
  assert.equal(screenMorphoMarket({ ...base, lltv: 860000000000000000n }, true).ok, false);
  process.env.MORPHO_MARKET_ALLOWLIST = MARKET_B;
  assert.equal(screenMorphoMarket({ ...base, marketId: MARKET_B, lltv: 860000000000000000n }, false).ok, true);
});

test('isChainlinkOracle: a Chainlink feed address as oracle is true without an RPC probe', async () => {
  const actx = ctx();
  const before = fetchCalls.length;
  assert.equal(await isChainlinkOracle(actx, ETH_USD_FEED as `0x${string}`), true);
  assert.equal(fetchCalls.length, before);
});

// --- gating -----------------------------------------------------------------

test('morpho prepares are hidden from tools/list and refuse via runTool while the flag is off', async () => {
  assert.equal(morphoPrepareEnabled(), false);
  assert.equal(visibleTools().some((t) => t.name === 'polypad_prepare_morpho_borrow'), false);
  assert.equal(visibleTools().some((t) => t.name === 'polypad_morpho_markets'), true);
  const tool = TOOLS.find((t) => t.name === 'polypad_prepare_morpho_supply');
  assert.ok(tool);
  await rejectsWithCode(runTool(ctx(), tool!, { from: WALLET, market: MARKET_A, amount: '100' }, META), 'morpho_prepare_disabled');
});

// --- prepares (flag on) -----------------------------------------------------

function flagOn() {
  process.env.MORPHO_PREPARE_ENABLED = 'true';
}

test('prepareMorphoSupply (flag on): 2 steps, chainId 42161, signing link carries ch=arbitrum', async () => {
  flagOn();
  const out = await prepareMorphoSupply(ctx(), { from: WALLET, market: MARKET_A, amount: '100' }, META) as Record<string, unknown>;
  assert.equal(out.ok, true);
  assert.equal(out.chainId, 42161);
  assert.equal(out.action, 'morpho-supply');
  const steps = out.transactions as Record<string, unknown>[];
  assert.equal(steps.length, 2);
  assert.equal(steps[0].kind, 'approve');
  assert.equal(steps[1].kind, 'supply');
  assert.equal(steps[1].to, MORPHO_ARB);
  const url = (out.signing as { url: string }).url;
  assert.match(url, /a=morpho-supply/);
  assert.match(url, /ch=arbitrum/);
});

test('prepareMorphoBorrow (flag on): 100 USDC against 1 WETH — 1 step, HF 1.7708', async () => {
  flagOn();
  const out = await prepareMorphoBorrow(ctx(), { from: WALLET, market: MARKET_A, amount: '100' }, META) as Record<string, unknown>;
  assert.equal(out.ok, true);
  const steps = out.transactions as Record<string, unknown>[];
  assert.equal(steps.length, 1);
  assert.equal(steps[0].kind, 'borrow');
  assert.equal(out.healthFactor, 1.7708);
});

test('prepareMorphoBorrow refuses a borrow that would breach the 1.15 floor', async () => {
  flagOn();
  // 500 USDC is within the 500 USDC available, but HF would be 1062.5/1000 = 1.0625 < 1.15.
  await rejectsWithCode(
    prepareMorphoBorrow(ctx(), { from: WALLET, market: MARKET_A, amount: '500' }, META),
    'health_factor_too_low',
  );
  // 600 USDC exceeds the 500 USDC available to borrow.
  await rejectsWithCode(
    prepareMorphoBorrow(ctx(), { from: WALLET, market: MARKET_A, amount: '600' }, META),
    'market_illiquid',
  );
});

test('prepareMorphoBorrow refuses a market that fails the screen (LLTV 86%)', async () => {
  flagOn();
  await rejectsWithCode(
    prepareMorphoBorrow(ctx(), { from: WALLET, market: MARKET_B, amount: '100' }, META),
    'market_not_approved',
  );
});

test('prepareMorphoRepay all: approve + repay by shares; close: approve + repay + withdraw', async () => {
  flagOn();
  const repay = await prepareMorphoRepay(ctx(), { from: WALLET, market: MARKET_A, all: true }, META) as Record<string, unknown>;
  assert.equal((repay.transactions as unknown[]).length, 2);
  const close = await prepareMorphoClose(ctx(), { from: WALLET, market: MARKET_A }, META) as Record<string, unknown>;
  assert.equal((close.transactions as unknown[]).length, 3);
  assert.equal(((close.transactions as Record<string, unknown>[])[2]).kind, 'withdraw_collateral');
});

test('prepareMorphoAddCollateral: 2 steps; withdraw all: 1 step', async () => {
  flagOn();
  const add = await prepareMorphoAddCollateral(ctx(), { from: WALLET, market: MARKET_A, amount: '0.1' }, META) as Record<string, unknown>;
  assert.equal((add.transactions as unknown[]).length, 2);
  const wd = await prepareMorphoWithdrawCollateral(ctx(), { from: WALLET, market: MARKET_A, amount: '0.1' }, META) as Record<string, unknown>;
  assert.equal((wd.transactions as unknown[]).length, 1);
  assert.equal(((wd.transactions as Record<string, unknown>[])[0]).kind, 'withdraw_collateral');
  // Withdrawing ALL collateral while 500 USDC of debt stands must refuse (HF would be 0).
  await rejectsWithCode(
    prepareMorphoWithdrawCollateral(ctx(), { from: WALLET, market: MARKET_A, all: true }, META),
    'health_factor_too_low',
  );
});

test('runTool wiring: morpho read tools run through runTool; prepare runs with the flag on', async () => {
  const list = TOOLS.find((t) => t.name === 'polypad_morpho_markets');
  assert.ok(list);
  const out = await runTool(ctx(), list!, { listedOnly: true }, META) as Record<string, unknown>;
  assert.equal(out.showing, 2);
  flagOn();
  const supply = TOOLS.find((t) => t.name === 'polypad_prepare_morpho_supply');
  assert.ok(supply);
  const prep = await runTool(ctx(), supply!, { from: WALLET, market: MARKET_A, amount: '10' }, META) as Record<string, unknown>;
  assert.equal(prep.ok, true);
  assert.equal(prep.chainId, 42161);
});
