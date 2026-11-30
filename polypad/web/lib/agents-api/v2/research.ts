/**
 * Research read tools (v2.6.0) — market + web data for agents. All read-only.
 *
 * Sources (all free; keyless unless noted):
 *   - AlphaGrowth REST https://alphagrowth.io/api/v1 — TVL, funding, unlocks,
 *     treasuries, yields, stablecoins, fees. No key, no signup. Verified live.
 *   - CoinMarketCap keyless web API https://api.coinmarketcap.com/data-api/v3
 *     — listing quotes + global metrics + the detail/chart history endpoint.
 *     No key. Verified live Nov 29.
 *     NOTE: the scan's "36 keyless endpoints at pro-api.coinmarketcap.com/
 *     public-api" do NOT serve keyless — quotes/latest answers 1005 "An API
 *     Key is required for this call" and global-metrics 500s (probed Nov 29).
 *     The ohlcv/historical and news/list paths 404 on the keyless API, so
 *     polypad_market_signals reads history from the keyless detail/chart
 *     endpoint instead (verified live), and news is reported as unavailable
 *     when it does not serve. A free CMC API key would unlock the pro-api
 *     paths — that is a key decision for Jon, not a silent switch.
 *   - Polymarket Gamma https://gamma-api.polymarket.com + CLOB
 *     https://clob.polymarket.com — reads only, no key. No trading tools:
 *     Polymarket does not serve US persons and Jon is US-based.
 *   - Exa https://api.exa.ai — cited web search. ENV-GATED on EXA_API_KEY
 *     (not set yet): the tool returns exa_not_configured until Jon supplies
 *     the key via Secure Vault. Never a fake result.
 */
import { ApiError, cached, optUint, type Ctx } from './core';

const UA = 'Polypad/2.3 (+https://polypad.family)';
const FETCH_TIMEOUT_MS = 8_000;

/** One error code for every upstream failure, naming the source. */
function unavailable(source: string, detail?: string): ApiError {
  return new ApiError(
    503,
    'research_unavailable',
    detail ?? `${source} did not answer, or answered in a format this server could not read. Try again shortly.`,
  );
}

async function fetchJson(url: string, source: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: 'application/json', 'user-agent': UA },
    });
  } catch {
    throw unavailable(source);
  }
  const text = await res.text();
  if (!res.ok) throw unavailable(source, `${source} answered HTTP ${res.status}. Try again shortly.`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw unavailable(
      source,
      `${source} answered with a web page instead of data — its bot check is blocking automated reads from this server. A free API key for ${source} would fix it; until then this tool cannot serve that data.`,
    );
  }
}

async function postJson(url: string, source: string, body: Record<string, unknown>, key?: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'user-agent': UA,
        ...(key ? { 'x-api-key': key } : {}),
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw unavailable(source);
  }
  const text = await res.text();
  if (!res.ok) throw unavailable(source, `${source} answered HTTP ${res.status}. Try again shortly.`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw unavailable(source, `${source} answered in a format this server could not read. Try again shortly.`);
  }
}

// ---------------------------------------------------------------- helpers

type Obj = Record<string, unknown>;

function asObj(v: unknown): Obj {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
}

function arrOf(v: unknown, keys: string[]): unknown[] {
  const o = asObj(v);
  for (const k of keys) if (Array.isArray(o[k])) return o[k] as unknown[];
  if (Array.isArray(v)) return v as unknown[];
  return [];
}

function strOf(o: Obj, keys: string[]): string {
  for (const k of keys) if (typeof o[k] === 'string' && (o[k] as string) !== '') return o[k] as string;
  return '';
}

function numOf(o: Obj, keys: string[]): number | null {
  for (const k of keys) if (typeof o[k] === 'number' && Number.isFinite(o[k] as number)) return o[k] as number;
  return null;
}

function reqStr(input: Record<string, unknown>, field: string, what: string): string {
  const v = typeof input[field] === 'string' ? (input[field] as string).trim() : '';
  if (!v) throw new ApiError(400, 'invalid_params', `${field} is required: ${what}.`, { field });
  return v;
}

function optStr(input: Record<string, unknown>, field: string): string | undefined {
  const v = typeof input[field] === 'string' ? (input[field] as string).trim() : '';
  return v === '' ? undefined : v;
}

/**
 * Chains the research tools accept. The underlying sources are chain-agnostic
 * (AlphaGrowth, CoinMarketCap, Polymarket, Exa), so the value is validated
 * and echoed — a caller can scope a question to Arbitrum without guessing
 * whether the tool understands it. Unknown chains are the caller's error.
 * Aliases normalize to the canonical slug ('arb' -> 'arbitrum').
 */
