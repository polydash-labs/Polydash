// Stock-token read + trade tools (v2.6.0) — unit tests.
// Run from the repo root:  npx tsx lib/agents-api/v2/stock-tokens.test.ts
// No network, no DB: global fetch is stubbed in every test (Robinhood Stock
// Token API + Velora), and the Chainlink feeds + token reads use a fake
// viem client. The live vectors are in scripts/stock-tokens-dry-run.ts
// (real data, $0). The AAPL token + feed addresses below are the real
// Robinhood Chain ones; the TSLA token address is a test stub.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, makeCtx, type Ctx } from './core';
import { TOOLS, runTool, visibleTools, visibleToolCount } from './tools';
import {
  CHAINLINK_STOCK_FEEDS, prepareStockTokenTrade, quoteStockTokenTrade, stockTokenAssets,
  stockTokenOverview, stockTokenPrices,
} from './stock-tokens';

const AAPL_TOKEN = '0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9';
const TSLA_TOKEN = '0x2222222222222222222222222222222222222222';
const AAPL_FEED = '0x6B22A786bAa607d76728168703a39Ea9C99f2cD0';
const TSLA_FEED = '0x4A1166a659A55625345e9515b32adECea5547C38';
const TSLA24_FEED = '0x39eDf5ef54150A30d2C4F1b982FbB8f93050BC37';
const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const VELORA_ROUTER = '0x6a000f20005980200259b80c5102003040001068';
const SENDER = '0x1111111111111111111111111111111111111111';
const FIXED_NOW = 1796050000;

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

// --- mocks ------------------------------------------------------------------

const mock = {
  haltTsla: false,
  omitTslaFromAll: false,
  chainlinkFail: new Set<string>(),
  simulateOk: true,
};

function aaplAsset() {
  return {
    id: 'aapl-uid',
    tokenSymbol: 'AAPL',
    tokenName: 'Apple',
    deployments: [{ contractAddress: AAPL_TOKEN, chainId: 4663 }],
    currentMultiplier: '1.001090616965388660',
    pendingMultiplier: null,
    pendingMultiplierEffectiveTime: null,
    logoUrl: 'https://example.com/aapl.png',
    tradingCapabilities: ['mint', 'burn'],
    status: 'ASSET_STATUS_ACTIVE',
    tokenDecimals: 18,
    isin: 'US0378331005',
  };
}

function tslaAsset() {
  return {
    id: 'tsla-uid',
    tokenSymbol: 'TSLA',
    tokenName: 'Tesla',
    deployments: [{ contractAddress: TSLA_TOKEN, chainId: 4663 }],
    currentMultiplier: '1.0',
    pendingMultiplier: null,
    pendingMultiplierEffectiveTime: null,
    logoUrl: 'https://example.com/tsla.png',
    tradingCapabilities: ['mint', 'burn'],
    status: 'ASSET_STATUS_ACTIVE',
    tokenDecimals: 18,
    isin: 'US88160R1014',
  };
}

function aaplQuote() {
  return {
    tokenSymbol: 'AAPL',
    deployments: [{ contractAddress: AAPL_TOKEN, chainId: 4663 }],
    bid: '352.70',
    ask: '352.73',
    currency: 'USD',
    dailyTradingVolume: '1234567.89',
    isTradingHalt: false,
    generatedAt: '2026-11-30T17:04:00.000Z',
    dailyHigh: '360.05',
    dailyLow: '352.21',
    mintBurnTokenVolume: '0',
    mintBurnUsdVolume: '0',
    tokenBid: '353.0847',
    tokenAsk: '353.1147',
  };
}

function tslaQuote() {
  return {
    tokenSymbol: 'TSLA',
    deployments: [{ contractAddress: TSLA_TOKEN, chainId: 4663 }],
    bid: '339.90',
    ask: '340.10',
    currency: 'USD',
    dailyTradingVolume: '987654.32',
    isTradingHalt: mock.haltTsla,
    generatedAt: '2026-11-30T17:04:00.000Z',
    dailyHigh: '345.00',
    dailyLow: '338.00',
    mintBurnTokenVolume: '0',
    mintBurnUsdVolume: '0',
    tokenBid: '340.00',
    tokenAsk: '340.50',
  };
}

