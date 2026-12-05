/**
 * Markets read tools (v2.6.0) — exchange data, on-chain prices, Hood analytics.
 * All read-only. No live trading, no order placement, no money movement.
 *
 * Sources:
 *   - Gemini exchange public REST https://api.gemini.com — pubticker,
 *     order book, trades, v2 candles. No key. Verified live Nov 29
 *     (BTC $60,281.00, bid $60,313.41, ask $60,320.41 at probe time;
 *     349 symbols on /v1/symbols). Gemini has no paper-trade simulation
 *     endpoint and no hosted trading API without an account key, so this
 *     tool is reads only. Pair names are canonical uppercase (BTCUSD);
 *     the API accepts either case. An unknown pair 404s with a plain-text
 *     message, so pairs are validated against the live /v1/symbols list
 *     (cached 5 minutes) and reported as invalid_params, not an outage.
 *   - Kraken public REST https://api.kraken.com/0/public — ticker, order
 *     book, OHLC, trades. No key. Verified live Nov 29 (BTC $60,362.50,
 *     ETH $1,667.63 at probe time). The official Kraken MCP is a LOCAL stdio
 *     process (kraken-mcp) — it cannot run on a hosted server, so these tools
 *     wrap the REST API server-side instead.
 *   - Kraken futures (perps) https://futures.kraken.com/derivatives/api/v3
 *     — tickers. No key. Verified live Nov 29.
 *   - Kraken paper trading: Kraken's paper engine lives INSIDE their local
 *     CLI (kraken paper buy/status) — there is no hosted paper-trading API
 *     to call. polypad_kraken_paper_trade therefore simulates the fill
 *     HERE, at the live public Kraken price, with the paper engine's 0.26%
 *     taker fee. It is a stateless simulation: no Kraken account, no key,
 *     no live order, no position is stored — the caller keeps the paper
 *     position and re-calls to value it. The description says this plainly.
 *   - Chainlink Data Feeds on Robinhood Chain, read ON-CHAIN via
 *     latestRoundData() on the EACAggregatorProxy contracts. No key, free.
 *     Feed addresses from Chainlink's reference-data directory
 *     (https://reference-data-directory.vercel.app/feeds-robinhood-mainnet.json,
 *     62 feeds). ETH/USD + AAPL/USD verified live via cast Nov 29
 *     (ETH $1,665.99, AAPL $358.39 as a total-return token price; the AAPL
 *     reading was ~2 days old — stock feeds update 24/5, so a weekend
 *     reading hours old is expected, not stale; the tool reports the age).
 *     There is no official Chainlink MCP — the third-party community MCP
 *     is not used. Only ~35 of ~194 stock tokens have Chainlink feeds.
 *   - Dune https://api.dune.com/api/v1 — SQL over decoded Hood data.
 *     ENV-GATED on DUNE_API_KEY (free tier, not set yet): the tool returns
 *     dune_not_configured until Jon creates a key at dune.com. Canned
 *     questions run against dex.trades with blockchain='robinhood'
 *     (verified against a real Dune query, dune.com/queries/8551128).
 *     Dune queries take 15-60s; the tool polls up to ~20s and, if the
 *     query is still running, returns the execution id so the caller can
 *     re-call to fetch the results.
 */
import { parseAbi } from 'viem';
import { ApiError, cached, optUint, type Ctx } from './core';
import { ARBITRUM, HOOD, ctxForChain, resolveChain, type ChainRecord } from './chains';

const UA = 'Polypad/2.5 (+https://polypad.family)';
const FETCH_TIMEOUT_MS = 8_000;

/** One error code for every upstream failure, naming the source. */
function unavailable(source: string, detail?: string): ApiError {
  return new ApiError(
    503,
    'markets_unavailable',
    detail ?? `${source} did not answer, or answered in a format this server could not read. Try again shortly.`,
  );
}

async function fetchJson(url: string, source: string, headers: Record<string, string> = {}): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: 'application/json', 'user-agent': UA, ...headers },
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
      `${source} answered with a web page instead of data — its bot check is blocking automated reads from this server. Try again shortly.`,
    );
  }
}

async function postJson(url: string, source: string, body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'user-agent': UA,
        ...headers,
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
  for (const k of keys) {
    if (typeof o[k] === 'number' && Number.isFinite(o[k] as number)) return o[k] as number;
    if (typeof o[k] === 'string' && (o[k] as string) !== '' && Number.isFinite(Number(o[k]))) return Number(o[k]);
  }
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

function reqNum(input: Record<string, unknown>, field: string, what: string, min: number, max: number): number {
  const raw = input[field];
  const n = typeof raw === 'string' ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) {
    throw new ApiError(400, 'invalid_params', `${field} must be a number from ${min} to ${max}: ${what}.`, { field });
  }
  return n;
}