const RESEARCH_CHAINS = new Set([
  'arbitrum', 'arb', 'hood', 'robinhood', 'ethereum', 'eth', 'base', 'optimism',
  'polygon', 'solana', 'avalanche', 'bnb', 'berachain', 'unichain', 'ink', 'mode',
]);

function optChainParam(input: Record<string, unknown>): string | undefined {
  const raw = optStr(input, 'chain')?.toLowerCase();
  if (!raw) return undefined;
  if (!RESEARCH_CHAINS.has(raw)) {
    throw new ApiError(400, 'invalid_params', `Unknown chain "${raw}". Try arbitrum, hood, ethereum, or base.`, { field: 'chain' });
  }
  if (raw === 'arb') return 'arbitrum';
  if (raw === 'eth') return 'ethereum';
  return raw;
}

/**
 * AlphaGrowth's own chain slug for a research chain: 'arbitrum' is
 * 'arbitrum-one' there and Hood is 'robinhood-chain' (verified live Nov 30,
 * 2026 — /fees/chain?chain=arbitrum 404s, ?chain=arbitrum-one serves).
 * Other chains keep their slug.
 */
function agChainSlug(chain: string): string {
  if (chain === 'arbitrum') return 'arbitrum-one';
  if (chain === 'hood' || chain === 'robinhood') return 'robinhood-chain';
  return chain;
}

// ---------------------------------------------------------------- AlphaGrowth

const AG_BASE = 'https://alphagrowth.io/api/v1';

async function agGet(ctx: Ctx, path: string, params: Record<string, string | number>): Promise<unknown> {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
  const url = `${AG_BASE}${path}?${qs}`;
  return cached(ctx, `research-ag:${url}`, 60_000, () => fetchJson(url, 'AlphaGrowth'));
}

async function agProject(ctx: Ctx, input: Record<string, unknown>): Promise<Obj> {
  const q = reqStr(input, 'project', 'a project name, symbol, or slug (e.g. Uniswap, UNI, uniswap)');
  const found = await agGet(ctx, '/projects/find', { query: q, limit: 10 });
  let projects = arrOf(found, ['projects']).map(asObj);
  if (projects.length === 0 && q.includes('-')) {
    // find matches on name/symbol, not on the slug itself: a slug like
    // celestia-gih returns nothing, but its base name does — retry with it
    // and exact-match the slug among the results.
    const base = q.split('-')[0] as string;
    const retry = await agGet(ctx, '/projects/find', { query: base, limit: 10 });
    projects = arrOf(retry, ['projects']).map(asObj);
  }
  const lower = q.toLowerCase();
  const exact = projects.find((p) => strOf(p, ['slug']).toLowerCase() === lower || strOf(p, ['symbol']).toLowerCase() === lower);
  if (exact) return exact;
  if (projects.length === 0) {
    throw new ApiError(404, 'not_found', `No project matches "${q}". Try the project slug (e.g. uniswap, aave-v3).`, { project: q });
  }
  if (projects.length === 1) return projects[0] as Obj;
  throw new ApiError(
    409,
    'ambiguous_project',
    `More than one project matches "${q}". Use the project slug.`,
    { matches: projects.slice(0, 8).map((p) => ({ slug: strOf(p, ['slug']), name: strOf(p, ['name']), symbol: strOf(p, ['symbol']) })) },
  );
}

/** The numbers AlphaGrowth reports for a project — they live under a nested `metrics` object. */
function projectMetricsView(raw: unknown): Obj {
  const o = asObj(raw);
  const m = asObj(o.metrics);
  const pick = (keys: string[]) => numOf(m, keys);
  const proj = asObj(o.project);
  return {
    asOf: strOf(o, ['as_of']),
    tvlUsd: pick(['tvl_usd']),
    tvlChange1dPct: pick(['tvl_change_1d_pct']),
    tvlChange7dPct: pick(['tvl_change_7d_pct']),
    tvlChange30dPct: pick(['tvl_change_30d_pct']),
    priceUsd: pick(['price_usd']),
    priceChange1dPct: pick(['price_change_1d_pct']),
    priceChange7dPct: pick(['price_change_7d_pct']),
    priceChange30dPct: pick(['price_change_30d_pct']),
    marketCapUsd: pick(['market_cap_usd']),
    marketCapChange1dPct: pick(['market_cap_change_1d_pct']),
    volume24hUsd: pick(['volume_24h_usd']),
    volumeChange1dPct: pick(['volume_change_1d_pct']),
    revenue24hUsd: pick(['revenue_24h_usd']),
    revenue7dUsd: pick(['revenue_7d_usd']),
    revenue30dUsd: pick(['revenue_30d_usd']),
    users: pick(['users']),
    usersChange1dPct: pick(['users_change_1d_pct']),
    twitterFollowers: pick(['twitter_followers']),
    discordMembers: pick(['discord_members']),
    redditSubscribers: pick(['reddit_subscribers']),
    telegramMembers: pick(['telegram_members']),
    categories: Array.isArray(o.categories) ? (o.categories as unknown[]).filter((c) => typeof c === 'string') : [],
    chains: Array.isArray(o.chains) ? (o.chains as unknown[]).filter((c) => typeof c === 'string').slice(0, 20) : [],
    description: strOf(proj, ['description']) || strOf(o, ['description']),
    links: asObj(o.links),
  };
}

