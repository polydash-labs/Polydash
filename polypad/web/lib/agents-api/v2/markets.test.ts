// Markets read tools (v2.6.0) — unit tests.
// Run from the repo root:  npx tsx lib/agents-api/v2/markets.test.ts
// No network, no DB: global fetch is stubbed in every test, and the
// Chainlink reads use a fake viem client. The live vectors are in
// scripts/plus10-dry-run.ts (real data, $0).

import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, makeCtx } from './core';
import { TOOLS, runTool, visibleTools, visibleToolCount } from './tools';
import { chainlinkPrices, duneAnalytics, geminiMarkets, krakenMarkets, krakenPaperTrade } from './markets';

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
  delete process.env.DUNE_API_KEY;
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

function fakeChainClient(round: { answer: bigint; updatedAt: bigint; decimals: number }) {
  return {
    readContract: async (args: { functionName: string }) => {
      if (args.functionName === 'latestRoundData') {
        return [123456789n, round.answer, 1795977366n, round.updatedAt, 123456789n];
      }
      if (args.functionName === 'decimals') return round.decimals;
      throw new Error(`unexpected call ${args.functionName}`);
    },
  } as never;
}

// --- Kraken markets ---------------------------------------------------------

function krakenTickerStub(price: string) {
  fetchImpl = async (call) => {
    assert.match(call.url, /api\.kraken\.com\/0\/public\/Ticker/);
    return json(200, {
      error: [],
      // Kraken keys the result by its canonical pair name (XXBTZUSD),
      // not the pair you asked for (XBTUSD).
      result: {
        XXBTZUSD: {
          a: ['60370.0', '1', '1.0'], b: ['60360.0', '1', '1.0'],
          c: [price, '0.01'], v: ['100.0', '500.0'], p: ['60000.0', '60100.0'],
          t: [100, 900], l: ['59000.0', '58500.0'], h: ['61000.0', '61500.0'], o: '59500.0',
        },
      },
    });
  };
}

test('krakenMarkets ticker parses the Kraken quote', async () => {
  krakenTickerStub('60362.5');
  const out = await krakenMarkets(ctx(), { pair: 'BTC' });
  assert.equal(out.ok, true);
  assert.equal(out.pair, 'XBTUSD');
  assert.equal(out.price, 60362.5);
  assert.equal(out.ask, 60370);
  assert.equal(out.bid, 60360);
  assert.equal(out.open, 59500);
  assert.equal(out.high24h, 61500);
  assert.equal(out.low24h, 58500);
});

test('krakenMarkets book returns aggregated levels with the L3 note', async () => {
  fetchImpl = async () => json(200, {
    error: [],
    result: { XETHZUSD: { asks: [['1670.0', '2.5', '1'], ['1671.0', '1.0', '1']], bids: [['1665.0', '3.0', '1']] } },
  });
  const out = await krakenMarkets(ctx(), { pair: 'ETH', what: 'book', limit: 2 });
  assert.equal(out.ok, true);
  assert.equal((out.asks as unknown[]).length, 2);
  assert.equal(((out.asks as Record<string, unknown>[])[0] as Record<string, unknown>).price, 1670);
  assert.equal((out.bids as unknown[]).length, 1);
  assert.match(String(out.note), /WebSocket/);
});

test('krakenMarkets ohlc parses candles', async () => {
  fetchImpl = async () => json(200, {
    error: [],
    result: {
      XXBTZUSD: [
        [1795977000, '60000.0', '60500.0', '59900.0', '60362.5', '60100.0', '12.5', 42],
        [1795977060, '60362.5', '60400.0', '60300.0', '60380.0', '60350.0', '8.1', 31],
      ],
      last: 1795977060,
    },
  });
  const out = await krakenMarkets(ctx(), { pair: 'BTC', what: 'ohlc', interval: 60, limit: 2 });
  assert.equal(out.ok, true);
  assert.equal((out.candles as unknown[]).length, 2);
  assert.equal(((out.candles as Record<string, unknown>[])[0] as Record<string, unknown>).close, 60362.5);
});

test('krakenMarkets trades parses recent trades', async () => {
  fetchImpl = async () => json(200, {
    error: [],
    result: { XXBTZUSD: [['60362.5', '0.01', '1795977000.5', 'b', 'm', ''], ['60360.0', '0.02', '1795977001.5', 's', 'm', '']], last: '1795977001' },
  });
  const out = await krakenMarkets(ctx(), { pair: 'BTC', what: 'trades', limit: 2 });
  assert.equal(out.ok, true);
  assert.equal((out.trades as unknown[]).length, 2);
  assert.equal(((out.trades as Record<string, unknown>[])[0] as Record<string, unknown>).side, 'buy');
  assert.equal(((out.trades as Record<string, unknown>[])[1] as Record<string, unknown>).side, 'sell');
});