function rhjStub() {
  fetchImpl = async (call) => {
    const url = call.url;
    if (url === 'https://api.robinhood.com/rhj/assets') return json(200, { assets: [aaplAsset(), tslaAsset()] });
    if (url === 'https://api.robinhood.com/rhj/prices/AAPL') return json(200, { quotes: [aaplQuote()] });
    if (url === 'https://api.robinhood.com/rhj/prices/TSLA') return json(200, { quotes: [tslaQuote()] });
    if (url === 'https://api.robinhood.com/rhj/prices') {
      return json(200, { quotes: mock.omitTslaFromAll ? [aaplQuote()] : [aaplQuote(), tslaQuote()] });
    }
    if (url === 'https://api.robinhood.com/rhj/corporate-actions') {
      return json(200, {
        corpActions: [
          {
            type: 'CORPORATE_ACTION_TYPE_FORWARD_SPLIT',
            status: 'CORPORATE_ACTION_STATUS_COMPLETED',
            processDate: { year: 2026, month: 11, day: 20 },
            tokenSymbol: 'AAPL',
            deployments: [{ contractAddress: AAPL_TOKEN, chainId: 4663 }],
            details: { forwardSplit: { ratio: '2:1' } },
          },
          {
            type: 'CORPORATE_ACTION_TYPE_CASH_DIVIDEND',
            status: 'CORPORATE_ACTION_STATUS_IN_PROGRESS',
            processDate: { year: 2026, month: 12, day: 4 },
            tokenSymbol: 'TSLA',
            deployments: [{ contractAddress: TSLA_TOKEN, chainId: 4663 }],
            details: { cashDividend: { amount: '0.50' } },
          },
        ],
      });
    }
    if (url.startsWith('https://apiv5.paraswap.io/prices')) {
      const dest = new URL(url).searchParams.get('destToken') ?? '';
      // Buy: USDG -> token. Sell: token -> USDG ($100 of AAPL is ~$100 of USDG).
      return json(200, {
        priceRoute: {
          destAmount: dest.toLowerCase() === USDG.toLowerCase() ? '100000000' : '283170000000000000',
          gasCostUSD: '0.01',
          bestRoute: [{ swaps: [{ swapExchanges: [{ exchange: 'Ramses', percent: 100 }] }] }],
        },
      });
    }
    if (url.startsWith('https://apiv5.paraswap.io/transactions/4663')) {
      return json(200, { to: VELORA_ROUTER, data: `0x${'12'.repeat(40)}` });
    }
    if (url.startsWith('https://aggregator-api.kyberswap.com')) return json(429, { message: 'Forbidden', status: 429 });
    throw new Error(`unexpected fetch ${url}`);
  };
}

function fakeChainClient() {
  const feedAnswers: Record<string, bigint> = {
    [AAPL_FEED.toLowerCase()]: 35247000000n,
    [TSLA_FEED.toLowerCase()]: 34025000000n,
    [TSLA24_FEED.toLowerCase()]: 34030000000n,
  };
  const client = {
    readContract: async (args: { address: string; functionName: string; args?: unknown[] }) => {
      const addr = args.address.toLowerCase();
      const fn = args.functionName;
      if (fn === 'latestRoundData') {
        if (mock.chainlinkFail.has(addr)) throw new Error('feed read failed');
        const answer = feedAnswers[addr] ?? 30000000000n;
        return [123456789n, answer, 0n, BigInt(FIXED_NOW - 120), 123456789n];
      }
      if (fn === 'decimals') {
        if (addr === USDG.toLowerCase()) return 6;
        if (addr === AAPL_TOKEN.toLowerCase() || addr === TSLA_TOKEN.toLowerCase()) return 18;
        return 8;
      }
      if (fn === 'symbol') {
        if (addr === USDG.toLowerCase()) return 'USDG';
        if (addr === AAPL_TOKEN.toLowerCase()) return 'AAPL';
        if (addr === TSLA_TOKEN.toLowerCase()) return 'TSLA';
        return 'UNKNOWN';
      }
      if (fn === 'balanceOf') {
        if (addr === USDG.toLowerCase()) return 30_000n * 10n ** 6n;
        return 10n * 10n ** 18n;
      }
      if (fn === 'allowance') return 10n ** 24n;
      throw new Error(`unexpected readContract ${fn} on ${addr}`);
    },
    simulateContract: async () => {
      throw new Error('no Uniswap pool');
    },
    call: async () => {
      if (!mock.simulateOk) throw Object.assign(new Error('execution reverted'), { shortMessage: 'execution reverted' });
      return { data: '0x' };
    },
    estimateGas: async () => 100_000n,
    getBalance: async () => 10n ** 18n,
    getBlockNumber: async () => 120300000n,
    getLogs: async () => [],
  };
  return client as never;
}

