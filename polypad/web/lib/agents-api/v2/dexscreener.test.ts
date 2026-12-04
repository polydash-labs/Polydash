// DexScreener pools tool — unit tests.
// Run from the repo root:  npx tsx lib/agents-api/v2/dexscreener.test.ts
// No network, no DB: global fetch is stubbed in every test. The live
// vectors are the Dec 3, 2026 probes (USDG: 30 Hood pairs, 24 v4 / 4 v3;
// POLYDASH: 0 pairs from both endpoints — the coverage-note case) plus the
// Dec 3 copycat fix: a symbol call for USDG returned copycat tokens
// ("United Syndicate of Degen Greed" et al, priceUsd 2.8e-10) instead of
// the real USDG at $1. Known symbols now resolve to their canonical
// config.ts address and use the token endpoint, never /search; an unknown
// symbol sharing its name across addresses returns an ambiguity result.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, makeCtx } from './core';
import { TOOLS, runTool, visibleTools, visibleToolCount } from './tools';
import { dexscreenerPools } from './dexscreener';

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

function ctx() {
  return makeCtx({} as never);
}

const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const POLYDASH = '0x319525528f42167eF7fC18b77b889958080568e4';
const ORBIO = '0x0000000000000000000000000000000000000001';
const PONS = '0x39dBED3a2bd333467115dE45665cC57F813C4571';

// --- fixtures ---------------------------------------------------------------

function usdgFixture() {
  return {
    schemaVersion: '1.0.0',
    pairs: [
      // Hood v4, highest volume — USDG is the QUOTE token here.
      {
        chainId: 'robinhood', dexId: 'uniswap', pairAddress: '0xaaa0000000000000000000000000000000000001',
        labels: ['v4'],
        baseToken: { address: ORBIO, name: 'Orbio', symbol: 'ORBIO' },
        quoteToken: { address: USDG, name: 'Global Dollar', symbol: 'USDG' },
        priceNative: '0.05', priceUsd: '0.05',
        volume: { h24: 216380.49, h6: 40000 }, liquidity: { usd: 50000 },
        marketCap: 500000, fdv: 500000, pairCreatedAt: 1795000000000,
        txns: { h24: { buys: 100, sells: 90 } },
        url: 'https://dexscreener.com/robinhood/0xaaa0000000000000000000000000000000000001',
      },
      // Hood v3, lower volume — USDG is the BASE token, direct price.
      {
        chainId: 'robinhood', dexId: 'ramses', pairAddress: '0xbbb0000000000000000000000000000000000002',
        labels: ['v3'],
        baseToken: { address: USDG, name: 'Global Dollar', symbol: 'USDG' },
        quoteToken: { address: PONS, name: 'Pons', symbol: 'PONS' },
        priceNative: '10', priceUsd: '0.999',
        volume: { h24: 50000 }, liquidity: { usd: 340000 },
        marketCap: 66794428, fdv: 66794428, pairCreatedAt: 1786419242000,
        txns: { h24: { buys: 5735, sells: 6403 } },
        url: 'https://dexscreener.com/robinhood/0xbbb0000000000000000000000000000000000002',
      },
      // Hood v4, no volume reading — sorts last.
      {
        chainId: 'robinhood', dexId: 'uniswap', pairAddress: '0xccc0000000000000000000000000000000000003',
        labels: ['v4'],
        baseToken: { address: ORBIO, name: 'Orbio', symbol: 'ORBIO' },
        quoteToken: { address: USDG, name: 'Global Dollar', symbol: 'USDG' },
        priceNative: '0.04', priceUsd: '0.04',
        volume: {}, liquidity: { usd: 1000 },
        marketCap: 400000, fdv: 400000, pairCreatedAt: 1796000000000,
        txns: { h24: { buys: 1, sells: 2 } },
        url: 'https://dexscreener.com/robinhood/0xccc0000000000000000000000000000000000003',
      },
      // Ethereum pair with a huge volume — must be filtered out (Hood only).
      {
        chainId: 'ethereum', dexId: 'uniswap', pairAddress: '0xddd0000000000000000000000000000000000004',
        labels: ['v3'],
        baseToken: { address: ORBIO, name: 'Orbio', symbol: 'ORBIO' },
        quoteToken: { address: USDG, name: 'Global Dollar', symbol: 'USDG' },
        priceNative: '0.06', priceUsd: '0.06',
        volume: { h24: 999999999 }, liquidity: { usd: 9000000 },
        marketCap: 600000, fdv: 600000, pairCreatedAt: 1795000000000,
        txns: { h24: { buys: 1, sells: 1 } },
        url: 'https://dexscreener.com/ethereum/0xddd0000000000000000000000000000000000004',
      },
      // Same symbol family, wrong token — must be filtered out by the
      // exact-symbol match on the search path (base symbol USDG2, not USDG).
      {
        chainId: 'robinhood', dexId: 'uniswap', pairAddress: '0xeee0000000000000000000000000000000000005',
        labels: ['v4'],
        baseToken: { address: '0x0000000000000000000000000000000000000002', name: 'USDG Two', symbol: 'USDG2' },
        quoteToken: { address: ORBIO, name: 'Orbio', symbol: 'ORBIO' },
        priceNative: '1', priceUsd: '1',
        volume: { h24: 777777 }, liquidity: { usd: 100 },
        marketCap: 1, fdv: 1, pairCreatedAt: 1795000000000,
        txns: { h24: { buys: 1, sells: 1 } },
        url: 'https://dexscreener.com/robinhood/0xeee0000000000000000000000000000000000005',
      },
    ],
  };
}