test('krakenMarkets futures filters perps by base', async () => {
  fetchImpl = async (call) => {
    assert.match(call.url, /futures\.kraken\.com/);
    return json(200, {
      result: 'success',
      tickers: [
        { symbol: 'FF_XBTUSD_270326', last: 61314, bid: 61300, ask: 61330, markPrice: 61314, openInterest: 500, volume24h: 100 },
        { symbol: 'PF_XBTUSD', last: 60400, bid: 60390, ask: 60410, markPrice: 60400, openInterest: 1234, volume24h: 5678 },
        { symbol: 'PF_ETHUSD', last: 1670, bid: 1669, ask: 1671, markPrice: 1670, openInterest: 99, volume24h: 11 },
      ],
    });
  };
  const out = await krakenMarkets(ctx(), { pair: 'BTC', what: 'futures' });
  assert.equal(out.ok, true);
  assert.equal((out.perps as unknown[]).length, 2);
  // Perpetuals sort before dated futures.
  assert.equal(((out.perps as Record<string, unknown>[])[0] as Record<string, unknown>).symbol, 'PF_XBTUSD');
});

test('krakenMarkets rejects an unknown pair and a Kraken error', async () => {
  await assert.rejects(krakenMarkets(ctx(), { pair: 'NOTACOIN' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'invalid_params');
    return true;
  });
  fetchImpl = async () => json(200, { error: ['EGeneral:Internal error'], result: {} });
  await assert.rejects(krakenMarkets(ctx(), { pair: 'BTC' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'markets_unavailable');
    return true;
  });
});

// --- Kraken paper trade -----------------------------------------------------

test('krakenPaperTrade simulates a buy at the live price with the 0.26% fee', async () => {
  krakenTickerStub('60000.0');
  const out = await krakenPaperTrade(ctx(), { pair: 'BTC', side: 'buy', amountUsd: 1000 });
  assert.equal(out.ok, true);
  assert.equal(out.mode, 'paper');
  assert.equal(out.fillPriceUsd, 60000);
  assert.equal(out.feeUsd, 2.6);
  // (1000 - 2.6) / 60000
  assert.ok(Math.abs((out.quantity as number) - 0.016623333333333334) < 1e-12);
  assert.match(String(out.note), /SIMULATION ONLY/);
});

test('krakenPaperTrade values a paper position against an entry price', async () => {
  krakenTickerStub('66000.0');
  const out = await krakenPaperTrade(ctx(), { pair: 'BTC', side: 'buy', amountUsd: 1000, entryPriceUsd: 60000 });
  assert.equal(out.paperPnlPct, 10);
  assert.ok((out.paperPnlUsd as number) > 0);
});

test('krakenPaperTrade rejects a bad side and a zero amount', async () => {
  await assert.rejects(krakenPaperTrade(ctx(), { pair: 'BTC', side: 'hold', amountUsd: 100 }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'invalid_params');
    return true;
  });
  await assert.rejects(krakenPaperTrade(ctx(), { pair: 'BTC', side: 'buy', amountUsd: 0 }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'invalid_params');
    return true;
  });
});

// --- Gemini -----------------------------------------------------------------

function geminiStubs() {
  fetchImpl = async (call) => {
    if (call.url.includes('/v1/symbols')) return json(200, ['btcusd', 'ethusd', 'solusd']);
    if (call.url.includes('/v1/pubticker/')) {
      return json(200, {
        bid: '60313.41', ask: '60320.41', last: '60281.00',
        volume: { BTC: '108.61', USD: '6547176.65', timestamp: 1796014800000 },
      });
    }
    if (call.url.includes('/v1/book/')) {
      return json(200, {
        bids: [{ price: '60311.51', amount: '0.018', timestamp: '1796014835' }],
        asks: [{ price: '60320.73', amount: '0.211', timestamp: '1796014835' }],
      });
    }
    if (call.url.includes('/v1/trades/')) {
      return json(200, [{ timestamp: 1796014827, timestampms: 1796014827450, tid: 2840141038929190, price: '60281', amount: '0.116', exchange: 'gemini', type: 'buy' }]);
    }
    if (call.url.includes('/v2/candles/')) {
      // Newest-first, as the live endpoint returns them.
      return json(200, [
        [1795910400000, 59325.24, 60864.55, 58222.89, 59962.41, 92.49],
        [1795824000000, 59869.53, 60200, 58907.99, 59325.24, 75.38],
      ]);
    }
    throw new Error(`unexpected fetch ${call.url}`);
  };
}