export async function researchToken(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const chain = optChainParam(input);
  const project = await agProject(ctx, input);
  const slug = strOf(project, ['slug']);
  const days = optUint(input.days, 'days', 30, 7, 365);
  // The treasuries endpoint 404s when a project has no DAO treasury
  // (verified live for celestia-gih) — that is a null treasury, not a
  // failure of the whole research call.
  const treasuryRaw = await agGet(ctx, '/dao-treasuries', { project: slug, limit: 1 }).catch(() => null);
  const [metrics, tvl, funding, unlocks] = await Promise.all([
    agGet(ctx, '/projects/metrics', { slug }),
    agGet(ctx, '/projects/tvl-history', { slug, days }),
    agGet(ctx, '/projects/funding', { slug }),
    agGet(ctx, '/token-unlocks', { days: 90, limit: 50 }),
  ]);
  const tvlObj = asObj(tvl);
  const fundingObj = asObj(funding);
  const treasuryList = arrOf(treasuryRaw, ['daos']).map(asObj);
  const treasury = treasuryList[0];
  const unlockList = arrOf(unlocks, ['unlocks'])
    .map(asObj)
    .filter((u) => {
      const p = asObj(u.project);
      return strOf(p, ['slug']).toLowerCase() === slug.toLowerCase();
    })
    .slice(0, 5)
    .map((u) => ({
      token: strOf(u, ['token']),
      unlockAt: strOf(u, ['unlock_at']),
      tokens: numOf(u, ['tokens']),
      valueUsd: numOf(u, ['value_usd']),
      pctOfCirculating: numOf(u, ['pct_of_circulating']),
      allocations: Array.isArray(u.allocations)
        ? (u.allocations as unknown[]).map(asObj).map((a) => ({ category: strOf(a, ['category']), recipient: strOf(a, ['recipient']), tokens: numOf(a, ['tokens']), unlockType: strOf(a, ['unlock_type']) }))
        : [],
    }));
  return {
    ok: true,
    source: 'AlphaGrowth (alphagrowth.io), free keyless REST, cached 60s',
    chain: chain ?? null,
    project: {
      slug,
      name: strOf(project, ['name']),
      symbol: strOf(project, ['symbol']),
      category: strOf(project, ['category']),
      page: strOf(project, ['page']),
      ...projectMetricsView(metrics),
    },
    tvlHistory: {
      days,
      asOf: strOf(tvlObj, ['as_of']),
      points: arrOf(tvlObj, ['history']).slice(-days).map(asObj),
      byChain: arrOf(tvlObj, ['chains']).map(asObj).slice(0, 8).map((c) => ({ chain: strOf(c, ['name']), slug: strOf(c, ['slug']), tvlUsd: numOf(c, ['tvl_usd']), sharePct: numOf(c, ['share_pct']) })),
    },
    funding: {
      investors: arrOf(fundingObj, ['investors']).map(asObj).slice(0, 10).map((i) => ({ name: strOf(i, ['name']), slug: strOf(i, ['slug']) })),
      rounds: arrOf(fundingObj, ['rounds']).map(asObj).slice(0, 5),
    },
    treasury: treasury
      ? {
          title: strOf(treasury, ['title']),
          treasuryUsd: numOf(treasury, ['treasury_usd']),
          mainChain: strOf(treasury, ['main_chain']),
          change24hPct: numOf(treasury, ['change_24h_pct']),
          topTokens: Array.isArray(treasury.top_tokens) ? (treasury.top_tokens as unknown[]).map(asObj).map((t) => ({ symbol: strOf(t, ['symbol']), projectSlug: strOf(t, ['project_slug']) })) : [],
        }
      : null,
    upcomingUnlocks: unlockList,
    reading: 'A research reading from public data — TVL, funding and unlocks are facts, not a recommendation. Nothing here is a price prediction.',
  };
}