function optNum(input: Record<string, unknown>, field: string, min: number, max: number): number | undefined {
  const raw = input[field];
  if (raw === undefined || raw === null || raw === '') return undefined;
  return reqNum(input, field, '', min, max);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ---------------------------------------------------------------- Kraken

const KRAKEN_BASE = 'https://api.kraken.com/0/public';
const KRAKEN_FUTURES = 'https://futures.kraken.com/derivatives/api/v3';

/** Base symbol -> Kraken pair (USD quote). BTC is XBT on Kraken. */
const KRAKEN_PAIRS: Record<string, string> = {
  BTC: 'XBTUSD', XBT: 'XBTUSD', ETH: 'ETHUSD', SOL: 'SOLUSD', XRP: 'XRPUSD',
  DOGE: 'DOGEUSD', ADA: 'ADAUSD', LINK: 'LINKUSD', AVAX: 'AVAXUSD',
  DOT: 'DOTUSD', LTC: 'LTCUSD', UNI: 'UNIUSD', AAVE: 'AAVEUSD',
};

function krakenPair(input: Record<string, unknown>): string {
  const raw = reqStr(input, 'pair', 'a trading pair such as BTC, ETH, or XBTUSD.').toUpperCase().replace(/[/_-]/g, '');
  if (KRAKEN_PAIRS[raw]) return KRAKEN_PAIRS[raw];
  if (/^[A-Z0-9]{3,10}(USD|EUR|USDT|USDC)$/.test(raw)) return raw;
  throw new ApiError(400, 'invalid_params', `pair "${raw}" is not a Kraken pair this tool knows (try BTC, ETH, SOL, or a full pair like XBTUSD).`, { field: 'pair' });
}

function krakenError(out: Obj): string | null {
  const errs = arrOf(out, ['error']).filter((e) => typeof e === 'string' && e !== '') as string[];
  return errs.length > 0 ? errs.join('; ') : null;
}

/**
 * Kraken keys its results by its own canonical pair name, not the pair you
 * asked for: XBTUSD comes back as XXBTZUSD, ETHUSD as XETHZUSD, while newer
 * pairs (SOLUSD, LINKUSD) come back under the plain name. A single-pair
 * request returns exactly one entry, so: prefer the requested name, else
 * take the sole entry.
 */
function krakenPairEntry(result: Obj, pair: string): { key: string; value: unknown } | null {
  if (pair in result) return { key: pair, value: result[pair] };
  const keys = Object.keys(result).filter((k) => k !== 'last');
  if (keys.length === 1) return { key: keys[0] as string, value: result[keys[0] as string] };
  return null;
}

export async function krakenMarkets(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const pair = krakenPair(input);
  const what = (optStr(input, 'what') ?? 'ticker').toLowerCase();
  if (!['ticker', 'book', 'ohlc', 'trades', 'futures'].includes(what)) {
    throw new ApiError(400, 'invalid_params', 'what must be ticker, book, ohlc, trades, or futures.', { field: 'what' });
  }
  const limit = optUint(input.limit, 'limit', 20, 1, 100);

  if (what === 'futures') {
    // Perps + futures tickers, keyless. No pair filter on the endpoint — filter here.
    const out = asObj(await cached(ctx, 'markets-kraken-futures', 30_000, () => fetchJson(`${KRAKEN_FUTURES}/tickers`, 'Kraken futures')));
    if (strOf(out, ['result']) !== 'success') throw unavailable('Kraken futures', 'Kraken futures answered without a success result.');
    const base = pair.replace(/(USD|EUR|USDT|USDC)$/, '');
    const rows = arrOf(out, ['tickers'])
      .map((t) => asObj(t))
      .filter((t) => strOf(t, ['symbol']).includes(base))
      // Perpetuals (PF_) first, then dated futures (FF_) — a perps read
      // should not lead with a March 2027 future.
      .sort((a, b) => Number(strOf(b, ['symbol']).startsWith('PF_')) - Number(strOf(a, ['symbol']).startsWith('PF_')))
      .slice(0, limit)
      .map((t) => ({
        symbol: strOf(t, ['symbol']),
        last: numOf(t, ['last']),
        bid: numOf(t, ['bid']),
        ask: numOf(t, ['ask']),
        markPrice: numOf(t, ['markPrice']),
        indexPrice: numOf(t, ['indexPrice']),
        openInterest: numOf(t, ['openInterest']),
        volume24h: numOf(t, ['volume24h']),
        fundingRate: numOf(t, ['fundingRate']),
      }));
    return { ok: true, source: 'Kraken futures (keyless REST)', pair, what, perps: rows, count: rows.length };
  }

  const url =
    what === 'ticker' ? `${KRAKEN_BASE}/Ticker?pair=${pair}`
    : what === 'book' ? `${KRAKEN_BASE}/Depth?pair=${pair}&count=${Math.min(limit, 100)}`
    : what === 'ohlc' ? `${KRAKEN_BASE}/OHLC?pair=${pair}&interval=${optUint(input.interval, 'interval', 60, 1, 1440)}`
    : `${KRAKEN_BASE}/Trades?pair=${pair}&count=${Math.min(limit, 1000)}`;
  const out = asObj(await cached(ctx, `markets-kraken:${what}:${pair}:${limit}`, 15_000, () => fetchJson(url, 'Kraken')));
  const err = krakenError(out);
  if (err) {
    if (/unknown asset pair/i.test(err)) {
      throw new ApiError(400, 'invalid_params', `Kraken does not list pair ${pair}.`, { field: 'pair' });
    }
    throw unavailable('Kraken', `Kraken answered with an error: ${err}.`);
  }
  const result = asObj(out.result);

  if (what === 'ticker') {
    const entry = krakenPairEntry(result, pair);
    if (!entry) throw unavailable('Kraken', `Kraken returned no data for ${pair}.`);
    const data = asObj(entry.value);
    if (Object.keys(data).length === 0) throw unavailable('Kraken', `Kraken returned no data for ${pair}.`);
    const last = arrOf(data, ['c']);
    const ask = arrOf(data, ['a']);
    const bid = arrOf(data, ['b']);
    const vol = arrOf(data, ['v']);
    const high = arrOf(data, ['h']);
    const low = arrOf(data, ['l']);
    const open = numOf(data, ['o']);
    return {
      ok: true, source: 'Kraken public REST (keyless)', pair, what,
      price: last[0] !== undefined ? Number(last[0]) : null,
      ask: ask[0] !== undefined ? Number(ask[0]) : null,
      bid: bid[0] !== undefined ? Number(bid[0]) : null,
      open, high24h: high[1] !== undefined ? Number(high[1]) : null,
      low24h: low[1] !== undefined ? Number(low[1]) : null,
      volume24h: vol[1] !== undefined ? Number(vol[1]) : null,
    };
  }
  if (what === 'book') {
    const entry = krakenPairEntry(result, pair);
    if (!entry) throw unavailable('Kraken', `Kraken returned no data for ${pair}.`);
    const data = asObj(entry.value);
    if (Object.keys(data).length === 0) throw unavailable('Kraken', `Kraken returned no data for ${pair}.`);
    const asks = arrOf(data, ['asks']).slice(0, limit).map((r) => {
      const row = Array.isArray(r) ? r : [];
      return { price: row[0] !== undefined ? Number(row[0]) : null, volume: row[1] !== undefined ? Number(row[1]) : null };
    });
    const bids = arrOf(data, ['bids']).slice(0, limit).map((r) => {
      const row = Array.isArray(r) ? r : [];
      return { price: row[0] !== undefined ? Number(row[0]) : null, volume: row[1] !== undefined ? Number(row[1]) : null };
    });
    return {
      ok: true, source: 'Kraken public REST (keyless)', pair, what, asks, bids,
      note: 'Aggregated top-of-book levels from the public REST endpoint. The full L3 book is a WebSocket channel, not a REST read.',
    };
  }
  if (what === 'ohlc') {
    const entry = krakenPairEntry(result, pair);
    if (!entry || !Array.isArray(entry.value)) throw unavailable('Kraken', `Kraken returned no data for ${pair}.`);
    const candles = entry.value as unknown[];
    if (candles.length === 0) throw unavailable('Kraken', `Kraken returned no data for ${pair}.`);
    const parsed = candles.slice(-limit).map((r) => {
      const row = Array.isArray(r) ? r : [];
      return {
        time: row[0] !== undefined ? new Date(Number(row[0]) * 1000).toISOString() : null,
        open: row[1] !== undefined ? Number(row[1]) : null,
        high: row[2] !== undefined ? Number(row[2]) : null,
        low: row[3] !== undefined ? Number(row[3]) : null,
        close: row[4] !== undefined ? Number(row[4]) : null,
        vwap: row[5] !== undefined ? Number(row[5]) : null,
        volume: row[6] !== undefined ? Number(row[6]) : null,
      };
    });
    return { ok: true, source: 'Kraken public REST (keyless)', pair, what, intervalMinutes: optUint(input.interval, 'interval', 60, 1, 1440), candles: parsed, count: parsed.length };
  }
  // trades
  const entry = krakenPairEntry(result, pair);
  if (!entry || !Array.isArray(entry.value)) throw unavailable('Kraken', `Kraken returned no data for ${pair}.`);
  const rows = entry.value as unknown[];
  if (rows.length === 0) throw unavailable('Kraken', `Kraken returned no data for ${pair}.`);
  const trades = rows.slice(-limit).map((r) => {
    const row = Array.isArray(r) ? r : [];
    return {
      price: row[0] !== undefined ? Number(row[0]) : null,
      volume: row[1] !== undefined ? Number(row[1]) : null,
      time: row[2] !== undefined ? new Date(Number(row[2]) * 1000).toISOString() : null,
      side: row[3] === 'b' ? 'buy' : row[3] === 's' ? 'sell' : null,
    };
  });
  return { ok: true, source: 'Kraken public REST (keyless)', pair, what, trades, count: trades.length };
}

/** Kraken's paper engine charges a 0.26% taker fee on simulated fills. */
const PAPER_TAKER_FEE = 0.0026;

export async function krakenPaperTrade(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const pair = krakenPair(input);
  const side = (optStr(input, 'side') ?? 'buy').toLowerCase();
  if (!['buy', 'sell'].includes(side)) {
    throw new ApiError(400, 'invalid_params', 'side must be buy or sell.', { field: 'side' });
  }
  const amountUsd = reqNum(input, 'amountUsd', 'the paper notional in USD.', 1, 1_000_000);
  const entryPriceUsd = optNum(input, 'entryPriceUsd', 0, 1_000_000_000);

  // Fill at the live public price — the same price Kraken's paper engine uses.
  const ticker = await krakenMarkets(ctx, { pair, what: 'ticker' });
  const price = ticker.price as number | null;
  if (price === null || !(price > 0)) throw unavailable('Kraken', `Kraken returned no price for ${pair}.`);

  const feeUsd = amountUsd * PAPER_TAKER_FEE;
  const quantity = side === 'buy' ? (amountUsd - feeUsd) / price : amountUsd / price;
  const out: Record<string, unknown> = {
    ok: true, mode: 'paper', source: 'Simulated fill at the live Kraken public price (keyless)',
    pair, side, fillPriceUsd: price, quantity,
    notionalUsd: amountUsd, feeUsd, feeRate: PAPER_TAKER_FEE,
    totalUsd: side === 'buy' ? amountUsd : amountUsd - feeUsd,
    note: 'SIMULATION ONLY — no Kraken account, no key, no live order was placed, and no position is stored. Kraken\'s own paper engine runs inside their local CLI, so this tool simulates the fill here at the live price with the paper engine\'s 0.26% taker fee. Keep the paper position yourself and re-call with entryPriceUsd to value it.',
  };
  if (entryPriceUsd !== undefined) {
    const pnlUsd = quantity * (price - entryPriceUsd);
    out.entryPriceUsd = entryPriceUsd;
    out.paperPnlUsd = pnlUsd;
    out.paperPnlPct = ((price - entryPriceUsd) / entryPriceUsd) * 100;
    out.paperPnlNote = 'Paper P&L of the simulated position against the entry price you gave — a practice number, not real money.';
  }
  return out;
}

// ---------------------------------------------------------------- Gemini

const GEMINI_BASE = 'https://api.gemini.com';

/** Base symbol -> Gemini pair (USD quote). Gemini pairs are uppercase (BTCUSD). */
const GEMINI_PAIRS: Record<string, string> = {
  BTC: 'BTCUSD', ETH: 'ETHUSD', SOL: 'SOLUSD', XRP: 'XRPUSD',
  DOGE: 'DOGEUSD', ADA: 'ADAUSD', LINK: 'LINKUSD', AVAX: 'AVAXUSD',
  DOT: 'DOTUSD', LTC: 'LTCUSD', UNI: 'UNIUSD', AAVE: 'AAVEUSD',
};

const GEMINI_QUOTES = ['USD', 'EUR', 'USDT', 'GUSD', 'GBP', 'SGD', 'AUD', 'CAD', 'HKD'];

function geminiPair(input: Record<string, unknown>): string {
  const raw = reqStr(input, 'pair', 'a trading pair such as BTC, ETH, or BTCUSD.').toUpperCase().replace(/[/_-]/g, '');
  if (GEMINI_PAIRS[raw]) return GEMINI_PAIRS[raw];
  if (/^[A-Z0-9]{2,12}$/.test(raw) && GEMINI_QUOTES.some((q) => raw.endsWith(q) && raw.length > q.length)) return raw;
  throw new ApiError(400, 'invalid_params', `pair "${raw}" is not a Gemini pair this tool knows (try BTC, ETH, SOL, or a full pair like BTCUSD).`, { field: 'pair' });
}

/** Quote currency of a normalized Gemini pair (BTCUSD -> USD). */
function geminiQuote(pair: string): string {
  const q = GEMINI_QUOTES.find((x) => pair.endsWith(x) && pair.length > x.length);
  return q ?? 'USD';
}

/**
 * Validate the pair against Gemini's live /v1/symbols list (cached 5 min).
 * Gemini 404s unknown symbols with a plain-text message, which would
 * otherwise surface as a 503 outage — a bad pair is the caller's error.
 */
async function geminiCheckPair(ctx: Ctx, pair: string): Promise<void> {
  const out = await cached(ctx, 'markets-gemini-symbols', 300_000, () => fetchJson(`${GEMINI_BASE}/v1/symbols`, 'Gemini'));
  const symbols = Array.isArray(out) ? (out as unknown[]) : [];
  const known = symbols.some((s) => typeof s === 'string' && s.toUpperCase() === pair);
  if (!known) throw new ApiError(400, 'invalid_params', `Gemini does not list pair ${pair}.`, { field: 'pair' });
}

const GEMINI_CANDLE_INTERVALS = ['1m', '5m', '15m', '30m', '1h', '6h', '1day'];

export async function geminiMarkets(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const pair = geminiPair(input);
  const what = (optStr(input, 'what') ?? 'ticker').toLowerCase();
  if (!['ticker', 'book', 'trades', 'candles'].includes(what)) {
    throw new ApiError(400, 'invalid_params', 'what must be ticker, book, trades, or candles.', { field: 'what' });
  }
  const limit = optUint(input.limit, 'limit', 20, 1, 100);
  await geminiCheckPair(ctx, pair);
  const quote = geminiQuote(pair);
  const base = pair.slice(0, pair.length - quote.length);

  if (what === 'ticker') {
    const out = asObj(await cached(ctx, `markets-gemini:ticker:${pair}`, 15_000, () => fetchJson(`${GEMINI_BASE}/v1/pubticker/${pair}`, 'Gemini')));
    const vol = asObj(out.volume);
    return {
      ok: true, source: 'Gemini public REST (keyless)', pair, what,
      price: numOf(out, ['last']),
      bid: numOf(out, ['bid']),
      ask: numOf(out, ['ask']),
      volume24h: numOf(vol, [quote]),
      volumeBase24h: numOf(vol, [base]),
      volumeTimestamp: numOf(vol, ['timestamp']) !== null ? new Date(Number(vol.timestamp)).toISOString() : null,
    };
  }
  if (what === 'book') {
    const out = asObj(await cached(ctx, `markets-gemini:book:${pair}:${limit}`, 15_000, () => fetchJson(`${GEMINI_BASE}/v1/book/${pair}?limit_bids=${limit}&limit_asks=${limit}`, 'Gemini')));
    const side = (rows: unknown[]): { price: number | null; amount: number | null; time: string | null }[] =>
      rows.slice(0, limit).map((r) => {
        const row = asObj(r);
        return {
          price: numOf(row, ['price']),
          amount: numOf(row, ['amount']),
          time: numOf(row, ['timestamp']) !== null ? new Date(Number(row.timestamp) * 1000).toISOString() : null,
        };
      });
    return {
      ok: true, source: 'Gemini public REST (keyless)', pair, what,
      asks: side(arrOf(out, ['asks'])), bids: side(arrOf(out, ['bids'])),
      note: 'Top-of-book levels from the public REST endpoint. The full L2 book is a WebSocket channel, not a REST read.',
    };
  }
  if (what === 'trades') {
    const out = await cached(ctx, `markets-gemini:trades:${pair}:${limit}`, 15_000, () => fetchJson(`${GEMINI_BASE}/v1/trades/${pair}?limit_trades=${limit}`, 'Gemini'));
    const rows = Array.isArray(out) ? out : [];
    const trades = rows.slice(0, limit).map((r) => {
      const row = asObj(r);
      return {
        price: numOf(row, ['price']),
        amount: numOf(row, ['amount']),
        time: numOf(row, ['timestampms']) !== null ? new Date(Number(row.timestampms)).toISOString() : null,
        side: strOf(row, ['type']) === 'buy' || strOf(row, ['type']) === 'sell' ? strOf(row, ['type']) : null,
        tradeId: row.tid !== undefined ? String(row.tid) : null,
      };
    });
    return { ok: true, source: 'Gemini public REST (keyless)', pair, what, trades, count: trades.length };
  }
  // candles — v2 returns newest-first arrays [timestamp_ms, open, high, low, close, volume].
  const interval = (optStr(input, 'interval') ?? '1day').toLowerCase();
  if (!GEMINI_CANDLE_INTERVALS.includes(interval)) {
    throw new ApiError(400, 'invalid_params', `interval must be one of ${GEMINI_CANDLE_INTERVALS.join(', ')}.`, { field: 'interval' });
  }
  const out = await cached(ctx, `markets-gemini:candles:${pair}:${interval}`, 60_000, () => fetchJson(`${GEMINI_BASE}/v2/candles/${pair}/${interval}`, 'Gemini'));
  const rows = Array.isArray(out) ? out : [];
  if (rows.length === 0) throw unavailable('Gemini', `Gemini returned no candles for ${pair}.`);
  const candles = rows
    .slice(0, limit)
    .reverse()
    .map((r) => {
      const row = Array.isArray(r) ? r : [];
      return {
        time: row[0] !== undefined ? new Date(Number(row[0])).toISOString() : null,
        open: row[1] !== undefined ? Number(row[1]) : null,
        high: row[2] !== undefined ? Number(row[2]) : null,
        low: row[3] !== undefined ? Number(row[3]) : null,
        close: row[4] !== undefined ? Number(row[4]) : null,
        volume: row[5] !== undefined ? Number(row[5]) : null,
      };
    });
  return { ok: true, source: 'Gemini public REST (keyless)', pair, what, interval, candles, count: candles.length };
}

// ---------------------------------------------------------------- Chainlink

const CHAINLINK_ABI = parseAbi([
  'function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)',
  'function decimals() view returns (uint8)',
]);

/**
 * Chainlink Data Feeds on Robinhood Chain (EACAggregatorProxy addresses,
 * from Chainlink's reference-data directory — 62 feeds total). Only the
 * feeds listed here are served; the rest have no Chainlink feed.
 * Stock-token feeds return the TOTAL-RETURN token price (corporate actions
 * already applied) — never apply a multiplier again.
 */
export const CHAINLINK_FEEDS: Record<string, { address: `0x${string}`; label: string }> = {
  ETH: { address: '0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9', label: 'ETH / USD' },
  BTC: { address: '0xa2c5184bF03d373Dc9dE4876eb4Bce595B460251', label: 'BTC / USD' },
  WBTC: { address: '0x62107b0d3adA75fc1697fD342d99eed947a3aA5E', label: 'WBTC / USD' },
  CBBTC: { address: '0x0009cD492adf8167f9eEBf1293556A673530a21a', label: 'cbBTC / USD' },
  'BTC.B': { address: '0x5BB5e6a17a477d5B6Fec77b4322daD4A66bFb732', label: 'BTC.B / USD' },
  LINK: { address: '0xe86e3422Aa9B5e8ee9f3E41a63975bC387A8bce9', label: 'LINK / USD' },
  USDG: { address: '0x61B7e5650328764B076A108EFF5fa7282a1B9aD2', label: 'USDG / USD' },
  WEETH: { address: '0xf882e1D50352aecB0Ac85378378918BCf40511e7', label: 'weETH / USD' },
  WSTETH: { address: '0x3F5040B50FB37934573B210fE54B53a6F1A792E8', label: 'wstETH / USD' },
  LBTC: { address: '0xa621344AdAEE699491597Fd8890E0C59a5BFBE59', label: 'LBTC / USD' },
  AAPL: { address: '0x6B22A786bAa607d76728168703a39Ea9C99f2cD0', label: 'Robinhood AAPL / USD' },
  NVDA: { address: '0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15', label: 'Robinhood NVDA / USD' },
  NVDA24: { address: '0x321A36e441DfBadA01Aa6f9884F14a344E133D1F', label: 'Robinhood NVDA (24/7) / USD' },
  TSLA: { address: '0x4A1166a659A55625345e9515b32adECea5547C38', label: 'Robinhood TSLA / USD' },
  TSLA24: { address: '0x39eDf5ef54150A30d2C4F1b982FbB8f93050BC37', label: 'Robinhood TSLA (24/7) / USD' },
  SPY: { address: '0x319724394D3A0e3669269846abE664Cd621f9f6A', label: 'Robinhood SPY / USD' },
};

/**
 * Chainlink Data Feeds on Arbitrum One (EACAggregatorProxy addresses,
 * from Chainlink's reference-data directory; all five verified on-chain
 * Nov 30, 2026). The AAPL feed is the Arbitrum stock feed — the same
 * total-return token price as the Hood one.
 */
export const CHAINLINK_FEEDS_ARBITRUM: Record<string, { address: `0x${string}`; label: string }> = {
  ETH: { address: '0x639Fe6ab55C921f74e7fac1ee960C0B6293ba612', label: 'ETH / USD' },
  BTC: { address: '0x6ce185860a4963106506C203335A2910413708e9', label: 'BTC / USD' },
  USDC: { address: '0x50834F3163758fcC1Df9973b6e91f0F0F0434aD3', label: 'USDC / USD' },
  ARB: { address: '0xb2A824043730FE05F3DA2efaFa1CBbe83fa548D6', label: 'ARB / USD' },
  AAPL: { address: '0x8d0CC5f38f9E802475f2CFf4F9fc7000C2E1557c', label: 'Arbitrum AAPL / USD' },
};

/** Feed map per chain id. Hood keeps the 16 feeds above; Arbitrum serves the 5 verified ones. */
export const CHAINLINK_FEEDS_BY_CHAIN: Record<number, Record<string, { address: `0x${string}`; label: string }>> = {
  [HOOD.id]: CHAINLINK_FEEDS,
  [ARBITRUM.id]: CHAINLINK_FEEDS_ARBITRUM,
};

export async function chainlinkPrices(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const chain: ChainRecord = resolveChain(input);
  const feeds = CHAINLINK_FEEDS_BY_CHAIN[chain.id] ?? CHAINLINK_FEEDS;
  const feed = optStr(input, 'feed')?.toUpperCase();
  if (!feed) {
    return {
      ok: true, chain: chain.slug, chainId: chain.id,
      source: `Chainlink Data Feeds on ${chain.name} (on-chain, keyless)`,
      feeds: Object.entries(feeds).map(([symbol, f]) => ({ symbol, label: f.label, address: f.address })),
      count: Object.keys(feeds).length,
      note: chain.id === ARBITRUM.id
        ? 'Pass feed to read one price. These are the Arbitrum feeds verified live Nov 30, 2026; more Chainlink feeds exist on Arbitrum and more can be added on request.'
        : 'Pass feed to read one price. Chainlink publishes 62 feeds for Robinhood Chain; this tool serves the most-used 16. Most stock tokens have no Chainlink feed.',
    };
  }
  const entry = feeds[feed];
  if (!entry) {
    throw new ApiError(400, 'invalid_params', `No Chainlink feed for "${feed}" on ${chain.name} in this tool. Omit feed to list the ${Object.keys(feeds).length} served feeds on this chain.`, { field: 'feed' });
  }
  const chainCtx = ctxForChain(ctx, chain);
  const read = await cached(ctx, `markets-chainlink:${chain.slug}:${feed}`, 30_000, async () => {
    const [roundId, answer, , updatedAt] = await chainCtx.client.readContract({
      address: entry.address,
      abi: CHAINLINK_ABI,
      functionName: 'latestRoundData',
      args: [],
    });
    const decimals = await chainCtx.client.readContract({
      address: entry.address,
      abi: CHAINLINK_ABI,
      functionName: 'decimals',
      args: [],
    });
    return { roundId: roundId.toString(), answer: answer.toString(), updatedAt: Number(updatedAt), decimals: Number(decimals) };
  });
  const priceUsd = Number(read.answer) / 10 ** read.decimals;
  const ageSeconds = Math.max(0, Math.floor(Date.now() / 1000) - read.updatedAt);
  const isStock = /Robinhood|AAPL/.test(entry.label);
  return {
    ok: true, chain: chain.slug, chainId: chain.id,
    source: 'Chainlink Data Feed, read on-chain (keyless)', feed, label: entry.label,
    address: entry.address, priceUsd, decimals: read.decimals, roundId: read.roundId,
    updatedAt: new Date(read.updatedAt * 1000).toISOString(), ageSeconds,
    stale: ageSeconds > 3600,
    note: isStock
      ? 'Stock-token feed: the price is the total-return token price (corporate actions already applied). Stock feeds update 24/5 — a reading hours old outside US market hours is expected, not stale.'
      : 'A reading at one moment — prices move constantly.',
  };
}

// ---------------------------------------------------------------- Dune

const DUNE_API = 'https://api.dune.com/api/v1';
const DUNE_MAX_POLLS = 4;
const DUNE_POLL_MS = 5_000;

function duneConfigured(): boolean {
  return typeof process.env.DUNE_API_KEY === 'string' && process.env.DUNE_API_KEY.trim() !== '';
}

function duneHeaders(): Record<string, string> {
  return { 'x-dune-api-key': process.env.DUNE_API_KEY as string };
}

const DUNE_CANNED: Record<string, { label: string; sql: (limit: number) => string }> = {
  top_tokens: {
    label: 'Most-traded tokens on Robinhood Chain, last 24h',
    sql: (limit) => `SELECT token_bought_symbol AS symbol, token_bought_address AS token, SUM(amount_usd) AS volume_usd, COUNT(*) AS trades FROM dex.trades WHERE blockchain = 'robinhood' AND block_time >= NOW() - INTERVAL '24' HOUR GROUP BY 1, 2 ORDER BY 3 DESC LIMIT ${limit}`,
  },
  top_pools: {
    label: 'Top DEX pairs on Robinhood Chain by volume, last 24h',
    sql: (limit) => `SELECT token_bought_symbol || '/' || token_sold_symbol AS pair, SUM(amount_usd) AS volume_usd, COUNT(*) AS trades FROM dex.trades WHERE blockchain = 'robinhood' AND block_time >= NOW() - INTERVAL '24' HOUR GROUP BY 1 ORDER BY 2 DESC LIMIT ${limit}`,
  },
  recent_trades: {
    label: 'Most recent DEX trades on Robinhood Chain',
    sql: (limit) => `SELECT block_time, tx_from AS wallet, token_bought_symbol AS bought, token_bought_amount AS bought_amount, token_sold_symbol AS sold, token_sold_amount AS sold_amount, amount_usd FROM dex.trades WHERE blockchain = 'robinhood' ORDER BY block_time DESC LIMIT ${limit}`,
  },
};

function duneSql(input: Record<string, unknown>, limit: number): { sql: string; question: string } {
  const custom = optStr(input, 'sql');
  if (custom) {
    if (custom.length > 4000) throw new ApiError(400, 'invalid_params', 'sql is too long — at most 4,000 characters.', { field: 'sql' });
    if (!/^\s*(select|with)\b/i.test(custom)) {
      throw new ApiError(400, 'invalid_params', 'sql must be a read-only query starting with SELECT or WITH. Dune only runs reads.', { field: 'sql' });
    }
    if (/;\s*\S/.test(custom)) throw new ApiError(400, 'invalid_params', 'sql must be a single statement (no semicolon followed by more SQL).', { field: 'sql' });
    return { sql: custom, question: 'custom' };
  }
  const question = (optStr(input, 'question') ?? 'top_tokens').toLowerCase();
  const canned = DUNE_CANNED[question];
  if (!canned) {
    throw new ApiError(400, 'invalid_params', `question must be one of: ${Object.keys(DUNE_CANNED).join(', ')}. Or pass sql for a custom read-only query.`, { field: 'question' });
  }
  return { sql: canned.sql(limit), question };
}

async function duneResults(executionId: string): Promise<Record<string, unknown> | null> {
  const out = asObj(await fetchJson(`${DUNE_API}/execution/${executionId}/results`, 'Dune', duneHeaders()));
  const state = strOf(out, ['state']);
  if (state === 'QUERY_STATE_COMPLETED') {
    const result = asObj(out.result);
    const rows = arrOf(result, ['rows']).slice(0, 100);
    const metadata = asObj(result.metadata);
    return {
      ok: true, status: 'completed', executionId,
      columns: arrOf(metadata, ['column_names']),
      rows, rowCount: rows.length,
      totalRows: numOf(result, ['total_row_count']),
    };
  }
  if (state === 'QUERY_STATE_FAILED' || state === 'QUERY_STATE_CANCELLED') {
    const err = strOf(out, ['error']) || 'Dune reported the query failed.';
    throw new ApiError(503, 'dune_unavailable', `Dune could not run that query: ${err}`, {});
  }
  return null;
}

export async function duneAnalytics(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!duneConfigured()) {
    // Not configured is a known state, not a failed call: answer with an
    // explicit 'unavailable' result (no rows, nothing guessed) and point to
    // tools that work today.
    return {
      ok: true,
      status: 'unavailable',
      code: 'dune_not_configured',
      message: 'Hood analytics is not available yet: Polypad has not added a Dune API key. No rows are returned and nothing is estimated.',
      rows: [],
      tryInstead: ['polypad_dexscreener_pools', 'polypad_list_tokens', 'polypad_stats'],
      source: 'Dune (official API), not configured',
    };
  }
  void ctx;
  const limit = optUint(input.limit, 'limit', 20, 1, 100);
  const resumeId = optStr(input, 'executionId');
  if (resumeId) {
    const done = await duneResults(resumeId);
    if (done) return { ...done, source: 'Dune (official API)' };
    return {
      ok: true, status: 'running', executionId: resumeId, source: 'Dune (official API)',
      note: 'The query is still running. Re-call with this executionId to fetch the results.',
    };
  }
  const { sql, question } = duneSql(input, limit);
  const started = asObj(await postJson(`${DUNE_API}/sql/execute`, 'Dune', { query_sql: sql, performance: 'medium' }, duneHeaders()));
  const executionId = strOf(started, ['execution_id']);
  if (!executionId) throw new ApiError(503, 'dune_unavailable', 'Dune accepted the query but returned no execution id.', {});
  for (let i = 0; i < DUNE_MAX_POLLS; i++) {
    await sleep(DUNE_POLL_MS);
    const done = await duneResults(executionId);
    if (done) return { ...done, source: 'Dune (official API)', question };
  }
  return {
    ok: true, status: 'running', executionId, question, source: 'Dune (official API)',
    note: 'The query is still running after ~20s (Dune queries often take 15-60s). Re-call with this executionId to fetch the results.',
  };
}