// --- address input ----------------------------------------------------------

test('dexscreenerPools address input calls the token endpoint and returns Hood pairs by volume', async () => {
  fetchImpl = async (call) => {
    assert.match(call.url, /api\.dexscreener\.com\/latest\/dex\/tokens\/0x5fc5360d0400a0fd4f2af552add042d716f1d168/);
    return json(200, usdgFixture());
  };
  const out = await dexscreenerPools(ctx(), { token: USDG });
  assert.equal(out.ok, true);
  assert.equal(out.chain, 'robinhood');
  assert.equal(out.chainId, 4663);
  assert.equal(out.pairsFound, 3);
  assert.equal((out.pairs as unknown[]).length, 3);
  const pairs = out.pairs as Record<string, unknown>[];
  // Volume desc; the null-volume pair sorts last; the Ethereum pair is gone.
  assert.equal(pairs[0]?.pairAddress, '0xaaa0000000000000000000000000000000000001');
  assert.equal(pairs[1]?.pairAddress, '0xbbb0000000000000000000000000000000000002');
  assert.equal(pairs[2]?.pairAddress, '0xccc0000000000000000000000000000000000003');
  assert.equal(pairs[0]?.dex, 'uniswap');
  assert.deepEqual(pairs[0]?.labels, ['v4']);
  assert.equal(pairs[0]?.priceUsd, 0.05);
  assert.equal(pairs[0]?.volumeH24Usd, 216380.49);
  assert.equal(pairs[0]?.liquidityUsd, 50000);
  assert.deepEqual(pairs[0]?.txnsH24, { buys: 100, sells: 90 });
  assert.equal(pairs[0]?.pairCreatedAt, '2026-11-18T11:06:40.000Z');
  assert.equal((pairs[0]?.baseToken as Record<string, unknown>)?.symbol, 'ORBIO');
  assert.equal((pairs[0]?.quoteToken as Record<string, unknown>)?.symbol, 'USDG');
  // Summary: USDG is the base token of the Ramses pair, so the direct
  // price (0.999) wins over the quote-derived price (0.05 / 0.05 = 1).
  assert.equal(out.priceUsd, 0.999);
  // Total volume counts Hood pairs only (216380.49 + 50000 + 0).
  assert.equal(out.totalVolumeH24Usd, 266380.49);
});

test('dexscreenerPools limit is respected but pairsFound stays the total', async () => {
  fetchImpl = async () => json(200, usdgFixture());
  const out = await dexscreenerPools(ctx(), { token: USDG, limit: 1 });
  assert.equal((out.pairs as unknown[]).length, 1);
  assert.equal(out.pairsFound, 3);
  assert.equal(out.totalVolumeH24Usd, 266380.49);
});