export async function researchYields(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  // 'arbitrum' is the chain value the tool accepts; AlphaGrowth calls it
  // 'arbitrum-one' (and Hood 'robinhood-chain'). The echoed chain is the
  // AlphaGrowth slug the pools were actually filtered by.
  const chain = optChainParam(input);
  const agChain = chain ? agChainSlug(chain) : undefined;
  const minTvl = typeof input.minTvlUsd === 'number' ? input.minTvlUsd : typeof input.minTvlUsd === 'string' && input.minTvlUsd !== '' ? Number(input.minTvlUsd) : undefined;
  const limit = optUint(input.limit, 'limit', 20, 1, 50);
  const [poolsRaw, stablesRaw, feesRaw] = await Promise.all([
    agGet(ctx, '/yields/pools', { limit: 50 }),
    agGet(ctx, '/stablecoins', { limit: 5 }),
    // A chain AlphaGrowth has no fee data for 404s — that is an empty fee
    // list, not a failure of the whole yields read (same pattern as the
    // treasury 404 in researchToken).
    agChain ? agGet(ctx, '/fees/chain', { chain: agChain, limit: 5 }).catch(() => null) : Promise.resolve(null),
  ]);
  let pools = arrOf(poolsRaw, ['pools']).map(asObj);
  if (agChain) pools = pools.filter((p) => strOf(p, ['chain_slug']).toLowerCase() === agChain);
  if (minTvl !== undefined && Number.isFinite(minTvl)) {
    pools = pools.filter((p) => {
      const tvl = numOf(p, ['tvl_usd']);
      return tvl !== null && tvl >= minTvl;
    });
  }
  const feesObj = asObj(feesRaw);
  return {
    ok: true,
    source: 'AlphaGrowth (alphagrowth.io), free keyless REST, cached 60s',
    chain: agChain ?? null,
    showing: Math.min(pools.length, limit),
    pools: pools.slice(0, limit).map((p) => {
      const proj = asObj(p.project);
      return {
        id: strOf(p, ['id']),
        name: strOf(p, ['name']),
        project: strOf(proj, ['name']),
        chain: strOf(p, ['chain']),
        apyMean30dPct: numOf(p, ['apy_mean_30d_pct']),
        baseApyPct: numOf(p, ['base_apy_pct']),
        borrowApyPct: numOf(p, ['borrow_apy_pct']),
        tvlUsd: numOf(p, ['tvl_usd']),
        apySpike: p.apy_spike === true,
        page: strOf(p, ['page']),
      };
    }),
    stablecoins: arrOf(stablesRaw, ['stablecoins']).map(asObj).slice(0, 5).map((s) => ({
      symbol: strOf(s, ['symbol']),
      name: strOf(s, ['name']),
      pegType: strOf(s, ['peg_type']),
      priceUsd: numOf(s, ['price_usd']),
      supplyUsd: numOf(s, ['supply_usd', 'circulating_usd']),
    })),
    topFeeEarnersOnChain: chain
      ? arrOf(feesObj, ['protocols']).map(asObj).slice(0, 5).map((p) => ({ name: strOf(p, ['name']), slug: strOf(p, ['slug']), feesUsd: numOf(p, ['fees_usd']), revenueUsd: numOf(p, ['revenue_usd']) }))
      : null,
    reading: 'APYs are a 30-day mean reading from public data — they move daily and are not a promise of future yield.',
  };
}

// ---------------------------------------------------------------- CoinMarketCap (keyless web API)

// CMC's keyless web API (api.coinmarketcap.com/data-api/v3) — the same
// endpoints the CoinMarketCap website calls. Listing + global metrics serve
// keyless (verified live Nov 29); price history, news and trending are
// bot-blocked from our servers, so signals attempts them and fails clearly.
const CMC_BASE = 'https://api.coinmarketcap.com/data-api/v3';

async function cmcGet(ctx: Ctx, path: string, params: Record<string, string | number>): Promise<unknown> {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
  const url = `${CMC_BASE}${path}?${qs}`;
  return cached(ctx, `research-cmc:${url}`, 60_000, () => fetchJson(url, 'CoinMarketCap'));
}

function cmcQuoteView(item: unknown): Obj | null {
  const o = asObj(item);
  const quotes = Array.isArray(o.quotes) ? (o.quotes as unknown[]).map(asObj) : [];
  const q = quotes[0] ?? asObj(o.quote);
  const price = numOf(q, ['price']);
  if (price === null) return null;
  return {
    id: typeof o.id === 'number' ? o.id : null,
    name: strOf(o, ['name']),
    symbol: strOf(o, ['symbol']),
    slug: strOf(o, ['slug']),
    priceUsd: price,
    marketCapUsd: numOf(q, ['marketCap', 'market_cap']),
    volume24hUsd: numOf(q, ['volume24h', 'volume_24h']),
    percentChange24h: numOf(q, ['percentChange24h', 'percent_change_24h']),
    percentChange7d: numOf(q, ['percentChange7d', 'percent_change_7d']),
  };
}