function ctx(): Ctx {
  return makeCtx(fakeChainClient(), { nowSec: () => FIXED_NOW });
}

const META = { client: 'test', tier: 'free' as const, keyId: null, ref: 'test', ip: '127.0.0.1' };

function resetMock() {
  mock.haltTsla = false;
  mock.omitTslaFromAll = false;
  mock.chainlinkFail = new Set();
  mock.simulateOk = true;
  process.env.STOCK_TOKENS_ENABLED = 'true';
  // Visible-count baseline, as in Production: Wormhole verify + pay-agent live, Longbow prepares off.
  process.env.WORMHOLE_VERIFY_ENABLED = 'true';
  process.env.PAY_AGENT_ENABLED = 'true';
}

test.beforeEach(() => {
  stubFetch();
  resetMock();
});

test.afterEach(() => {
  (globalThis as Record<string, unknown>).fetch = origFetch;
  for (const k of Object.keys(process.env)) {
    if (!(k in origEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(origEnv)) process.env[k] = v;
});

// --- registry + flag ---------------------------------------------------------

test('registry: all five tools exist, with the right kinds, methods, and paths', () => {
  assert.equal(TOOLS.length, 97); // +1 polypad_get_launch_terms (Dec 5, 2026)
  const expect: Record<string, { kind: string; method: string; path: string }> = {
    polypad_stock_token_prices: { kind: 'read', method: 'GET', path: 'stock-tokens/prices' },
    polypad_stock_token_overview: { kind: 'read', method: 'GET', path: 'stock-tokens/overview' },
    polypad_stock_token_assets: { kind: 'read', method: 'GET', path: 'stock-tokens/assets' },
    polypad_quote_stock_token_trade: { kind: 'read', method: 'GET', path: 'stock-tokens/quote-trade' },
    polypad_prepare_stock_token_trade: { kind: 'prepare', method: 'POST', path: 'prepare/stock-token-trade' },
  };
  for (const [name, e] of Object.entries(expect)) {
    const t = TOOLS.find((x) => x.name === name);
    assert.ok(t, `${name} must exist in TOOLS`);
    assert.equal(t?.kind, e.kind);
    assert.equal(t?.method, e.method);
    assert.equal(t?.path, e.path);
  }
  assert.equal(Object.keys(CHAINLINK_STOCK_FEEDS).length, 39);
});

test('flag: hidden (76 visible) and refused with stock_tokens_disabled while off', async () => {
  process.env.STOCK_TOKENS_ENABLED = 'false';
  assert.equal(visibleToolCount(), 73); // lockdown: -4 owner-only tools, +1 launch terms
  for (const name of ['polypad_stock_token_prices', 'polypad_stock_token_overview', 'polypad_stock_token_assets', 'polypad_quote_stock_token_trade', 'polypad_prepare_stock_token_trade']) {
    assert.equal(visibleTools().some((t) => t.name === name), false, `${name} must be hidden while the flag is off`);
  }
  const tool = TOOLS.find((t) => t.name === 'polypad_stock_token_prices') as never;
  await assert.rejects(
    () => runTool(ctx(), tool, {}, META as never, false),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 409);
      assert.equal(err.code, 'stock_tokens_disabled');
      return true;
    },
  );
});

test('flag: visible (81) once on', () => {
  process.env.STOCK_TOKENS_ENABLED = 'true';
  assert.equal(visibleToolCount(), 78); // lockdown: -4 owner-only tools, +1 launch terms
  assert.equal(visibleTools().some((t) => t.name === 'polypad_prepare_stock_token_trade'), true);
});

// --- prices ------------------------------------------------------------------