// --- symbol input -----------------------------------------------------------

test('dexscreenerPools symbol USDG resolves to the canonical address and equals the address-path result', async () => {
  fetchImpl = async (call) => {
    // A known symbol never touches /search: it uses the token endpoint for
    // the canonical USDG address (the Dec 3 copycat fix — search cannot
    // tell copycat tickers apart).
    assert.match(call.url, /api\.dexscreener\.com\/latest\/dex\/tokens\/0x5fc5360d0400a0fd4f2af552add042d716f1d168/);
    assert.equal(call.url.includes('/search'), false, 'known symbols must not use /search');
    return json(200, usdgFixture());
  };
  const out = await dexscreenerPools(ctx(), { token: 'usdg' });
  assert.equal(out.ok, true);
  assert.equal(out.token, '0x5fc5360d0400a0fd4f2af552add042d716f1d168');
  assert.equal(out.pairsFound, 3);
  assert.equal(out.priceUsd, 0.999);
  assert.equal(out.totalVolumeH24Usd, 266380.49);
  // The USDG2 pair and the Ethereum pair are both excluded.
  const addrs = (out.pairs as Record<string, unknown>[]).map((p) => p.pairAddress);
  assert.equal(addrs.includes('0xeee0000000000000000000000000000000000005'), false);
  assert.equal(addrs.includes('0xddd0000000000000000000000000000000000004'), false);
});

const DOGE1 = '0x0000000000000000000000000000000000000011';
const DOGE2 = '0x0000000000000000000000000000000000000022';

function ambiguousFixture() {
  return {
    schemaVersion: '1.0.0',
    pairs: [
      // Hood pair for DOGE copycat #1 (highest volume).
      {
        chainId: 'robinhood', dexId: 'uniswap', pairAddress: '0xf110000000000000000000000000000000000001',
        labels: ['v4'],
        baseToken: { address: DOGE1, name: 'Doge One', symbol: 'DOGE' },
        quoteToken: { address: USDG, name: 'Global Dollar', symbol: 'USDG' },
        priceNative: '0.001', priceUsd: '0.001',
        volume: { h24: 90000 }, liquidity: { usd: 10000 },
        marketCap: 100000, fdv: 100000, pairCreatedAt: 1795000000000,
        txns: { h24: { buys: 10, sells: 9 } },
        url: 'https://dexscreener.com/robinhood/0xf110000000000000000000000000000000000001',
      },
      // Hood pair for DOGE copycat #2 (lower volume).
      {
        chainId: 'robinhood', dexId: 'ramses', pairAddress: '0xf220000000000000000000000000000000000002',
        labels: ['v3'],
        baseToken: { address: DOGE2, name: 'Doge Two', symbol: 'DOGE' },
        quoteToken: { address: USDG, name: 'Global Dollar', symbol: 'USDG' },
        priceNative: '0.002', priceUsd: '0.002',
        volume: { h24: 5000 }, liquidity: { usd: 2000 },
        marketCap: 20000, fdv: 20000, pairCreatedAt: 1795000000000,
        txns: { h24: { buys: 5, sells: 4 } },
        url: 'https://dexscreener.com/robinhood/0xf220000000000000000000000000000000000002',
      },
      // Second pair for copycat #1 (same address, lower volume).
      {
        chainId: 'robinhood', dexId: 'uniswap', pairAddress: '0xf330000000000000000000000000000000000003',
        labels: ['v4'],
        baseToken: { address: DOGE1, name: 'Doge One', symbol: 'DOGE' },
        quoteToken: { address: PONS, name: 'Pons', symbol: 'PONS' },
        priceNative: '0.001', priceUsd: '0.001',
        volume: { h24: 1000 }, liquidity: { usd: 500 },
        marketCap: 100000, fdv: 100000, pairCreatedAt: 1795000000000,
        txns: { h24: { buys: 1, sells: 1 } },
        url: 'https://dexscreener.com/robinhood/0xf330000000000000000000000000000000000003',
      },
    ],
  };
}