export async function marketPrices(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const chain = optChainParam(input);
  const symbols = optStr(input, 'symbols')
    ?.split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const top = optUint(input.top, 'top', 20, 1, 100);
  const sort = optStr(input, 'sort')?.toLowerCase();
  const sortBy =
    sort === 'volume' ? 'volume_24h' : sort === 'gainers' || sort === 'losers' ? 'percent_change_24h' : 'market_cap';
  const [listing, global] = await Promise.all([
    cmcGet(ctx, '/cryptocurrency/listing', { start: 1, limit: symbols ? 200 : Math.max(top, sort === 'gainers' || sort === 'losers' ? 100 : top), sortBy, sortType: 'desc' }),
    cmcGet(ctx, '/global-metrics/quotes/latest', {}),
  ]);
  const list = arrOf(asObj(listing).data, ['cryptoCurrencyList']).map(cmcQuoteView).filter((q): q is Obj => q !== null);
  let quotes = list;
  let unresolved: string[] = [];
  if (symbols) {
    quotes = [];
    for (const s of symbols) {
      const hit = list.find((q) => (q.symbol as string) === s);
      if (hit) quotes.push(hit);
      else unresolved.push(s);
    }
  } else if (sort === 'gainers') {
    quotes = [...list].sort((a, b) => (b.percentChange24h as number) - (a.percentChange24h as number)).slice(0, top);
  } else if (sort === 'losers') {
    quotes = [...list].sort((a, b) => (a.percentChange24h as number) - (b.percentChange24h as number)).slice(0, top);
  } else {
    quotes = list.slice(0, top);
  }
  const g = asObj(asObj(global).data);
  const gq = asObj(g.quote);
  const usd = asObj(gq.USD);
  return {
    ok: true,
    source: 'CoinMarketCap keyless web API (api.coinmarketcap.com/data-api/v3), cached 60s. The pro-api keyless path does not serve without a key — a free CMC API key would unlock it.',
    chain: chain ?? null,
    sort: sort ?? 'market_cap',
    showing: quotes.length,
    quotes,
    ...(unresolved.length ? { unresolvedSymbols: unresolved, unresolvedNote: 'These symbols are outside the top 200 by market cap, so the keyless listing does not carry them. A free CMC API key would resolve any symbol.' } : {}),
    global: {
      btcDominancePct: numOf(g, ['btcDominance']),
      ethDominancePct: numOf(g, ['ethDominance']),
      activeCryptocurrencies: numOf(g, ['activeCryptoCurrencies']),
      totalMarketCapUsd: numOf(usd, ['totalMarketCap', 'total_market_cap']),
      totalVolume24hUsd: numOf(usd, ['totalVolume24h', 'total_volume_24h']),
    },
    reading: 'Prices are one reading at one moment — they move constantly. Nothing here is a recommendation.',
  };
}