test('prices: single symbol returns the Robinhood token price next to the Chainlink feed, with the spread', async () => {
  rhjStub();
  const out = await stockTokenPrices(ctx(), { symbol: 'AAPL' }) as Record<string, unknown>;
  assert.equal(out.ok, true);
  const row = (out.prices as Record<string, unknown>[])[0];
  assert.equal(row.symbol, 'AAPL');
  assert.equal(row.tokenAddress, AAPL_TOKEN);
  assert.equal(row.multiplier, 1.00109061696538866);
  const rhj = row.robinhood as Record<string, unknown>;
  assert.equal(rhj.tokenBid, 353.0847);
  assert.equal(rhj.tokenAsk, 353.1147);
  assert.equal(rhj.tokenMid, 353.0997);
  assert.equal(rhj.underlyingBid, 352.7);
  assert.equal(rhj.underlyingAsk, 352.73);
  const cl = row.chainlink as Record<string, unknown>;
  assert.equal(cl.priceUsd, 352.47);
  assert.equal(cl.ageSeconds, 120);
  assert.equal(cl.stale, false);
  assert.equal(row.spreadPct, 0.18);
  assert.equal(row.chainlink247, null);
});

test('prices: a 24/7 variant feed is shown alongside the plain feed', async () => {
  rhjStub();
  const out = await stockTokenPrices(ctx(), { symbol: 'TSLA' }) as Record<string, unknown>;
  const row = (out.prices as Record<string, unknown>[])[0];
  assert.equal((row.chainlink as Record<string, unknown>).priceUsd, 340.25);
  const cl247 = row.chainlink247 as Record<string, unknown>;
  assert.equal(cl247.symbol, 'TSLA24');
  assert.equal(cl247.priceUsd, 340.3);
});

test('prices: no symbol lists the 39 Chainlink-covered tokens', async () => {
  rhjStub();
  const out = await stockTokenPrices(ctx(), {}) as Record<string, unknown>;
  assert.equal(out.count, 39);
  const covered = out.covered as Record<string, unknown>[];
  assert.equal(covered.find((c) => c.symbol === 'AAPL')?.address, AAPL_FEED);
  assert.equal(covered.find((c) => c.symbol === 'TSLA24')?.is247, true);
  assert.equal(covered.filter((c) => c.is247).length, 4);
  assert.equal(out.totalTokens, 205);
});

