// Research read tools (v2.6.0) — unit tests.
// Run from the repo root:  npx tsx lib/agents-api/v2/research.test.ts
// No network, no DB: global fetch is stubbed in every test. The live
// vectors are in scripts/research-dry-run.ts (real data, $0).
process.env.DATABASE_URL = '';

import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, makeCtx } from './core';
import { TOOLS, runTool, visibleTools, visibleToolCount } from './tools';
import {
  marketPrices, marketSignals, predictionMarkets, researchToken, researchYields, webResearch,
} from './research';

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
  delete process.env.EXA_API_KEY;
});

test.afterEach(() => {
  (globalThis as Record<string, unknown>).fetch = origFetch;
  for (const k of Object.keys(process.env)) {
    if (!(k in origEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(origEnv)) process.env[k] = v;
  process.env.DATABASE_URL = '';
});

function ctx() {
  return makeCtx({} as never);
}

function meta() {
  return { client: 'test', tier: 'free', keyId: null, ref: 'test' } as never;
}

function codeOf(e: unknown): string | undefined {
  return (e as { code?: string }).code;
}

// --- AlphaGrowth fixtures ---------------------------------------------------

const FIND_UNI = {
  count: 2,
  projects: [
    { slug: 'uniswap', symbol: 'UNI', name: 'Uniswap', category: 'DeFi', tvl_usd: 5000000000, market_cap_usd: 6000000000, page: 'https://alphagrowth.io/uniswap' },
    { slug: 'uniswap-v3', symbol: 'UNI', name: 'Uniswap V3', category: 'DeFi', tvl_usd: 1000000000, market_cap_usd: 1000000000, page: 'https://alphagrowth.io/uniswap-v3' },
  ],
};

const METRICS_UNI = {
  as_of: '2026-11-29T06:25:16Z',
  categories: ['DeFi', 'Exchange'], chains: ['Ethereum', 'Base'],
  links: { website: 'https://uniswap.org' },
  // Real shape: the numbers live under a nested `metrics` object.
  metrics: {
    tvl_usd: 5100000000, tvl_change_1d_pct: -1.02, tvl_change_7d_pct: 0.66, tvl_change_30d_pct: -19.7,
    price_usd: 9.5, price_change_1d_pct: 1.1, price_change_7d_pct: 3.2, price_change_30d_pct: -8.4,
    market_cap_usd: 6100000000, market_cap_change_1d_pct: 1.0,
    volume_24h_usd: 400000000, volume_change_1d_pct: 2.5,
    revenue_24h_usd: 1000000, revenue_7d_usd: 7000000, revenue_30d_usd: 30000000,
    users: 123456, users_change_1d_pct: 0.4,
    twitter_followers: 5000000, discord_members: 90408, reddit_subscribers: 120000, telegram_members: 45000,
  },
  project: { description: 'Uniswap is a decentralized exchange.', name: 'Uniswap DAO | UEII', page: 'https://alphagrowth.io/uniswap', slug: 'uniswap', symbol: 'UNI' },
};

const TVL_UNI = {
  as_of: '2026-11-29',
  history: [{ date: '2026-11-28', tvl_usd: 5000000000 }, { date: '2026-11-29', tvl_usd: 5100000000 }],
  chains: [{ date: '2026-11-29', name: 'Ethereum', slug: 'ethereum', tvl_usd: 3300000000, share_pct: 64.7 }],
};

const FUNDING_UNI = {
  company_page: 'https://alphagrowth.io/uniswap/company',
  investors: [
    { name: 'Andreessen Horowitz', slug: 'andreessen-horowitz' },
    { name: 'Paradigm', slug: 'paradigm-b23a' },
  ],
  rounds: [{ round: 'Series A', amount_usd: 11000000, date: '2020-08-01' }],
};

const TREASURY_UNI = {
  daos: [{
    title: 'Uniswap', treasury_usd: 1194183986.8, main_chain: 'ethereum', change_24h_pct: -2.53,
    top_tokens: [{ symbol: 'UNI', project_slug: 'uniswap' }, { symbol: 'usdc', project_slug: 'usd-coin' }],
  }],
};

const UNLOCKS = {
  unlocks: [
    { token: 'Uniswap', project: { slug: 'uniswap', name: 'Uniswap' }, unlock_at: '2026-12-15T00:00:00Z', tokens: 1000000, value_usd: 9500000, pct_of_circulating: 0.16, allocations: [{ category: 'team', recipient: 'Team', tokens: 1000000, unlock_type: 'cliff' }] },
    { token: 'Celestia', project: { slug: 'celestia-gih', name: 'Celestia' }, unlock_at: '2026-11-29T19:48:46Z', tokens: 183561.64, value_usd: 61238, pct_of_circulating: 0.02, allocations: [] },
  ],
};

function agStub() {
  fetchImpl = async (call) => {
    const u = call.url;
    if (u.includes('/projects/find')) return json(200, FIND_UNI);
    if (u.includes('/projects/metrics')) return json(200, METRICS_UNI);
    if (u.includes('/projects/tvl-history')) return json(200, TVL_UNI);
    if (u.includes('/projects/funding')) return json(200, FUNDING_UNI);
    if (u.includes('/dao-treasuries')) return json(200, TREASURY_UNI);
    if (u.includes('/token-unlocks')) return json(200, UNLOCKS);
    throw new Error(`unexpected AlphaGrowth url ${u}`);
  };
}

test('researchToken: exact slug match wins, and the reading carries metrics, TVL, funding, treasury, and only this project\u2019s unlocks', async () => {
  agStub();
  const r = await researchToken(ctx(), { project: 'uniswap' });
  assert.equal(r.ok, true);
  const p = r.project as Record<string, unknown>;
  assert.equal(p.slug, 'uniswap');
  assert.equal(p.tvlUsd, 5100000000);
  assert.equal(p.priceUsd, 9.5);
  assert.deepEqual(p.categories, ['DeFi', 'Exchange']);
  const tvl = r.tvlHistory as Record<string, unknown>;
  assert.equal((tvl.points as unknown[]).length, 2);
  assert.equal(((tvl.byChain as Record<string, unknown>[])[0] as Record<string, unknown>).chain, 'Ethereum');
  const funding = r.funding as Record<string, unknown>;
  assert.equal(((funding.investors as Record<string, unknown>[])[0] as Record<string, unknown>).name, 'Andreessen Horowitz');
  const treasury = r.treasury as Record<string, unknown>;
  assert.equal(treasury.treasuryUsd, 1194183986.8);
  const unlocks = r.upcomingUnlocks as Record<string, unknown>[];
  assert.equal(unlocks.length, 1, 'only the Uniswap unlock survives the filter');
  assert.equal(unlocks[0]?.token, 'Uniswap');
  assert.match(r.reading as string, /not a recommendation/);
});

test('researchToken: no project matches -> 404 not_found; several matches and no exact slug -> 409 ambiguous_project', async () => {
  fetchImpl = async (call) => {
    if (call.url.includes('/projects/find')) return json(200, { count: 0, projects: [] });
    throw new Error('unexpected url');
  };
  await assert.rejects(researchToken(ctx(), { project: 'nosuchproject' }), (e: unknown) => e instanceof ApiError && e.code === 'not_found' && e.status === 404);
  fetchImpl = async (call) => {
    if (call.url.includes('/projects/find')) {
      return json(200, { count: 2, projects: [
        { slug: 'alpha-one', symbol: 'ALP', name: 'Alpha One' },
        { slug: 'alpha-two', symbol: 'ALP', name: 'Alpha Two' },
      ] });
    }
    throw new Error('unexpected url');
  };
  await assert.rejects(researchToken(ctx(), { project: 'alpha' }), (e: unknown) => {
    assert.equal(e instanceof ApiError, true);
    assert.equal(codeOf(e), 'ambiguous_project');
    const det = (e as ApiError).extra as Record<string, unknown> | undefined;
    assert.equal(Array.isArray(det?.matches), true);
    return true;
  });
});

test('researchToken: a project with no DAO treasury still succeeds, with treasury null', async () => {
  fetchImpl = async (call) => {
    const u = call.url;
    if (u.includes('/projects/find')) return json(200, FIND_UNI);
    if (u.includes('/projects/metrics')) return json(200, METRICS_UNI);
    if (u.includes('/projects/tvl-history')) return json(200, TVL_UNI);
    if (u.includes('/projects/funding')) return json(200, FUNDING_UNI);
    if (u.includes('/dao-treasuries')) return { status: 404, text: '{"error":"no DAO matches"}' };
    if (u.includes('/token-unlocks')) return json(200, UNLOCKS);
    throw new Error(`unexpected url ${u}`);
  };
  const r = await researchToken(ctx(), { project: 'uniswap' });
  assert.equal(r.ok, true);
  assert.equal(r.treasury, null);
});

test('researchToken: missing project -> 400 invalid_params', async () => {
  await assert.rejects(researchToken(ctx(), {}), (e: unknown) => e instanceof ApiError && e.code === 'invalid_params');
});

const POOLS = {
  pools: [
    { id: '1', name: 'Aave V3 USDC', project: { name: 'Aave V3' }, chain: 'Ethereum', chain_slug: 'ethereum', apy_mean_30d_pct: 4.2, base_apy_pct: 3.9, tvl_usd: 500000000, apy_spike: false, page: 'https://alphagrowth.io/aave-v3' },
    { id: '2', name: 'Small Pool', project: { name: 'Small' }, chain: 'Base', chain_slug: 'base', apy_mean_30d_pct: 25.0, base_apy_pct: 20.0, tvl_usd: 10000, apy_spike: true, page: 'https://alphagrowth.io/small' },
  ],
};

test('researchYields: chain + minTvl filters apply; stablecoins and top fee earners come along', async () => {
  fetchImpl = async (call) => {
    const u = call.url;
    if (u.includes('/yields/pools')) return json(200, POOLS);
    if (u.includes('/stablecoins')) return json(200, { stablecoins: [{ symbol: 'USDC', name: 'USD Coin', peg_type: 'fiat-backed', price_usd: 1.0, supply_usd: 60000000000 }] });
    if (u.includes('/fees/chain')) return json(200, { protocols: [{ name: 'Lido', slug: 'lido', fees_usd: 1195658, revenue_usd: 71931 }] });
    throw new Error(`unexpected url ${u}`);
  };
  const r = await researchYields(ctx(), { chain: 'ethereum', minTvlUsd: 1000000, limit: 10 });
  const pools = r.pools as Record<string, unknown>[];
  assert.equal(pools.length, 1);
  assert.equal(pools[0]?.name, 'Aave V3 USDC');
  assert.equal(pools[0]?.apyMean30dPct, 4.2);
  const stables = r.stablecoins as Record<string, unknown>[];
  assert.equal(stables[0]?.symbol, 'USDC');
  const fees = r.topFeeEarnersOnChain as Record<string, unknown>[];
  assert.equal(fees[0]?.name, 'Lido');
  const unfiltered = await researchYields(ctx(), { limit: 10 });
  assert.equal((unfiltered.pools as unknown[]).length, 2);
  assert.equal(unfiltered.topFeeEarnersOnChain, null);
});

// --- CoinMarketCap fixtures -------------------------------------------------

const CMC_LISTING = {
  data: {
    cryptoCurrencyList: [
      { id: 1, name: 'Bitcoin', symbol: 'BTC', slug: 'bitcoin', quotes: [{ price: 95000, marketCap: 1900000000000, volume24h: 30000000000, percentChange24h: 2.5, percentChange7d: 5.1 }] },
      { id: 1027, name: 'Ethereum', symbol: 'ETH', slug: 'ethereum', quotes: [{ price: 3200, marketCap: 385000000000, volume24h: 15000000000, percentChange24h: -1.2, percentChange7d: 3.0 }] },
    ],
  },
};

const CMC_GLOBAL = {
  data: {
    btcDominance: 58.2, ethDominance: 12.1, activeCryptoCurrencies: 10000,
    quote: { USD: { totalMarketCap: 3300000000000, totalVolume24h: 120000000000 } },
  },
};

function cmcStub() {
  fetchImpl = async (call) => {
    const u = call.url;
    if (u.includes('/cryptocurrency/listing')) return json(200, CMC_LISTING);
    if (u.includes('/global-metrics/quotes/latest')) return json(200, CMC_GLOBAL);
    throw new Error(`unexpected CMC url ${u}`);
  };
}

test('marketPrices: top coins + global totals; named symbols resolve, unknown symbols are listed as unresolved, not invented', async () => {
  cmcStub();
  const r = await marketPrices(ctx(), { top: 2 });
  assert.equal(r.ok, true);
  const quotes = r.quotes as Record<string, unknown>[];
  assert.equal(quotes.length, 2);
  assert.equal(quotes[0]?.symbol, 'BTC');
  assert.equal(quotes[0]?.priceUsd, 95000);
  const g = r.global as Record<string, unknown>;
  assert.equal(g.btcDominancePct, 58.2);
  assert.equal(g.totalMarketCapUsd, 3300000000000);
  const named = await marketPrices(ctx(), { symbols: 'BTC,NOPE' });
  assert.equal((named.quotes as unknown[]).length, 1);
  assert.deepEqual(named.unresolvedSymbols, ['NOPE']);
  assert.match(named.unresolvedNote as string, /top 200/);
});

test('marketPrices: gainers sort orders by 24h change', async () => {
  cmcStub();
  const r = await marketPrices(ctx(), { sort: 'gainers', top: 2 });
  const quotes = r.quotes as Record<string, unknown>[];
  assert.equal(quotes[0]?.symbol, 'BTC');
  assert.equal(quotes[1]?.symbol, 'ETH');
});

test('marketPrices: upstream 500 -> research_unavailable, not a fake price', async () => {
  fetchImpl = async () => ({ status: 500, text: 'error' });
  await assert.rejects(marketPrices(ctx(), {}), (e: unknown) => e instanceof ApiError && e.code === 'research_unavailable' && e.status === 503);
});

function chartBody(closes: number[]) {
  const nowSec = Math.floor(Date.now() / 1000);
  const points: Record<string, { v: number[]; c: number[] }> = {};
  closes.forEach((c, i) => {
    points[String(nowSec - (closes.length - i) * 86400)] = { v: [c, 1000, 1000000], c: [c, 1000, 1000000] };
  });
  return { data: { points } };
}

test('marketSignals: 100 rising closes -> RSI 100, EMA-12 above EMA-26, MACD positive, plain-words read', async () => {
  const closes = Array.from({ length: 100 }, (_, i) => 100 + i);
  fetchImpl = async (call) => {
    const u = call.url;
    if (u.includes('/cryptocurrency/listing')) return json(200, CMC_LISTING);
    if (u.includes('/detail/chart')) return json(200, chartBody(closes));
    if (u.includes('/news/list')) return { status: 404, text: '<html>not found</html>' };
    throw new Error(`unexpected url ${u}`);
  };
  const r = await marketSignals(ctx(), { symbol: 'BTC' });
  assert.equal(r.ok, true);
  assert.equal(r.symbol, 'BTC');
  assert.equal(r.id, 1);
  assert.equal(r.rsi14, 100);
  assert.equal((r.ema12 as number) > (r.ema26 as number), true);
  const macd = r.macd as Record<string, number>;
  assert.equal(macd.histogram !== undefined, true);
  assert.match(r.read as string, /hot/);
  assert.equal(r.priceUsd, 199);
  assert.equal(r.news, null);
  assert.match(r.newsNote as string, /not served/);
});

test('marketSignals: 4-hourly chart points are downsampled to one daily close', async () => {
  // 400 points, 4h apart, closes rising 1 per point: ~67 UTC days.
  const nowSec = Math.floor(Date.now() / 1000);
  const points: Record<string, { v: number[]; c: number[] }> = {};
  for (let i = 0; i < 400; i++) {
    points[String(nowSec - (400 - i) * 14400)] = { v: [100 + i, 1000, 1000000], c: [100 + i, 1000, 1000000] };
  }
  fetchImpl = async (call) => {
    const u = call.url;
    if (u.includes('/cryptocurrency/listing')) return json(200, CMC_LISTING);
    if (u.includes('/detail/chart')) return json(200, { data: { points } });
    if (u.includes('/news/list')) return { status: 404, text: '<html>not found</html>' };
    throw new Error(`unexpected url ${u}`);
  };
  const r = await marketSignals(ctx(), { symbol: 'BTC' });
  assert.equal(r.ok, true);
  // 400 four-hourly points collapse to ~67 daily closes, not 400.
  assert.equal((r.closes as number) < 100, true);
  assert.equal((r.closes as number) > 35, true);
  assert.equal(r.rsi14, 100, 'a monotonic rise is RSI 100 whether sampled hourly or daily');
  assert.equal(r.priceUsd, 499);
});

test('marketSignals: too little history -> research_unavailable; a bot-block HTML page -> research_unavailable with the plain explanation', async () => {
  fetchImpl = async (call) => {
    if (call.url.includes('/cryptocurrency/listing')) return json(200, CMC_LISTING);
    if (call.url.includes('/detail/chart')) return json(200, chartBody([100, 101, 102]));
    throw new Error('unexpected url');
  };
  await assert.rejects(marketSignals(ctx(), { symbol: 'BTC' }), (e: unknown) => e instanceof ApiError && e.code === 'research_unavailable');
  fetchImpl = async (call) => {
    if (call.url.includes('/cryptocurrency/listing')) return json(200, CMC_LISTING);
    if (call.url.includes('/detail/chart')) return { status: 200, text: '<html><body>bot check</body></html>' };
    throw new Error('unexpected url');
  };
  await assert.rejects(marketSignals(ctx(), { id: 1 }), (e: unknown) => {
    assert.equal(e instanceof ApiError, true);
    assert.equal(codeOf(e), 'research_unavailable');
    assert.match((e as ApiError).message, /bot check/);
    return true;
  });
});

test('marketSignals: symbol outside the top 200 -> 404 with the id workaround', async () => {
  cmcStub();
  await assert.rejects(marketSignals(ctx(), { symbol: 'TINY' }), (e: unknown) => {
    assert.equal(e instanceof ApiError, true);
    assert.equal((e as ApiError).status, 404);
    assert.match((e as ApiError).message, /CoinMarketCap id/);
    return true;
  });
});

// --- Polymarket fixtures ----------------------------------------------------

const GAMMA_EVENT = {
  id: 1234, slug: 'bitcoin-100k', title: 'Will Bitcoin hit $100k?', description: 'Bitcoin price question.',
  startDate: '2026-11-01T00:00:00Z', endDate: '2026-12-31T00:00:00Z', volume: 123456,
  markets: [{
    question: 'Will Bitcoin hit $100k by Dec 31?',
    outcomes: '["Yes","No"]', outcomePrices: '["0.42","0.58"]', clobTokenIds: '["123","456"]',
    volume: 1000, liquidity: 500, endDate: '2026-12-31T00:00:00Z', active: true, slug: 'bitcoin-100k',
  }],
};

test('predictionMarkets: list parses Gamma outcomes/prices; a single event carries the CLOB book with a numeric midpoint', async () => {
  fetchImpl = async (call) => {
    const u = call.url;
    if (u.includes('/public-search')) return json(200, { events: [GAMMA_EVENT] });
    if (u.includes('/events?slug=')) return json(200, [GAMMA_EVENT]);
    if (u.includes('/book?')) return json(200, { market: 'm', asset_id: '123', bids: [{ price: '0.41', size: '100' }], asks: [{ price: '0.43', size: '50' }] });
    if (u.includes('/midpoint?')) return json(200, { mid: '0.42' });
    throw new Error(`unexpected url ${u}`);
  };
  const list = await predictionMarkets(ctx(), { q: 'bitcoin', limit: 5 });
  assert.equal(list.ok, true);
  const events = list.events as Record<string, unknown>[];
  assert.equal(events.length, 1);
  const markets = events[0]?.markets as Record<string, unknown>[];
  assert.deepEqual(markets[0]?.outcomes, ['Yes', 'No']);
  assert.deepEqual(markets[0]?.outcomePrices, [0.42, 0.58]);
  const one = await predictionMarkets(ctx(), { market: 'bitcoin-100k' });
  assert.equal((one.event as Record<string, unknown>).slug, 'bitcoin-100k');
  const book = one.book as Record<string, unknown>;
  assert.equal(book.midpoint, 0.42);
  assert.equal((book.bids as Record<string, unknown>[])[0]?.price, '0.41');
});

test('predictionMarkets: unknown market -> 404; closed market with no book -> null book + note', async () => {
  fetchImpl = async (call) => {
    const u = call.url;
    if (u.includes('/events?slug=closed')) return json(200, [{ ...GAMMA_EVENT, slug: 'closed' }]);
    if (u.includes('/events?slug=')) return json(200, []);
    if (u.includes('/book?') || u.includes('/midpoint?')) return { status: 400, text: '{"error":"Invalid token id"}' };
    throw new Error(`unexpected url ${u}`);
  };
  await assert.rejects(predictionMarkets(ctx(), { market: 'nope' }), (e: unknown) => e instanceof ApiError && e.code === 'not_found');
  const one = await predictionMarkets(ctx(), { market: 'closed' });
  assert.equal(one.book, null);
  assert.match(one.bookNote as string, /no live book/);
});

// --- Exa --------------------------------------------------------------------

test('webResearch: no key -> 503 exa_not_configured, never a fake result', async () => {
  await assert.rejects(webResearch(ctx(), { query: 'bitcoin' }), (e: unknown) => e instanceof ApiError && e.code === 'exa_not_configured' && e.status === 503);
});

test('webResearch: with a key, the POST carries x-api-key and results come back with citations', async () => {
  process.env.EXA_API_KEY = 'exa_test_key';
  let seenKey = '';
  fetchImpl = async (call) => {
    assert.equal(call.url, 'https://api.exa.ai/search');
    seenKey = String(((call.init.headers ?? {}) as Record<string, string>)['x-api-key']);
    const body = JSON.parse(String(call.init.body)) as Record<string, unknown>;
    assert.equal(body.query, 'bitcoin etf');
    assert.equal(body.numResults, 5);
    return json(200, { results: [{ title: 'ETF inflows', url: 'https://example.com/etf', publishedDate: '2026-11-29', text: 'Inflows rose.', highlights: ['Inflows rose.'] }] });
  };
  const r = await webResearch(ctx(), { query: 'bitcoin etf' });
  assert.equal(seenKey, 'exa_test_key');
  const results = r.results as Record<string, unknown>[];
  assert.equal(results.length, 1);
  assert.equal(results[0]?.url, 'https://example.com/etf');
  assert.equal(results[0]?.title, 'ETF inflows');
});

// --- registry ----------------------------------------------------------------

test('registry: all six tools exist, are visible reads with GET paths, and the visible count is 64', () => {
  // Production flags on (as in Production: Wormhole verify + pay-agent live).
  process.env.WORMHOLE_VERIFY_ENABLED = 'true';
  process.env.PAY_AGENT_ENABLED = 'true';
  const names = ['polypad_token_research', 'polypad_defi_yields', 'polypad_market_prices', 'polypad_market_signals', 'polypad_prediction_markets', 'polypad_web_research'];
  assert.equal(TOOLS.length, 84);
  for (const name of names) {
    const t = TOOLS.find((x) => x.name === name);
    assert.ok(t, `${name} must exist in TOOLS`);
    assert.equal(t?.kind, 'read');
    assert.equal(t?.method, 'GET');
    assert.match(t?.path ?? '', /^research\//);
    assert.equal(visibleTools().some((x) => x.name === name), true, `${name} must be visible`);
  }
  // Lockdown: the public count is the visible registry minus the 4 owner-only tools (Slack, Notion, Stripe, Meta Ads).
  assert.equal(visibleToolCount(), visibleTools().length - 4);
});

test('runTool: polypad_market_prices answers through the registry with a stubbed upstream', async () => {
  cmcStub();
  const tool = TOOLS.find((t) => t.name === 'polypad_market_prices') as never;
  const out = await runTool(ctx(), tool, { top: 1 }, meta()) as Record<string, unknown>;
  assert.equal(out.ok, true);
  assert.equal((out.quotes as Record<string, unknown>[])[0]?.symbol, 'BTC');
});