/** Wilder RSI-14 over daily closes. Null when fewer than 15 closes. */
function rsi14(closes: number[]): number | null {
  if (closes.length < 15) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= 14; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / 14;
  let avgLoss = loss / 14;
  for (let i = 15; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * 13 + Math.max(d, 0)) / 14;
    avgLoss = (avgLoss * 13 + Math.max(-d, 0)) / 14;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out.push(prev);
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

function macd(closes: number[]): { macd: number; signal: number; histogram: number } | null {
  if (closes.length < 35) return null;
  const e12 = ema(closes, 12);
  const e26 = ema(closes, 26);
  const offset = e12.length - e26.length;
  const line = e26.map((v26, i) => e12[i + offset] - v26);
  const sig = ema(line, 9);
  const m = line[line.length - 1];
  const s = sig[sig.length - 1];
  return { macd: m, signal: s, histogram: m - s };
}

export async function marketSignals(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const chain = optChainParam(input);
  const symbol = optStr(input, 'symbol')?.toUpperCase();
  const idInput = input.id === undefined || input.id === '' ? undefined : optUint(input.id, 'id', 1, 1, 1_000_000);
  let id = idInput;
  let name = '';
  if (id === undefined) {
    if (!symbol) throw new ApiError(400, 'invalid_params', 'Pass symbol (e.g. BTC) or id (the CoinMarketCap id, 1 for Bitcoin).', { field: 'symbol' });
    const listing = await cmcGet(ctx, '/cryptocurrency/listing', { start: 1, limit: 200, sortBy: 'market_cap', sortType: 'desc' });
    const list = arrOf(asObj(listing).data, ['cryptoCurrencyList']).map(asObj);
    const hit = list.find((c) => strOf(c, ['symbol']).toUpperCase() === symbol);
    if (!hit) {
      throw new ApiError(404, 'not_found', `"${symbol}" is outside the top 200 by market cap, so the keyless listing cannot resolve it. Pass the CoinMarketCap id instead — a free CMC API key would resolve any symbol.`, { symbol });
    }
    id = typeof hit.id === 'number' ? hit.id : 1;
    name = strOf(hit, ['name']);
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const startSec = nowSec - 100 * 86400;
  // Keyless price history lives at the chart endpoint (verified live Nov 29):
  // GET /cryptocurrency/detail/chart?id=1&range=3M returns daily points
  // keyed by epoch, each {v: [price, volume24h, marketCap, ...]}.
  // The ohlcv/historical path 404s on the keyless API, and news/list 404s
  // too, so news is attempted and reported as unavailable when it is.
  const chart = await cmcGet(ctx, '/cryptocurrency/detail/chart', { id, range: '3M' });
  const pointsObj = asObj(asObj(asObj(chart).data).points);
  const sorted = Object.entries(pointsObj)
    .map(([t, pv]) => {
      const v = asObj(pv).v;
      const price = Array.isArray(v) && typeof v[0] === 'number' ? (v[0] as number) : null;
      return { t: Number(t), price };
    })
    .filter((p) => p.price !== null && Number.isFinite(p.t) && p.t >= startSec)
    .sort((a, b) => a.t - b.t);
  // The chart serves ~4-hourly points for range=3M — downsample to one
  // close per UTC day (the last point of the day), then keep the last 100
  // daily closes, so RSI-14, MACD, the 30-day change and the 100-day
  // high/low are all truly daily.
  const byDay = new Map<string, number>();
  for (const p of sorted) byDay.set(new Date(p.t * 1000).toISOString().slice(0, 10), p.price as number);
  const closes = [...byDay.values()].slice(-100);
  if (closes.length < 35) {
    throw unavailable(
      'CoinMarketCap',
      'CoinMarketCap returned too little price history to compute signals. Its keyless chart endpoint served fewer than 35 daily closes — try again shortly.',
    );
  }
  const rsi = rsi14(closes);
  const m = macd(closes);
  const last = closes[closes.length - 1];
  const prev30 = closes[Math.max(0, closes.length - 31)];
  const change30dPct = ((last - prev30) / prev30) * 100;
  const high = Math.max(...closes);
  const low = Math.min(...closes);
  let news: unknown[] | null = null;
  let newsNote: string | null = null;
  try {
    const n = await cmcGet(ctx, '/news/list', { start: 0, limit: 5 });
    news = arrOf(asObj(n).data, ['news', 'items']).map(asObj).slice(0, 5).map((a) => ({
      title: strOf(a, ['title']),
      url: strOf(a, ['url', 'link']),
      source: strOf(asObj(a.source), ['name']),
      publishedAt: strOf(a, ['publishedAt', 'createdAt', 'date']),
    }));
  } catch {
    news = null;
    newsNote = 'News is not served from CoinMarketCap\u2019s keyless endpoint (its news path 404s) — a free CMC API key would unlock it.';
  }
  const read =
    rsi === null
      ? 'Not enough history to read momentum.'
      : rsi >= 70
        ? `RSI ${rsi.toFixed(0)} — hot: the price has risen fast over the last 2 weeks. Hot can stay hot, and it can also cool off.`
        : rsi <= 30
          ? `RSI ${rsi.toFixed(0)} — cold: the price has fallen fast over the last 2 weeks. Cold can stay cold, and it can also bounce.`
          : `RSI ${rsi.toFixed(0)} — in the middle: no strong overbought or oversold read.`;
  return {
    ok: true,
    source: 'CoinMarketCap keyless web API (api.coinmarketcap.com/data-api/v3). Indicators are computed here from daily closes — they are not CoinMarketCap precomputed values.',
    chain: chain ?? null,
    symbol: symbol ?? null,
    id,
    name: name || undefined,
    closes: closes.length,
    priceUsd: last,
    change30dPct: Number(change30dPct.toFixed(2)),
    high100dUsd: high,
    low100dUsd: low,
    rsi14: rsi === null ? null : Number(rsi.toFixed(1)),
    ema12: Number(ema(closes, 12).at(-1)?.toFixed(2) ?? 0),
    ema26: Number(ema(closes, 26).at(-1)?.toFixed(2) ?? 0),
    macd: m === null ? null : { line: Number(m.macd.toFixed(4)), signal: Number(m.signal.toFixed(4)), histogram: Number(m.histogram.toFixed(4)) },
    read,
    news,
    ...(newsNote ? { newsNote } : {}),
    reading: 'Indicators describe the past 100 days of closes. They are a reading, not a recommendation — momentum can reverse without warning.',
  };
}

// ---------------------------------------------------------------- Polymarket (reads only)

const GAMMA_BASE = 'https://gamma-api.polymarket.com';
const CLOB_BASE = 'https://clob.polymarket.com';

function gammaMarketView(m: unknown): Obj {
  const o = asObj(m);
  const parseList = (v: unknown): string[] => {
    if (Array.isArray(v)) return v.map(String);
    if (typeof v === 'string') {
      try {
        const p: unknown = JSON.parse(v);
        return Array.isArray(p) ? p.map(String) : [];
      } catch {
        return [];
      }
    }
    return [];
  };
  const outcomes = parseList(o.outcomes);
  const prices = parseList(o.outcomePrices).map((p) => {
    const n = Number(p);
    return Number.isFinite(n) ? n : null;
  });
  const tokenIds = parseList(o.clobTokenIds);
  return {
    question: strOf(o, ['question']),
    outcomes,
    outcomePrices: prices,
    clobTokenIds: tokenIds,
    volumeUsd: numOf(o, ['volume']),
    liquidityUsd: numOf(o, ['liquidity']),
    endDate: strOf(o, ['endDate']),
    active: o.active === true,
    slug: strOf(o, ['slug']),
  };
}

export async function predictionMarkets(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const chain = optChainParam(input);
  const marketRef = optStr(input, 'market');
  const q = optStr(input, 'q')?.toLowerCase();
  const tag = optStr(input, 'tag');
  const limit = optUint(input.limit, 'limit', 10, 1, 50);
  if (marketRef) {
    const events = await fetchJson(
      `${GAMMA_BASE}/events?slug=${encodeURIComponent(marketRef)}&limit=1`,
      'Polymarket',
    );
    const ev = arrOf(events, ['events'])[0] ?? (Array.isArray(events) ? (events as unknown[])[0] : undefined);
    if (!ev) throw new ApiError(404, 'not_found', `No prediction market matches "${marketRef}".`, { market: marketRef });
    const e = asObj(ev);
    const markets = arrOf(e, ['markets']).map(gammaMarketView);
    let book: Record<string, unknown> | null = null;
    let bookNote: string | null = null;
    const first = markets[0];
    const yesToken = first && Array.isArray(first.clobTokenIds) ? (first.clobTokenIds as string[])[0] : undefined;
    if (yesToken) {
      try {
        const [b, mid] = await Promise.all([
          fetchJson(`${CLOB_BASE}/book?tokenID=${encodeURIComponent(yesToken)}`, 'Polymarket'),
          fetchJson(`${CLOB_BASE}/midpoint?tokenID=${encodeURIComponent(yesToken)}`, 'Polymarket'),
        ]);
        const bObj = asObj(b);
        const bids = arrOf(bObj, ['bids']).map(asObj).slice(0, 5).map((x) => ({ price: strOf(x, ['price']), size: strOf(x, ['size']) }));
        const asks = arrOf(bObj, ['asks']).map(asObj).slice(0, 5).map((x) => ({ price: strOf(x, ['price']), size: strOf(x, ['size']) }));
        const midObj = asObj(mid);
        const midStr = typeof midObj.mid === 'string' ? Number(midObj.mid) : numOf(midObj, ['mid']);
        book = { tokenId: yesToken, midpoint: Number.isFinite(midStr as number) ? midStr : null, bids, asks };
      } catch {
        book = null;
        bookNote = 'The order book is not available for this market (closed or resolved markets have no live book).';
      }
    }
    return {
      ok: true,
      source: 'Polymarket Gamma + CLOB, free keyless reads. No trading — Polymarket does not serve US persons.',
      chain: chain ?? null,
      event: {
        id: typeof e.id === 'number' || typeof e.id === 'string' ? e.id : null,
        slug: strOf(e, ['slug']),
        title: strOf(e, ['title']),
        description: strOf(e, ['description']).slice(0, 500),
        startDate: strOf(e, ['startDate']),
        endDate: strOf(e, ['endDate']),
        volumeUsd: numOf(e, ['volume']),
        markets,
      },
      book,
      ...(bookNote ? { bookNote } : {}),
      reading: 'Prediction-market prices are what traders are willing to pay for an outcome — a crowd read, not a fact about the future.',
    };
  }
  const params = new URLSearchParams({ limit: String(limit), offset: '0' });
  if (q) {
    // Gamma's /events ignores search and tag params — the real search is
    // /public-search (verified live Nov 29).
    const found = await fetchJson(`${GAMMA_BASE}/public-search?q=${encodeURIComponent(q)}`, 'Polymarket');
    const list = arrOf(found, ['events']).map(asObj);
    return {
      ok: true,
      source: 'Polymarket Gamma public search, free keyless reads. No trading — Polymarket does not serve US persons.',
      chain: chain ?? null,
      q,
      showing: Math.min(list.length, limit),
      events: list.slice(0, limit).map((e) => ({
        id: typeof e.id === 'number' || typeof e.id === 'string' ? e.id : null,
        slug: strOf(e, ['slug']),
        title: strOf(e, ['title']),
        startDate: strOf(e, ['startDate']),
        endDate: strOf(e, ['endDate']),
        volumeUsd: numOf(e, ['volume']),
        markets: arrOf(e, ['markets']).map(gammaMarketView).slice(0, 3),
      })),
      reading: 'Prediction-market prices are what traders will pay for an outcome — a crowd read, not a fact about the future.',
    };
  }
  const events = await fetchJson(`${GAMMA_BASE}/events?${params.toString()}`, 'Polymarket');
  let list = arrOf(events, ['events']).map(asObj);
  if (tag) {
    // Tag is filtered here, not upstream: /events ignores the tag param.
    const lower = tag.toLowerCase();
    list = list.filter((e) => {
      const tags = arrOf(e, ['tags']).map(asObj);
      return tags.some((t) => strOf(t, ['slug']).toLowerCase() === lower || strOf(t, ['label']).toLowerCase() === lower);
    });
  }
  return {
    ok: true,
    source: 'Polymarket Gamma, free keyless reads. No trading — Polymarket does not serve US persons.',
    chain: chain ?? null,
    tag: tag ?? null,
    showing: Math.min(list.length, limit),
    events: list.slice(0, limit).map((e) => ({
      id: typeof e.id === 'number' || typeof e.id === 'string' ? e.id : null,
      slug: strOf(e, ['slug']),
      title: strOf(e, ['title']),
      startDate: strOf(e, ['startDate']),
      endDate: strOf(e, ['endDate']),
      volumeUsd: numOf(e, ['volume']),
      markets: arrOf(e, ['markets']).map(gammaMarketView).slice(0, 3),
    })),
    reading: 'Prediction-market prices are what traders are willing to pay for an outcome — a crowd read, not a fact about the future.',
  };
}

// ---------------------------------------------------------------- Exa (env-gated)

export function exaConfigured(): boolean {
  return typeof process.env.EXA_API_KEY === 'string' && process.env.EXA_API_KEY !== '';
}

export async function webResearch(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const chain = optChainParam(input);
  const query = reqStr(input, 'query', 'what to search for, in plain words');
  const numResults = optUint(input.numResults, 'numResults', 5, 1, 10);
  const withContents = input.contents === true || input.contents === 'true';
  if (!exaConfigured()) {
    throw new ApiError(
      503,
      'exa_not_configured',
      'Web research is not configured yet — Polypad needs an Exa API key (free Starter tier, $10 of credits a month). Until Jon adds EXA_API_KEY, this tool cannot search.',
    );
  }
  const key = process.env.EXA_API_KEY as string;
  const body: Record<string, unknown> = { query, numResults, type: 'auto' };
  if (withContents) body.contents = { text: true };
  const out = await cached(ctx, `research-exa:${query}:${numResults}:${withContents}`, 60_000, () =>
    postJson('https://api.exa.ai/search', 'Exa', body, key),
  );
  const results = arrOf(out, ['results']).map(asObj).slice(0, numResults);
  return {
    ok: true,
    source: 'Exa (exa.ai) — cited web search. Costs pennies per search on the Starter plan.',
    chain: chain ?? null,
    query,
    showing: results.length,
    results: results.map((r) => ({
      title: strOf(r, ['title']),
      url: strOf(r, ['url']),
      publishedDate: strOf(r, ['publishedDate']),
      text: strOf(r, ['text']).slice(0, 2000),
      highlights: Array.isArray(r.highlights) ? (r.highlights as unknown[]).filter((h) => typeof h === 'string').slice(0, 3) : [],
      summary: strOf(r, ['summary']).slice(0, 500),
    })),
    reading: 'Search results are third-party pages — cite the URL, and treat every claim as that source\'s, not Polypad\'s.',
  };
}