test('prices: unknown symbol is invalid_params, not an outage', async () => {
  rhjStub();
  await assert.rejects(
    () => stockTokenPrices(ctx(), { symbol: 'NOPE' }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 400);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
});

test('prices: a missing Robinhood quote degrades the row instead of failing the call', async () => {
  rhjStub();
  mock.omitTslaFromAll = true;
  const out = await stockTokenPrices(ctx(), { symbols: 'AAPL,TSLA' }) as Record<string, unknown>;
  assert.equal(out.count, 2);
  const rows = out.prices as Record<string, unknown>[];
  assert.equal(rows[0].symbol, 'AAPL');
  assert.equal(rows[1].symbol, 'TSLA');
  assert.equal(rows[1].robinhood, null);
  assert.match(String(rows[1].note), /no quote/);
  assert.equal((rows[1].chainlink as Record<string, unknown>).priceUsd, 340.25);
});

test('prices: a failed Chainlink read degrades to Robinhood only', async () => {
  rhjStub();
  mock.chainlinkFail = new Set([TSLA_FEED.toLowerCase()]);
  const out = await stockTokenPrices(ctx(), { symbol: 'TSLA' }) as Record<string, unknown>;
  const row = (out.prices as Record<string, unknown>[])[0];
  assert.equal(row.chainlink, null);
  assert.equal(row.spreadPct, null);
  assert.equal((row.robinhood as Record<string, unknown>).tokenMid, 340.25);
  assert.match(String(row.note), /No Chainlink feed/);
});

// --- overview -----------------------------------------------------------------

test('overview: one row per covered token with the spread, plus the universe summary', async () => {
  rhjStub();
  const out = await stockTokenOverview(ctx(), {}) as Record<string, unknown>;
  assert.equal(out.count, 35);
  const rows = out.rows as Record<string, unknown>[];
  const aapl = rows.find((r) => r.symbol === 'AAPL')!;
  assert.equal(aapl.tokenAddress, AAPL_TOKEN);
  assert.equal(aapl.robinhoodTokenPrice, 353.0997);
  assert.equal(aapl.chainlinkPrice, 352.47);
  assert.equal(aapl.spreadPct, 0.18);
  assert.equal(aapl.feedAgeSeconds, 120);
  assert.equal(aapl.isTradingHalt, false);
  const summary = out.summary as Record<string, unknown>;
  assert.equal(summary.totalTokens, 2);
  assert.equal(summary.chainlinkCovered, 35);
  assert.equal(summary.with247Feed, 4);
  assert.equal(summary.haltedCount, 0);
  assert.deepEqual(summary.topByVolume, [
    { symbol: 'AAPL', dailyTradingVolume: 1234567.89 },
    { symbol: 'TSLA', dailyTradingVolume: 987654.32 },
  ]);
});

test('overview: a halted token shows up in the summary', async () => {
  rhjStub();
  mock.haltTsla = true;
  const out = await stockTokenOverview(ctx(), {}) as Record<string, unknown>;
  const summary = out.summary as Record<string, unknown>;
  assert.deepEqual(summary.halted, ['TSLA']);
  assert.equal(summary.haltedCount, 1);
});

// --- assets -------------------------------------------------------------------

test('assets: catalog with multiplier, search, and symbol filter', async () => {
  rhjStub();
  const all = await stockTokenAssets(ctx(), {}) as Record<string, unknown>;
  assert.equal(all.totalTokens, 2);
  assert.equal(all.count, 2);
  const rows = all.rows as Record<string, unknown>[];
  assert.equal(rows[0].symbol, 'AAPL');
  assert.equal(rows[0].address, AAPL_TOKEN);
  assert.equal(rows[0].multiplier, 1.00109061696538866);
  const q = await stockTokenAssets(ctx(), { q: 'tesla' }) as Record<string, unknown>;
  assert.equal(q.count, 1);
  assert.equal((q.rows as Record<string, unknown>[])[0].symbol, 'TSLA');
  const sym = await stockTokenAssets(ctx(), { symbol: 'AAPL' }) as Record<string, unknown>;
  assert.equal(sym.count, 1);
});

test('assets: corporate actions, most-recent first, with a symbol filter', async () => {
  rhjStub();
  const out = await stockTokenAssets(ctx(), { what: 'corporate-actions' }) as Record<string, unknown>;
  assert.equal(out.count, 2);
  const rows = out.rows as Record<string, unknown>[];
  assert.equal(rows[0].type, 'FORWARD_SPLIT');
  assert.equal(rows[0].processDate, '2026-11-20');
  assert.equal(rows[0].symbol, 'AAPL');
  assert.equal(rows[0].address, AAPL_TOKEN);
  assert.equal(rows[0].status, 'COMPLETED');
  assert.deepEqual(rows[0].details, { forwardSplit: { ratio: '2:1' } });
  assert.equal(rows[1].type, 'CASH_DIVIDEND');
  const filtered = await stockTokenAssets(ctx(), { what: 'corporate-actions', symbol: 'TSLA' }) as Record<string, unknown>;
  assert.equal(filtered.count, 1);
});

test('assets: an unknown what is invalid_params', async () => {
  rhjStub();
  await assert.rejects(
    () => stockTokenAssets(ctx(), { what: 'dividends' }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
});

// --- quote trade ---------------------------------------------------------------

test('quote trade: buy spends a fixed USDG amount at the live token ask', async () => {
  rhjStub();
  const out = await quoteStockTokenTrade(ctx(), { symbol: 'AAPL', side: 'buy', amountUsd: 100 }) as Record<string, unknown>;
  assert.equal(out.ok, true);
  const st = out.stockToken as Record<string, unknown>;
  assert.equal(st.symbol, 'AAPL');
  assert.equal(st.address, AAPL_TOKEN);
  assert.equal(st.side, 'buy');
  assert.equal(st.amountUsd, 100);
  assert.equal(st.priceUsd, 353.1147);
  assert.equal(st.priceSource, 'Robinhood token ask');
  assert.equal(st.usdgAmount, '100000000');
  const quote = out.quote as Record<string, unknown>;
  assert.equal(quote.best, 'velora');
  assert.equal(quote.amountIn, '100000000');
  assert.equal((quote.tokenIn as Record<string, unknown>).symbol, 'USDG');
  assert.equal((quote.tokenOut as Record<string, unknown>).symbol, 'AAPL');
});

test('quote trade: sell converts the USD amount to token units at the live token bid', async () => {
  rhjStub();
  const out = await quoteStockTokenTrade(ctx(), { symbol: 'AAPL', side: 'sell', amountUsd: 100 }) as Record<string, unknown>;
  const st = out.stockToken as Record<string, unknown>;
  assert.equal(st.side, 'sell');
  assert.equal(st.priceUsd, 353.0847);
  assert.equal(st.priceSource, 'Robinhood token bid');
  // 100 USD / $353.0847 per token, in 18-decimal base units.
  const expected = (10000n * 10n ** 36n) / (100n * 353084700000000000000n);
  assert.equal(st.tokenAmount, expected.toString());
  const quote = out.quote as Record<string, unknown>;
  assert.equal(quote.amountIn, expected.toString());
  assert.equal((quote.tokenIn as Record<string, unknown>).symbol, 'AAPL');
  assert.equal((quote.tokenOut as Record<string, unknown>).symbol, 'USDG');
});

test('quote trade: above the $25,000 cap is invalid_params', async () => {
  rhjStub();
  await assert.rejects(
    () => quoteStockTokenTrade(ctx(), { symbol: 'AAPL', side: 'buy', amountUsd: 25001 }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
});

test('quote trade: a halted token refuses with stock_token_halted', async () => {
  rhjStub();
  mock.haltTsla = true;
  await assert.rejects(
    () => quoteStockTokenTrade(ctx(), { symbol: 'TSLA', side: 'buy', amountUsd: 100 }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 409);
      assert.equal(err.code, 'stock_token_halted');
      return true;
    },
  );
});

// --- prepare trade --------------------------------------------------------------

const prepareTool = TOOLS.find((t) => t.name === 'polypad_prepare_stock_token_trade') as never;

function prepareInput(over: Record<string, unknown> = {}) {
  return { from: SENDER, symbol: 'AAPL', side: 'buy', amountUsd: 100, ...over };
}

test('prepare trade: above the $25,000 cap is invalid_params', async () => {
  rhjStub();
  await assert.rejects(
    () => runTool(ctx(), prepareTool, prepareInput({ amountUsd: 25001 }), META as never, false),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
});

test('prepare trade: above $1,000 without confirmLarge needs confirm_large_required', async () => {
  rhjStub();
  await assert.rejects(
    () => runTool(ctx(), prepareTool, prepareInput({ amountUsd: 5000 }), META as never, false),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 400);
      assert.equal(err.code, 'confirm_large_required');
      return true;
    },
  );
});

test('prepare trade: unknown symbol is invalid_params', async () => {
  rhjStub();
  await assert.rejects(
    () => runTool(ctx(), prepareTool, prepareInput({ symbol: 'NOPE' }), META as never, false),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
});

test('prepare trade: a halted token refuses with stock_token_halted', async () => {
  rhjStub();
  mock.haltTsla = true;
  await assert.rejects(
    () => runTool(ctx(), prepareTool, prepareInput({ symbol: 'TSLA' }), META as never, false),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 409);
      assert.equal(err.code, 'stock_token_halted');
      return true;
    },
  );
});

test('prepare trade: buy returns the unsigned Velora transaction with the stock-token block', async () => {
  rhjStub();
  const out = await runTool(ctx(), prepareTool, prepareInput(), META as never, false) as Record<string, unknown>;
  assert.equal(out.ok, true);
  const st = out.stockToken as Record<string, unknown>;
  assert.equal(st.symbol, 'AAPL');
  assert.equal(st.address, AAPL_TOKEN);
  assert.equal(st.side, 'buy');
  assert.equal(st.amountUsd, 100);
  assert.equal(st.priceUsd, 353.1147);
  assert.equal(st.usdgAmount, '100000000');
  const summary = out.summary as Record<string, unknown>;
  assert.match(String((summary.lines as string[])[0]), /Buy \$100 of AAPL at \$353\.1147 per token/);
  const signing = out.signing as Record<string, unknown>;
  assert.match(String(signing.url), /\/sign/);
  const txs = out.transactions as Record<string, unknown>[];
  assert.equal(txs.length, 1);
  assert.equal(String(txs[0].to).toLowerCase(), VELORA_ROUTER.toLowerCase());
  assert.equal(txs[0].data, `0x${'12'.repeat(40)}`);
});

test('prepare trade: sell returns the token amount computed from the live bid', async () => {
  rhjStub();
  const out = await runTool(ctx(), prepareTool, prepareInput({ side: 'sell' }), META as never, false) as Record<string, unknown>;
  assert.equal(out.ok, true);
  const st = out.stockToken as Record<string, unknown>;
  assert.equal(st.side, 'sell');
  assert.equal(st.priceUsd, 353.0847);
  const expected = (10000n * 10n ** 36n) / (100n * 353084700000000000000n);
  assert.equal(st.tokenAmount, expected.toString());
  const summary = out.summary as Record<string, unknown>;
  assert.match(String((summary.lines as string[])[0]), /Sell about 0\.2832/);
});