test('geminiMarkets ticker parses the pubticker quote', async () => {
  geminiStubs();
  const out = await geminiMarkets(ctx(), { pair: 'BTC' });
  assert.equal(out.ok, true);
  assert.equal(out.pair, 'BTCUSD');
  assert.equal(out.price, 60281);
  assert.equal(out.bid, 60313.41);
  assert.equal(out.ask, 60320.41);
  assert.equal(out.volume24h, 6547176.65);
  assert.equal(out.volumeBase24h, 108.61);
});

test('geminiMarkets book returns aggregated levels with the L2 note', async () => {
  geminiStubs();
  const out = await geminiMarkets(ctx(), { pair: 'ETH', what: 'book', limit: 1 });
  assert.equal(out.ok, true);
  assert.equal((out.asks as unknown[]).length, 1);
  assert.equal(((out.asks as Record<string, unknown>[])[0] as Record<string, unknown>).price, 60320.73);
  assert.equal(((out.bids as Record<string, unknown>[])[0] as Record<string, unknown>).price, 60311.51);
  assert.match(String(out.note), /WebSocket/);
});

test('geminiMarkets trades parses recent trades with sides', async () => {
  geminiStubs();
  const out = await geminiMarkets(ctx(), { pair: 'BTC', what: 'trades', limit: 1 });
  assert.equal(out.ok, true);
  assert.equal((out.trades as unknown[]).length, 1);
  assert.equal(((out.trades as Record<string, unknown>[])[0] as Record<string, unknown>).price, 60281);
  assert.equal(((out.trades as Record<string, unknown>[])[0] as Record<string, unknown>).side, 'buy');
});

test('geminiMarkets candles returns chronological candles', async () => {
  geminiStubs();
  const out = await geminiMarkets(ctx(), { pair: 'BTC', what: 'candles', interval: '1day', limit: 2 });
  assert.equal(out.ok, true);
  assert.equal((out.candles as unknown[]).length, 2);
  // The endpoint returns newest-first; the tool returns chronological.
  assert.equal(((out.candles as Record<string, unknown>[])[0] as Record<string, unknown>).close, 59325.24);
  assert.equal(((out.candles as Record<string, unknown>[])[1] as Record<string, unknown>).close, 59962.41);
});

test('geminiMarkets rejects an unlisted pair and a bad interval', async () => {
  geminiStubs();
  await assert.rejects(geminiMarkets(ctx(), { pair: 'FAKEUSD' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'invalid_params');
    return true;
  });
  await assert.rejects(geminiMarkets(ctx(), { pair: 'BTC', what: 'candles', interval: '2h' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'invalid_params');
    return true;
  });
});

// --- Chainlink --------------------------------------------------------------

test('chainlinkPrices lists the served feeds without a feed argument', async () => {
  const out = await chainlinkPrices(ctx(), {});
  assert.equal(out.ok, true);
  assert.equal(out.count, 16);
  assert.ok(((out.feeds as Record<string, unknown>[]) ?? []).some((f) => f.symbol === 'ETH'));
  assert.ok(((out.feeds as Record<string, unknown>[]) ?? []).some((f) => f.symbol === 'AAPL'));
});

test('chainlinkPrices reads ETH on-chain and reports the age', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const c = makeCtx(fakeChainClient({ answer: 166599000000n, updatedAt: BigInt(nowSec - 120), decimals: 8 }));
  const out = await chainlinkPrices(c, { feed: 'ETH' });
  assert.equal(out.ok, true);
  assert.equal(out.priceUsd, 1665.99);
  assert.equal(out.decimals, 8);
  assert.equal(out.ageSeconds, 120);
  assert.equal(out.stale, false);
});

test('chainlinkPrices flags a stock feed hours old and rejects an unknown feed', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const c = makeCtx(fakeChainClient({ answer: 35838526022n, updatedAt: BigInt(nowSec - 7200), decimals: 8 }));
  const out = await chainlinkPrices(c, { feed: 'AAPL' });
  assert.equal(out.priceUsd, 358.38526022);
  assert.equal(out.stale, true);
  assert.match(String(out.note), /24\/5/);
  await assert.rejects(chainlinkPrices(ctx(), { feed: 'DOGE' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'invalid_params');
    return true;
  });
});