test('dexscreenerPools ambiguous unknown symbol returns candidates, never merged pairs or one price', async () => {
  fetchImpl = async (call) => {
    assert.match(call.url, /api\.dexscreener\.com\/latest\/dex\/search\?q=DOGE/);
    return json(200, ambiguousFixture());
  };
  const out = await dexscreenerPools(ctx(), { token: 'doge' });
  assert.equal(out.ok, true);
  assert.equal(out.ambiguous, true);
  assert.deepEqual(out.pairs, []);
  assert.equal(out.pairsFound, 0);
  assert.equal(out.priceUsd, null);
  assert.equal(out.totalVolumeH24Usd, 0);
  const candidates = out.candidates as Record<string, unknown>[];
  assert.equal(candidates.length, 2);
  // Highest top volume first; copycat #1 groups its two pairs.
  assert.equal(candidates[0]?.address, DOGE1.toLowerCase());
  assert.equal(candidates[0]?.symbol, 'DOGE');
  assert.equal(candidates[0]?.name, 'Doge One');
  assert.equal(candidates[0]?.pairsFound, 2);
  assert.equal(candidates[0]?.topVolumeH24Usd, 90000);
  assert.equal(candidates[1]?.address, DOGE2.toLowerCase());
  assert.equal(candidates[1]?.pairsFound, 1);
  assert.equal(candidates[1]?.topVolumeH24Usd, 5000);
  assert.match(String(out.coverageNote), /More than one token/);
  assert.match(String(out.coverageNote), /Retry with the token address/);
});

function singleUnknownFixture() {
  return {
    schemaVersion: '1.0.0',
    pairs: [
      {
        chainId: 'robinhood', dexId: 'uniswap', pairAddress: '0x4444000000000000000000000000000000000004',
        labels: ['v4'],
        baseToken: { address: '0x0000000000000000000000000000000000000044', name: 'Zeta Token', symbol: 'ZETA' },
        quoteToken: { address: USDG, name: 'Global Dollar', symbol: 'USDG' },
        priceNative: '0.5', priceUsd: '0.5',
        volume: { h24: 12345 }, liquidity: { usd: 8000 },
        marketCap: 500000, fdv: 500000, pairCreatedAt: 1795000000000,
        txns: { h24: { buys: 20, sells: 18 } },
        url: 'https://dexscreener.com/robinhood/0x4444000000000000000000000000000000000004',
      },
    ],
  };
}

test('dexscreenerPools unknown symbol with exactly one address returns its pairs normally', async () => {
  fetchImpl = async (call) => {
    assert.match(call.url, /api\.dexscreener\.com\/latest\/dex\/search\?q=ZETA/);
    return json(200, singleUnknownFixture());
  };
  const out = await dexscreenerPools(ctx(), { token: 'zeta' });
  assert.equal(out.ok, true);
  assert.equal(out.ambiguous, undefined);
  assert.equal(out.pairsFound, 1);
  assert.equal(out.priceUsd, 0.5);
  assert.equal(out.totalVolumeH24Usd, 12345);
  assert.equal((out.pairs as Record<string, unknown>[])[0]?.pairAddress, '0x4444000000000000000000000000000000000004');
});

// --- empty result / coverage note -------------------------------------------

test('dexscreenerPools POLYDASH returns an empty list with a coverage note, not an error', async () => {
  fetchImpl = async (call) => {
    // The handler lowercases addresses before calling the API.
    assert.match(call.url, /dex\/tokens\/0x319525528f42167ef7fc18b77b889958080568e4/);
    return json(200, { schemaVersion: '1.0.0', pairs: [] });
  };
  const out = await dexscreenerPools(ctx(), { token: POLYDASH });
  assert.equal(out.ok, true);
  assert.deepEqual(out.pairs, []);
  assert.equal(out.pairsFound, 0);
  assert.equal(out.priceUsd, null);
  assert.equal(out.totalVolumeH24Usd, 0);
  assert.match(String(out.coverageNote), /does not currently index POLYDASH/);
  assert.match(String(out.coverageNote), /not an error/);
});

test('dexscreenerPools symbol POLYDASH resolves to the canonical address and is the same coverage case', async () => {
  fetchImpl = async (call) => {
    // Known symbol: token endpoint for the canonical address, never search.
    assert.match(call.url, /dex\/tokens\/0x319525528f42167ef7fc18b77b889958080568e4/);
    assert.equal(call.url.includes('/search'), false, 'known symbols must not use /search');
    return json(200, { schemaVersion: '1.0.0', pairs: [] });
  };
  const out = await dexscreenerPools(ctx(), { token: 'POLYDASH' });
  assert.equal(out.ok, true);
  assert.equal(out.pairsFound, 0);
  assert.match(String(out.coverageNote), /does not currently index POLYDASH/);
});

test('dexscreenerPools unindexed symbol gets the generic coverage note', async () => {
  fetchImpl = async () => json(200, { schemaVersion: '1.0.0', pairs: [] });
  const out = await dexscreenerPools(ctx(), { token: 'NOPE' });
  assert.equal(out.ok, true);
  assert.equal(out.pairsFound, 0);
  assert.match(String(out.coverageNote), /does not currently index NOPE/);
  assert.match(String(out.coverageNote), /coverage gap in DexScreener/);
});

// --- errors -----------------------------------------------------------------

test('dexscreenerPools rejects a malformed address as invalid_params', async () => {
  await assert.rejects(
    () => dexscreenerPools(ctx(), { token: '0x1234' }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 400);
      assert.equal(err.code, 'invalid_params');
      assert.equal((err as ApiError).extra?.field, 'token');
      return true;
    },
  );
  assert.equal(fetchCalls.length, 0, 'a bad address must not reach the network');
});

test('dexscreenerPools rejects a nonsense symbol as invalid_params', async () => {
  await assert.rejects(
    () => dexscreenerPools(ctx(), { token: '!!!' }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
});

test('dexscreenerPools requires the token', async () => {
  await assert.rejects(
    () => dexscreenerPools(ctx(), {}),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
});

test('dexscreenerPools rejects a limit outside 1-10', async () => {
  await assert.rejects(
    () => dexscreenerPools(ctx(), { token: USDG, limit: 11 }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
});

test('dexscreenerPools upstream 500 becomes dexscreener_unavailable', async () => {
  fetchImpl = async () => json(500, { error: 'boom' });
  await assert.rejects(
    () => dexscreenerPools(ctx(), { token: USDG }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 503);
      assert.equal(err.code, 'dexscreener_unavailable');
      return true;
    },
  );
});

// --- registry ---------------------------------------------------------------

test('registry: polypad_dexscreener_pools exists, is a visible read with a GET markets path', () => {
  process.env.WORMHOLE_VERIFY_ENABLED = 'true';
  process.env.PAY_AGENT_ENABLED = 'true';
  // Tools are added by parallel workstreams, so assert floors, not exact counts (was 84 before the Dec 3 additions).
  assert.ok(TOOLS.length >= 84, `expected at least 84 tools, got ${TOOLS.length}`);
  const t = TOOLS.find((x) => x.name === 'polypad_dexscreener_pools');
  assert.ok(t, 'polypad_dexscreener_pools must exist in TOOLS');
  assert.equal(t?.kind, 'read');
  assert.equal(t?.method, 'GET');
  assert.equal(t?.path, 'markets/dexscreener');
  assert.equal(visibleTools().some((x) => x.name === 'polypad_dexscreener_pools'), true, 'must be visible (keyless, no flag)');
  assert.ok(visibleToolCount() >= 64, `expected at least 64 visible tools, got ${visibleToolCount()}`);
});

test('runTool: polypad_dexscreener_pools answers through the registry with a stubbed upstream', async () => {
  fetchImpl = async () => json(200, usdgFixture());
  const tool = TOOLS.find((t) => t.name === 'polypad_dexscreener_pools') as never;
  const out = await runTool(ctx(), tool, { token: USDG, limit: 2 }, { client: 'test', tier: 'free', keyId: null, ref: 'test' } as never) as Record<string, unknown>;
  assert.equal(out.ok, true);
  assert.equal((out.pairs as unknown[]).length, 2);
  assert.equal(out.pairsFound, 3);
});