// --- Dune -------------------------------------------------------------------

function duneStubs() {
  fetchImpl = async (call) => {
    if (call.url.includes('/sql/execute')) {
      assert.match(call.url, /api\.dune\.com\/api\/v1\/sql\/execute/);
      assert.equal((call.init.headers as Record<string, string>)['x-dune-api-key'], 'test-dune-key');
      return json(200, { execution_id: 'exec-1', state: 'QUERY_STATE_PENDING' });
    }
    if (call.url.includes('/execution/exec-1/results')) {
      return json(200, {
        state: 'QUERY_STATE_COMPLETED',
        result: {
          metadata: { column_names: ['symbol', 'volume_usd'] },
          rows: [{ symbol: 'POLYDASH', volume_usd: 12345 }],
          total_row_count: 1,
        },
      });
    }
    throw new Error(`unexpected fetch ${call.url}`);
  };
}

test('duneAnalytics env-gates with dune_not_configured', async () => {
  await assert.rejects(duneAnalytics(ctx(), { question: 'top_tokens' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'dune_not_configured' && e.status === 503);
    return true;
  });
});

test('duneAnalytics runs a canned question and returns rows', async () => {
  process.env.DUNE_API_KEY = 'test-dune-key';
  duneStubs();
  const out = await duneAnalytics(ctx(), { question: 'top_tokens', limit: 5 });
  assert.equal(out.ok, true);
  assert.equal(out.status, 'completed');
  assert.equal(out.question, 'top_tokens');
  assert.equal((out.rows as unknown[]).length, 1);
  assert.equal(((out.rows as Record<string, unknown>[])[0] as Record<string, unknown>).symbol, 'POLYDASH');
  // The canned SQL filters on the Hood chain.
  assert.match(fetchCalls[0]?.url ?? '', /sql\/execute/);
  const body = JSON.parse(String((fetchCalls[0]?.init as Record<string, unknown>).body ?? '{}')) as Record<string, unknown>;
  assert.match(String(body.query_sql), /blockchain = 'robinhood'/);
});

test('duneAnalytics rejects non-read SQL and resumes a running query by id', async () => {
  process.env.DUNE_API_KEY = 'test-dune-key';
  await assert.rejects(duneAnalytics(ctx(), { sql: 'DROP TABLE dex.trades' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'invalid_params');
    return true;
  });
  await assert.rejects(duneAnalytics(ctx(), { question: 'nope' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'invalid_params');
    return true;
  });
  duneStubs();
  const out = await duneAnalytics(ctx(), { executionId: 'exec-1' });
  assert.equal(out.status, 'completed');
  assert.equal(fetchCalls.length, 1, 'resume must not re-execute the query');
});

// --- registry ---------------------------------------------------------------

test('registry: all six markets tools exist, are visible reads with GET paths', () => {
  process.env.WORMHOLE_VERIFY_ENABLED = 'true';
  process.env.PAY_AGENT_ENABLED = 'true';
  const names = ['polypad_kraken_markets', 'polypad_kraken_paper_trade', 'polypad_gemini_markets', 'polypad_chainlink_prices', 'polypad_hood_analytics', 'polypad_dexscreener_pools'];
  for (const name of names) {
    const t = TOOLS.find((x) => x.name === name);
    assert.ok(t, `${name} must exist in TOOLS`);
    assert.equal(t?.kind, 'read');
    assert.equal(t?.method, 'GET');
    assert.match(t?.path ?? '', /^markets\//);
    assert.equal(visibleTools().some((x) => x.name === name), true, `${name} must be visible`);
  }
  // Lockdown: the public count is the visible registry minus the 4 owner-only tools (Slack, Notion, Stripe, Meta Ads).
  assert.equal(visibleToolCount(), visibleTools().length - 4);
});

test('runTool: polypad_kraken_markets answers through the registry with a stubbed upstream', async () => {
  krakenTickerStub('60362.5');
  const tool = TOOLS.find((t) => t.name === 'polypad_kraken_markets') as never;
  const out = await runTool(ctx(), tool, { pair: 'BTC' }, { client: 'test', tier: 'free', keyId: null, ref: 'test' } as never) as Record<string, unknown>;
  assert.equal(out.ok, true);
  assert.equal(out.price, 60362.5);
});
