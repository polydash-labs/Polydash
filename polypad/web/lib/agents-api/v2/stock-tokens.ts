/**
 * Stock-token read + trade tools (v2.6.0) — Robinhood Stock Tokens on Robinhood Chain.
 * All read-only except the prepare tool, which returns UNSIGNED transactions
 * the user signs in their own wallet. No tool signs, holds keys, or moves funds.
 *
 * Sources:
 *   - Robinhood Stock Token API https://api.robinhood.com/rhj/ — the OFFICIAL,
 *     documented, keyless read-only API for Stock Tokens (docs.robinhood.com/
 *     chain/stock-token-apis/). /assets lists all 205 stock tokens with their
 *     Robinhood Chain contract address and corporate-action multiplier;
 *     /prices/{symbol} (or /prices for all) returns live token-denominated
 *     USD bid/ask — both the raw underlying-equity bid/ask AND the
 *     multiplier-adjusted tokenBid/tokenAsk. Rate limit 60 req/s, cached
 *     (prices 15s, corporate actions 1h). No key, no account. Verified live
 *     Nov 30 (AAPL tokenBid $353.19, 205 assets, all chain 4663, all ACTIVE).
 *     The token price is the underlying price x the multiplier; the Chainlink
 *     feed returns the multiplier-adjusted value, so the two surfaces agree
 *     once the multiplier is applied. Equito is NOT a source: it stopped
 *     serving Robinhood Chain data Nov 30 and only covers Elysium now.
 *   - Chainlink Data Feeds on Robinhood Chain, read ON-CHAIN via
 *     latestRoundData() — the same read polypad_chainlink_prices uses.
 *     Chainlink publishes 62 feeds for Robinhood Chain; 39 are stock-token
 *     feeds (35 regular + 4 24/7 variants for TSLA, NVDA, GOOGL, SNDK),
 *     listed in CHAINLINK_STOCK_FEEDS from Chainlink's reference-data
 *     directory. The other ~166 stock tokens have no Chainlink feed. Stock
 *     feeds return the TOTAL-RETURN token price (corporate actions already
 *     applied) and update 24/5, so a reading hours old outside US market
 *     hours is expected, not stale; the tool reports the age. Four feeds
 *     (GOOGL, AMZN, PLTR, QQQ) were verified live on-chain Nov 30.
 *   - Trades run through the existing aggregator stack (quoteSwap /
 *     prepareSwap): Velora + Uniswap V4 quote stock tokens live (0.1 AAPL
 *     -> $35.35 USDG via Velora, $35.27 via the V4 0.3% pool, Nov 30);
 *     KyberSwap 429s from a shared egress IP and degrades, Bitget is
 *     dormant until its API key is set. A trade is USDG <-> stock token
 *     only; the generic polypad_prepare_swap covers every other pair.
 *
 * Flag: STOCK_TOKENS_ENABLED, default false (Longbow / pay-agent pattern).
 * While off the tools are hidden from tools/list and calls are refused
 * with 409 stock_tokens_disabled.
 *
 * Guardrails on the trade tools (the pay-agent USDG rules, applied here):
 *   - At most $25,000 USD per trade; above $1,000 needs confirmLarge.
 *   - A halted token refuses (Robinhood reports an active trading halt).
 *   - The wallet must hold the USDG (buy) or the tokens (sell).
 *   - The minimum-out from the fresh quote protects the signer if the
 *     price moves between chat and signing.
 */
import { parseAbi } from 'viem';
import {
  ApiError, assertNotFeeWallet, bodyGuard, cached, optUint, reqAddress, slippageOf,
  unitsDisplay, type Addr, type Ctx, type Meta,
} from './core';
import { prepareSwap } from './prepare-swap';
import { quoteSwap } from './swap-quotes';

/** Flag. Default false; Jon flips it when the tools are ready to go live. */
export function stockTokensEnabled(): boolean {
  return process.env.STOCK_TOKENS_ENABLED === 'true';
}

export const STOCK_TOKEN_TOOL_NAMES = [
  'polypad_stock_token_prices',
  'polypad_stock_token_overview',
  'polypad_stock_token_assets',
  'polypad_quote_stock_token_trade',
  'polypad_prepare_stock_token_trade',
] as const;

export function isStockTokenTool(name: string): boolean {
  return (STOCK_TOKEN_TOOL_NAMES as readonly string[]).includes(name);
}

/** Per-trade USD cap + confirmLarge threshold — the pay-agent USDG rules. */
export const STOCK_TRADE_MAX_USD = 25_000;
export const STOCK_TRADE_CONFIRM_USD = 1_000;

const RHJ_BASE = 'https://api.robinhood.com/rhj';
const UA = 'Polypad/2.6 (+https://polypad.family)';
const FETCH_TIMEOUT_MS = 8_000;
const USDG_ADDRESS = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168' as const;

/** One error code for every Robinhood Stock Token API failure, naming the source. */
function stockUnavailable(detail?: string): ApiError {
  return new ApiError(
    503,
    'stock_tokens_unavailable',
    detail ?? 'Robinhood Stock Token API did not answer, or answered in a format this server could not read. Try again shortly.',
  );
}

async function rhjFetchJson(url: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: 'application/json', 'user-agent': UA },
    });
  } catch {
    throw stockUnavailable();
  }
  const text = await res.text();
  if (!res.ok) throw stockUnavailable(`Robinhood Stock Token API answered HTTP ${res.status}. Try again shortly.`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw stockUnavailable('Robinhood Stock Token API answered with a web page instead of data — its bot check is blocking automated reads from this server. Try again shortly.');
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

/** Parse a decimal string ("353.114693322201542042") into a bigint scaled by 10^decimals. */
function decimalToScaled(s: string, decimals = 18): bigint {
  const [whole = '0', frac = ''] = s.split('.');
  const f = (frac + '0'.repeat(decimals)).slice(0, decimals);
  return BigInt(whole || '0') * 10n ** BigInt(decimals) + BigInt(f || '0');
}

// ---------------------------------------------------------------- Robinhood Stock Token API

export type StockAsset = {
  symbol: string;
  name: string;
  /** Robinhood Chain (4663) contract address, EIP-55 checksummed. */
  address: `0x${string}`;
  /** Shares per token (18-dp decimal string from /assets), as a number. */
  multiplier: number;
  multiplierRaw: string;
  pendingMultiplier: string | null;
  pendingMultiplierEffectiveTime: string | null;
  status: string;
};

export type RhjQuote = {
  symbol: string;
  address: `0x${string}` | null;
  /** Raw underlying-equity bid/ask (NOT multiplier-adjusted). */
  bid: number | null;
  ask: number | null;
  /** Multiplier-adjusted token bid/ask — the token price. */
  tokenBid: number | null;
  tokenAsk: number | null;
  tokenMid: number | null;
  dailyHigh: number | null;
  dailyLow: number | null;
  dailyTradingVolume: number | null;
  isTradingHalt: boolean;
  generatedAt: string | null;
};

/** All stock tokens, from /assets (cached 1h — the list changes rarely). */
async function rhjAssets(ctx: Ctx): Promise<StockAsset[]> {
  const out = asObj(await cached(ctx, 'stock-tokens:rhj-assets', 3_600_000, () => rhjFetchJson(`${RHJ_BASE}/assets`)));
  const rows = arrOf(out, ['assets']);
  const assets: StockAsset[] = [];
  for (const r of rows) {
    const row = asObj(r);
    const symbol = strOf(row, ['tokenSymbol']).toUpperCase();
    if (!symbol) continue;
    const dep = arrOf(row, ['deployments'])
      .map((d) => asObj(d))
      .find((d) => numOf(d, ['chainId']) === 4663);
    if (!dep) continue;
    const address = strOf(dep, ['contractAddress']);
    if (!address.startsWith('0x')) continue;
    assets.push({
      symbol,
      name: strOf(row, ['tokenName']),
      address: address as `0x${string}`,
      multiplier: numOf(row, ['currentMultiplier']) ?? 1,
      multiplierRaw: strOf(row, ['currentMultiplier']),
      pendingMultiplier: strOf(row, ['pendingMultiplier']) || null,
      pendingMultiplierEffectiveTime: strOf(row, ['pendingMultiplierEffectiveTime']) || null,
      status: strOf(row, ['status']),
    });
  }
  if (assets.length === 0) throw stockUnavailable('Robinhood Stock Token API returned no assets.');
  return assets;
}

function parseRhjQuote(row: Obj): RhjQuote | null {
  const symbol = strOf(row, ['tokenSymbol']).toUpperCase();
  if (!symbol) return null;
  const dep = arrOf(row, ['deployments'])
    .map((d) => asObj(d))
    .find((d) => numOf(d, ['chainId']) === 4663);
  const address = dep ? strOf(dep, ['contractAddress']) : '';
  const tokenBid = numOf(row, ['tokenBid']);
  const tokenAsk = numOf(row, ['tokenAsk']);
  return {
    symbol,
    address: address.startsWith('0x') ? (address as `0x${string}`) : null,
    bid: numOf(row, ['bid']),
    ask: numOf(row, ['ask']),
    tokenBid,
    tokenAsk,
    tokenMid: tokenBid !== null && tokenAsk !== null ? (tokenBid + tokenAsk) / 2 : null,
    dailyHigh: numOf(row, ['dailyHigh']),
    dailyLow: numOf(row, ['dailyLow']),
    dailyTradingVolume: numOf(row, ['dailyTradingVolume']),
    isTradingHalt: row.isTradingHalt === true,
    generatedAt: strOf(row, ['generatedAt']) || null,
  };
}

/** All live quotes in one call (cached 30s — the endpoint itself caches 15s). */
async function rhjPricesAll(ctx: Ctx): Promise<Map<string, RhjQuote>> {
  const out = asObj(await cached(ctx, 'stock-tokens:rhj-prices', 30_000, () => rhjFetchJson(`${RHJ_BASE}/prices`)));
  const map = new Map<string, RhjQuote>();
  for (const r of arrOf(out, ['quotes'])) {
    const q = parseRhjQuote(asObj(r));
    if (q) map.set(q.symbol, q);
  }
  return map;
}

/** One live quote (cached 15s). The docs ask callers to use /{symbol} when one symbol is enough. */
export async function rhjPrice(ctx: Ctx, symbol: string): Promise<RhjQuote> {
  const out = asObj(await cached(ctx, `stock-tokens:rhj-price:${symbol}`, 15_000, () => rhjFetchJson(`${RHJ_BASE}/prices/${symbol}`)));
  const rows = arrOf(out, ['quotes']);
  const q = rows.length ? parseRhjQuote(asObj(rows[0])) : null;
  if (!q) throw stockUnavailable(`Robinhood Stock Token API returned no quote for ${symbol}.`);
  return q;
}

/** Processed corporate actions, most-recent first (cached 1h). */
async function rhjCorporateActions(ctx: Ctx): Promise<Obj[]> {
  const out = asObj(await cached(ctx, 'stock-tokens:rhj-corp-actions', 3_600_000, () => rhjFetchJson(`${RHJ_BASE}/corporate-actions`)));
  return arrOf(out, ['corpActions']).map((r) => asObj(r));
}

/** Resolve a ticker to its verified Robinhood Chain token. Unknown tickers are the caller's error, not an outage. */
export async function resolveStockAsset(ctx: Ctx, ref: unknown): Promise<StockAsset> {
  const raw = String(ref ?? '').trim().toUpperCase();
  if (!raw) throw new ApiError(400, 'invalid_params', 'symbol is required: a stock-token ticker such as AAPL, TSLA, or NVDA.', { field: 'symbol' });
  const assets = await rhjAssets(ctx);
  const hit = assets.find((a) => a.symbol === raw);
  if (!hit) {
    throw new ApiError(400, 'invalid_params', `Unknown stock token "${raw}". Omit symbol to list the tokens this tool covers, or use polypad_stock_token_assets for the full catalog of ${assets.length} stock tokens.`, { field: 'symbol' });
  }
  return hit;
}

/** One symbol, or a comma-separated list (at most 10), or none. */
function parseSymbols(input: Record<string, unknown>): string[] {
  const single = optStr(input, 'symbol')?.toUpperCase();
  const list = optStr(input, 'symbols');
  const out: string[] = [];
  if (single) out.push(single);
  if (list) {
    for (const s of list.split(',')) {
      const t = s.trim().toUpperCase();
      if (t) out.push(t);
    }
  }
  const deduped = [...new Set(out)];
  if (deduped.length > 10) throw new ApiError(400, 'invalid_params', 'At most 10 symbols per call.', { field: 'symbols' });
  return deduped;
}

// ---------------------------------------------------------------- Chainlink Data Feeds (on-chain)

const CHAINLINK_ABI = parseAbi([
  'function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)',
  'function decimals() view returns (uint8)',
]);

/**
 * Robinhood-named stock feeds from Chainlink's reference-data directory
 * (https://reference-data-directory.vercel.app/feeds-robinhood-mainnet.json,
 * fetched Nov 30 — 62 feeds total, 39 stock tokens). All 8 decimals. The
 * 24/7 variants (TSLA24, NVDA24, GOOGL24, SNDK24) price the same underlying
 * around the clock; the plain feed is the one to compare against the RHJ
 * market-hours quote. Four feeds (GOOGL, AMZN, PLTR, QQQ) verified live
 * on-chain Nov 30; the other 35 are taken from the directory, so a read
 * failure degrades that row instead of failing the tool.
 */
export const CHAINLINK_STOCK_FEEDS: Record<string, { address: `0x${string}`; label: string; is247: boolean }> = {
  AAPL: { address: '0x6B22A786bAa607d76728168703a39Ea9C99f2cD0', label: 'Apple', is247: false },
  AMD: { address: '0x943A29E7ae51A4798823ca9eEd2ed533B2A22C72', label: 'Advanced Micro Devices', is247: false },
  AMZN: { address: '0xD5a1508ceD74c084eBf3cBe853e2C968fB2a651C', label: 'Amazon.com', is247: false },
  ASML: { address: '0xB4106147E8cce40b7d46124090d373A71b70f87D', label: 'ASML Holding', is247: false },
  BABA: { address: '0x62Cc8F9b5f56a33c9C8A60c8B92779f523c4E984', label: 'Alibaba Group', is247: false },
  CLSK: { address: '0x810c12D3a554Bc47fd39597Fe3b3AAC4941F50eF', label: 'CleanSpark', is247: false },
  COIN: { address: '0xA3a468A452940B7D6b69991207B508c609a98Ef2', label: 'Coinbase', is247: false },
  CRCL: { address: '0x6652eDf64bA3731C4F2D3ce821A0Fb1f1f6b482a', label: 'Circle', is247: false },
  CRWV: { address: '0xe1b3aABCAFAd1c94708dc1367dcfF8Aa4407487C', label: 'CoreWeave', is247: false },
  DELL: { address: '0x1C6c8cADBe02E19129c39dDB92281cE4c0bf206b', label: 'Dell Technologies', is247: false },
  EWY: { address: '0xEFdf54610B62A7753Ec30bDc380847c12D32e1D1', label: 'iShares MSCI South Korea ETF', is247: false },
  GME: { address: '0x27C71df6A64fB476468EdF256CF72c038baB5B67', label: 'GameStop', is247: false },
  GOOGL: { address: '0xF6f373a037c30F0e5010d854385cA89185AE638b', label: 'Alphabet', is247: false },
  GOOGL24: { address: '0x53e040D2C8c9278cBc4b702328aC652068a0E063', label: 'Alphabet (24/7)', is247: true },
  INTC: { address: '0x3f390C5C24628Ac7C489515402235FeAD71D1913', label: 'Intel', is247: false },
  IONQ: { address: '0x22EfeC4919baf55F360E0EDee4AbEB26DE4971eb', label: 'IonQ', is247: false },
  META: { address: '0x7C38C00C30BEe9378381E7B6135d7283356D71b1', label: 'Meta Platforms', is247: false },
  MSFT: { address: '0x45C3C877C15E6BA2EBB19eA114Ea508d14C1Af2E', label: 'Microsoft', is247: false },
  MSTR: { address: '0x396118bdFB181e6240E74D243F266B061c0edc3D', label: 'Strategy', is247: false },
  MU: { address: '0x425EEFdCf05ed6526C3cE61Af99429A228a6d596', label: 'Micron Technology', is247: false },
  NBIS: { address: '0xE1D87B116Ba0fe898998f1D140339D1fA1E09705', label: 'Nebius Group', is247: false },
  NVDA: { address: '0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15', label: 'NVIDIA', is247: false },
  NVDA24: { address: '0x321A36e441DfBadA01Aa6f9884F14a344E133D1F', label: 'NVIDIA (24/7)', is247: true },
  ORCL: { address: '0x0e6a64a2B58A6693a531E6c555f3A5d042eEA844', label: 'Oracle', is247: false },
  PLTR: { address: '0x820ABedFF239034956B7A9d2F0a331f9F075eB4c', label: 'Palantir Technologies', is247: false },
  QQQ: { address: '0x80901d846d5D7B030F26B480776EE3b29374C2ae', label: 'Invesco QQQ Trust', is247: false },
  RGTI: { address: '0x2A045cF1C49c61c166C036d2f06FA2D2d984f765', label: 'Rigetti Computing', is247: false },
  RKLB: { address: '0x045477BF65Aef6f4F2386ad0164579e48381CC74', label: 'Rocket Lab', is247: false },
  SGOV: { address: '0xa0DF4ee0fFf975306345875E3548Fcc519577A11', label: 'iShares 0-3 Month Treasury Bond ETF', is247: false },
  SLV: { address: '0x209b73908e92Ae021826eD79609845451Ecba2ce', label: 'iShares Silver Trust', is247: false },
  SNDK: { address: '0xfb133Fa4B7b385802B693a293606682Df47109A3', label: 'SanDisk', is247: false },
  SNDK24: { address: '0x7FA2c251b345b8492C039a59a42b38603a05Ed9b', label: 'SanDisk (24/7)', is247: true },
  SPCX: { address: '0xB265810950ba6c5C0Ff821c9963014a56fD8Bffb', label: 'SPX Technologies', is247: false },
  SPY: { address: '0x319724394D3A0e3669269846abE664Cd621f9f6A', label: 'SPDR S&P 500 ETF Trust', is247: false },
  TSLA: { address: '0x4A1166a659A55625345e9515b32adECea5547C38', label: 'Tesla', is247: false },
  TSLA24: { address: '0x39eDf5ef54150A30d2C4F1b982FbB8f93050BC37', label: 'Tesla (24/7)', is247: true },
  TSM: { address: '0x874cF94aa8eC88Fd9560094dD065f2fB3E41Fc2F', label: 'Taiwan Semiconductor', is247: false },
  USAR: { address: '0xA994d3684e8400A6c8078226925779FdeE682DD9', label: 'USA Rare Earth', is247: false },
  USO: { address: '0x75a9c76Ef439e2C7c2E5a34Ab105EcFe3766431c', label: 'United States Oil Fund', is247: false },
};

/** The 24/7 variant feed for a plain symbol, if Chainlink publishes one. */
const STOCK_247_VARIANT: Record<string, string> = {
  TSLA: 'TSLA24',
  NVDA: 'NVDA24',
  GOOGL: 'GOOGL24',
  SNDK: 'SNDK24',
};

export type ChainlinkFeedRead = {
  symbol: string;
  address: `0x${string}`;
  priceUsd: number;
  decimals: number;
  roundId: string;
  updatedAt: string;
  ageSeconds: number;
  /** Stock feeds update 24/5; outside US market hours an old reading is expected. */
  stale: boolean;
  is247: boolean;
};

/** One Chainlink stock-feed read. Returns null when there is no feed for the symbol. */
export async function readChainlinkFeed(ctx: Ctx, symbol: string): Promise<ChainlinkFeedRead | null> {
  const entry = CHAINLINK_STOCK_FEEDS[symbol];
  if (!entry) return null;
  const client = ctx.client;
  const read = await cached(ctx, `stock-tokens:chainlink:${symbol}`, 30_000, async () => {
    const [round, decimals] = await Promise.all([
      client.readContract({ address: entry.address, abi: CHAINLINK_ABI, functionName: 'latestRoundData' }),
      client.readContract({ address: entry.address, abi: CHAINLINK_ABI, functionName: 'decimals' }),
    ]);
    return { round, decimals };
  });
  const answer = read.round[1];
  if (answer <= 0n) throw new ApiError(503, 'stock_tokens_unavailable', `Chainlink feed for ${symbol} returned a non-positive price.`);
  const priceUsd = Number(answer) / 10 ** read.decimals;
  const updatedAt = read.round[3];
  const age = Math.max(0, ctx.nowSec() - Number(updatedAt));
  return {
    symbol,
    address: entry.address,
    priceUsd,
    decimals: read.decimals,
    roundId: read.round[0].toString(),
    updatedAt: new Date(Number(updatedAt) * 1000).toISOString(),
    ageSeconds: age,
    stale: age > 3600,
    is247: entry.is247,
  };
}

function spreadPct(rhjMid: number | null, clPrice: number | null): number | null {
  if (rhjMid === null || clPrice === null || clPrice <= 0) return null;
  return Math.round(((rhjMid - clPrice) / clPrice) * 100 * 100) / 100;
}

// ---------------------------------------------------------------- handlers

type Row = Record<string, unknown>;

const NOTE =
  'Robinhood Stock Token API is keyless and read-only; Chainlink feeds are read on-chain. A token price is the underlying-equity price x the token multiplier (from /assets); the Chainlink feed returns the multiplier-adjusted total-return price. Stock feeds update 24/5, so outside US market hours a reading hours old is expected, not stale.';

/**
 * polypad_stock_token_prices — live stock-token prices, Robinhood vs Chainlink side by side.
 * Omit symbol to list the 39 Chainlink-covered tokens; pass symbol or symbols (max 10).
 */
export async function stockTokenPrices(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const symbols = parseSymbols(input);
  if (symbols.length === 0) {
    return {
      ok: true,
      source: 'Chainlink Data Feeds on Robinhood Chain (on-chain, keyless) + Robinhood Stock Token API (keyless)',
      covered: Object.entries(CHAINLINK_STOCK_FEEDS).map(([symbol, f]) => ({
        symbol,
        label: f.label,
        address: f.address,
        is247: f.is247,
      })),
      count: Object.keys(CHAINLINK_STOCK_FEEDS).length,
      totalTokens: 205,
      note: 'These 39 tokens have a Chainlink feed. Pass a symbol (or symbols, max 10) for live Robinhood + Chainlink prices; use polypad_stock_token_assets for the full 205-token catalog. The 4 is247 feeds price the same underlying around the clock.',
    };
  }

  const assets = await rhjAssets(ctx);
  for (const symbol of symbols) {
    if (!assets.some((a) => a.symbol === symbol)) {
      throw new ApiError(400, 'invalid_params', `Unknown stock token "${symbol}". Omit symbol to list the tokens this tool covers, or use polypad_stock_token_assets for the full catalog of ${assets.length} stock tokens.`, { field: 'symbol' });
    }
  }
  const quotes = symbols.length === 1 ? new Map([[symbols[0], await rhjPrice(ctx, symbols[0])]]) : await rhjPricesAll(ctx);
  const rows: Row[] = [];
  for (const symbol of symbols) {
    const asset = assets.find((a) => a.symbol === symbol)!;
    const q = quotes.get(symbol);
    const cl = await readChainlinkFeed(ctx, symbol).catch(() => null);
    const variant = STOCK_247_VARIANT[symbol];
    const cl247 = variant ? await readChainlinkFeed(ctx, variant).catch(() => null) : null;
    rows.push({
      symbol,
      name: asset.name,
      tokenAddress: asset.address,
      multiplier: asset.multiplier,
      pendingMultiplier: asset.pendingMultiplier,
      pendingMultiplierEffectiveTime: asset.pendingMultiplierEffectiveTime,
      robinhood: q
        ? {
            tokenBid: q.tokenBid,
            tokenAsk: q.tokenAsk,
            tokenMid: q.tokenMid,
            underlyingBid: q.bid,
            underlyingAsk: q.ask,
            dailyHigh: q.dailyHigh,
            dailyLow: q.dailyLow,
            dailyTradingVolume: q.dailyTradingVolume,
            isTradingHalt: q.isTradingHalt,
            generatedAt: q.generatedAt,
          }
        : null,
      chainlink: cl
        ? { address: cl.address, priceUsd: cl.priceUsd, updatedAt: cl.updatedAt, ageSeconds: cl.ageSeconds, stale: cl.stale }
        : null,
      chainlink247: cl247
        ? { symbol: cl247.symbol, address: cl247.address, priceUsd: cl247.priceUsd, updatedAt: cl247.updatedAt, ageSeconds: cl247.ageSeconds, stale: cl247.stale }
        : null,
      spreadPct: spreadPct(q?.tokenMid ?? null, cl?.priceUsd ?? null),
      note: q === undefined ? 'Robinhood returned no quote for this token in this call.' : cl === null ? 'No Chainlink feed for this token; Robinhood price only.' : undefined,
    });
  }
  return { ok: true, source: 'Robinhood Stock Token API + Chainlink Data Feeds on Robinhood Chain', prices: rows, count: rows.length, note: NOTE };
}

/**
 * polypad_stock_token_overview — one row per Chainlink-covered stock token:
 * Robinhood token price next to the on-chain feed price, with the spread and
 * the feed age, plus the full-universe summary (205 tokens, halts, top volume).
 */
export async function stockTokenOverview(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const limit = optUint(input.limit, 'limit', 39, 1, 39);
  const [assets, quotes] = await Promise.all([rhjAssets(ctx), rhjPricesAll(ctx)]);
  const feedSyms = Object.keys(CHAINLINK_STOCK_FEEDS).filter((s) => !CHAINLINK_STOCK_FEEDS[s].is247).sort();
  const reads = await Promise.allSettled(feedSyms.map((s) => readChainlinkFeed(ctx, s)));
  const rows: Row[] = [];
  for (let i = 0; i < feedSyms.length && rows.length < limit; i++) {
    const symbol = feedSyms[i];
    const asset = assets.find((a) => a.symbol === symbol);
    const q = quotes.get(symbol);
    const settled = reads[i];
    const cl = settled.status === 'fulfilled' ? settled.value : null;
    rows.push({
      symbol,
      name: asset?.name ?? CHAINLINK_STOCK_FEEDS[symbol].label,
      tokenAddress: asset?.address ?? null,
      multiplier: asset?.multiplier ?? null,
      robinhoodTokenPrice: q?.tokenMid ?? null,
      robinhoodTokenBid: q?.tokenBid ?? null,
      robinhoodTokenAsk: q?.tokenAsk ?? null,
      chainlinkPrice: cl?.priceUsd ?? null,
      feedAgeSeconds: cl?.ageSeconds ?? null,
      feedStale: cl?.stale ?? null,
      spreadPct: spreadPct(q?.tokenMid ?? null, cl?.priceUsd ?? null),
      isTradingHalt: q?.isTradingHalt ?? false,
      note: q === undefined ? 'Robinhood returned no quote for this token in this call.' : cl === null ? 'Chainlink feed read failed; Robinhood price only.' : undefined,
    });
  }
  const halted = [...quotes.values()].filter((q) => q.isTradingHalt).map((q) => q.symbol).sort();
  const topByVolume = [...quotes.values()]
    .filter((q) => q.dailyTradingVolume !== null)
    .sort((a, b) => (b.dailyTradingVolume ?? 0) - (a.dailyTradingVolume ?? 0))
    .slice(0, 5)
    .map((q) => ({ symbol: q.symbol, dailyTradingVolume: q.dailyTradingVolume }));
  return {
    ok: true,
    source: 'Robinhood Stock Token API + Chainlink Data Feeds on Robinhood Chain',
    rows,
    count: rows.length,
    summary: {
      totalTokens: assets.length,
      chainlinkCovered: feedSyms.length,
      with247Feed: Object.keys(STOCK_247_VARIANT).length,
      halted,
      haltedCount: halted.length,
      topByVolume,
    },
    note: NOTE,
  };
}

/**
 * polypad_stock_token_assets — the catalog (what=assets) or processed
 * corporate actions (what=corporate-actions), from Robinhood's free API.
 */
export async function stockTokenAssets(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const what = (optStr(input, 'what') ?? 'assets').toLowerCase();
  const symbol = optStr(input, 'symbol')?.toUpperCase();
  const q = optStr(input, 'q')?.toLowerCase();
  const limit = optUint(input.limit, 'limit', 20, 1, 100);

  if (what === 'corporate-actions') {
    const rows = (await rhjCorporateActions(ctx))
      .filter((row) => {
        if (symbol && strOf(row, ['tokenSymbol', 'symbol']).toUpperCase() !== symbol) return false;
        return true;
      })
      .slice(0, limit)
      .map((row) => {
        const processDate = asObj(row.processDate);
        const details = asObj(row.details);
        const detailsKey = Object.keys(details)[0];
        const dep = arrOf(row, ['deployments'])
          .map((d) => asObj(d))
          .find((d) => numOf(d, ['chainId']) === 4663);
        return {
          type: strOf(row, ['type']).replace(/^CORPORATE_ACTION_TYPE_/, ''),
          status: strOf(row, ['status']).replace(/^CORPORATE_ACTION_STATUS_/, ''),
          processDate:
            processDate.year && processDate.month && processDate.day
              ? `${processDate.year}-${String(processDate.month).padStart(2, '0')}-${String(processDate.day).padStart(2, '0')}`
              : null,
          symbol: strOf(row, ['tokenSymbol', 'symbol']),
          address: dep ? strOf(dep, ['contractAddress']) : '',
          details: detailsKey ? { [detailsKey]: details[detailsKey] } : {},
        };
      });
    return {
      ok: true,
      source: 'Robinhood Stock Token API (corporate actions, most-recent first)',
      what,
      rows,
      count: rows.length,
      note: 'A split or dividend changes the token multiplier, not the token count. Use this to reconcile why a token price moved — e.g. a forward split lowers the multiplier and the token price together.',
    };
  }

  if (what !== 'assets') {
    throw new ApiError(400, 'invalid_params', 'what must be "assets" or "corporate-actions".', { field: 'what' });
  }
  const all = await rhjAssets(ctx);
  const filtered = all.filter((a) => {
    if (symbol && a.symbol !== symbol) return false;
    if (q && !a.symbol.toLowerCase().includes(q) && !a.name.toLowerCase().includes(q)) return false;
    return true;
  });
  return {
    ok: true,
    source: 'Robinhood Stock Token API (all stock tokens, chain 4663, all ACTIVE)',
    what,
    rows: filtered.slice(0, limit).map((a) => ({
      symbol: a.symbol,
      name: a.name,
      address: a.address,
      multiplier: a.multiplier,
      pendingMultiplier: a.pendingMultiplier,
      pendingMultiplierEffectiveTime: a.pendingMultiplierEffectiveTime,
      status: a.status,
    })),
    count: filtered.length,
    totalTokens: all.length,
    note: 'A token price is the underlying-equity price x the multiplier. Only 39 of these tokens have a Chainlink feed; use polypad_stock_token_prices for the covered list.',
  };
}

// ---------------------------------------------------------------- trade tools

function reqSide(input: Record<string, unknown>): 'buy' | 'sell' {
  const side = reqStr(input, 'side', '"buy" to spend USDG for the token, or "sell" to sell the token for USDG.').toLowerCase();
  if (side !== 'buy' && side !== 'sell') {
    throw new ApiError(400, 'invalid_params', 'side must be "buy" or "sell".', { field: 'side' });
  }
  return side;
}

/** USDG base units (6 decimals) for a buy; token base units (18 decimals) for a sell. */
function usdToTokenBase(amountUsd: number, tokenPriceStr: string): bigint {
  const cents = BigInt(Math.round(amountUsd * 100));
  const priceScaled = decimalToScaled(tokenPriceStr, 18);
  if (priceScaled <= 0n) return 0n;
  return (cents * 10n ** 36n) / (100n * priceScaled);
}

function haltedError(symbol: string): ApiError {
  return new ApiError(409, 'stock_token_halted', `${symbol} is halted right now — Robinhood reports an active trading halt. Try again when the halt lifts.`);
}

/**
 * polypad_quote_stock_token_trade — a USD-priced quote for a stock-token trade.
 * Buy spends USDG for the token at the live Robinhood token ask; sell sells the
 * token for USDG at the live token bid. USDG <-> stock token only; the generic
 * polypad_prepare_swap covers every other pair.
 */
export async function quoteStockTokenTrade(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const asset = await resolveStockAsset(ctx, input.symbol);
  const side = reqSide(input);
  const amountUsd = reqNum(input, 'amountUsd', 'the USD amount to trade, 1 to 25,000.', 1, STOCK_TRADE_MAX_USD);
  const price = await rhjPrice(ctx, asset.symbol);
  if (price.isTradingHalt) throw haltedError(asset.symbol);
  const tokenPrice = side === 'buy' ? price.tokenAsk : price.tokenBid;
  if (tokenPrice === null || tokenPrice <= 0) {
    throw stockUnavailable(`Robinhood Stock Token API returned no ${side === 'buy' ? 'ask' : 'bid'} price for ${asset.symbol}.`);
  }
  const tokenIn = side === 'buy' ? USDG_ADDRESS : asset.address;
  const tokenOut = side === 'buy' ? asset.address : USDG_ADDRESS;
  const amountIn = side === 'buy' ? BigInt(Math.round(amountUsd * 1e6)) : usdToTokenBase(amountUsd, String(tokenPrice));
  if (amountIn <= 0n) {
    throw new ApiError(400, 'invalid_params', 'amountUsd is too small at this price — the token amount rounds to zero.', { field: 'amountUsd' });
  }
  const quote = await quoteSwap(ctx, { tokenIn, tokenOut, amountIn: amountIn.toString(), slippageBps: slippageOf(input) });
  return {
    ok: true,
    source: 'Robinhood Stock Token API (price) + Velora / Uniswap V4 / KyberSwap (routes)',
    stockToken: {
      symbol: asset.symbol,
      name: asset.name,
      address: asset.address,
      side,
      amountUsd,
      priceUsd: tokenPrice,
      priceSource: side === 'buy' ? 'Robinhood token ask' : 'Robinhood token bid',
      priceMid: price.tokenMid,
      multiplier: asset.multiplier,
      tokenAmount: side === 'sell' ? amountIn.toString() : undefined,
      usdgAmount: side === 'buy' ? amountIn.toString() : undefined,
    },
    quote,
    note: side === 'buy'
      ? 'You spend a fixed amount of USDG; the tokens you receive vary with the price and are protected by the minimum-out below.'
      : 'You sell a fixed token amount (computed from the USD amount at the live price); the USDG you receive varies and is protected by the minimum-out below.',
  };
}

/**
 * polypad_prepare_stock_token_trade — an UNSIGNED prepared transaction for a
 * stock-token trade, the same non-custodial model as polypad_prepare_swap:
 * the user signs in their own wallet; Polypad never signs or holds keys.
 * Caps: $25,000 per trade; above $1,000 needs confirmLarge; halted tokens
 * refuse. The quote is re-taken fresh inside prepareSwap, so the minimum-out
 * reflects the price at prepare time, not quote time.
 */
export async function prepareStockTokenTrade(ctx: Ctx, rawInput: Record<string, unknown>, meta: Meta): Promise<Record<string, unknown>> {
  const input = bodyGuard(rawInput);
  const from = reqAddress(input, 'from');
  assertNotFeeWallet(from);
  const asset = await resolveStockAsset(ctx, input.symbol);
  const side = reqSide(input);
  const amountUsd = reqNum(input, 'amountUsd', 'the USD amount to trade, 1 to 25,000.', 1, STOCK_TRADE_MAX_USD);
  if (amountUsd > STOCK_TRADE_CONFIRM_USD && input.confirmLarge !== true) {
    throw new ApiError(
      400,
      'confirm_large_required',
      `amountUsd is above $${STOCK_TRADE_CONFIRM_USD}. Ask the user to confirm the amount, then resend with "confirmLarge": true.`,
      { field: 'amountUsd' },
    );
  }
  const price = await rhjPrice(ctx, asset.symbol);
  if (price.isTradingHalt) throw haltedError(asset.symbol);
  const tokenPrice = side === 'buy' ? price.tokenAsk : price.tokenBid;
  if (tokenPrice === null || tokenPrice <= 0) {
    throw stockUnavailable(`Robinhood Stock Token API returned no ${side === 'buy' ? 'ask' : 'bid'} price for ${asset.symbol}.`);
  }
  const tokenIn = side === 'buy' ? USDG_ADDRESS : asset.address;
  const tokenOut = side === 'buy' ? asset.address : USDG_ADDRESS;
  const amountIn = side === 'buy' ? BigInt(Math.round(amountUsd * 1e6)) : usdToTokenBase(amountUsd, String(tokenPrice));
  if (amountIn <= 0n) {
    throw new ApiError(400, 'invalid_params', 'amountUsd is too small at this price — the token amount rounds to zero.', { field: 'amountUsd' });
  }
  const prepared = await prepareSwap(
    ctx,
    {
      ...input,
      from,
      tokenIn,
      tokenOut,
      amountIn: amountIn.toString(),
      confirmLarge: true,
    },
    meta,
  );
  const summary = asObj(prepared.summary);
  const lines = Array.isArray(summary.lines) ? [...(summary.lines as string[])] : [];
  lines.unshift(
    side === 'buy'
      ? `Buy $${amountUsd} of ${asset.symbol} at $${tokenPrice} per token (live Robinhood price; the minimum you receive is below).`
      : `Sell about ${unitsDisplay(amountIn, 18)} ${asset.symbol} (about $${amountUsd} at the live $${tokenPrice} price); the USDG you receive depends on the price when you sign, protected by the minimum below.`,
  );
  return {
    ...prepared,
    summary: { ...summary, lines },
    stockToken: {
      symbol: asset.symbol,
      name: asset.name,
      address: asset.address,
      side,
      amountUsd,
      priceUsd: tokenPrice,
      priceSource: side === 'buy' ? 'Robinhood token ask' : 'Robinhood token bid',
      multiplier: asset.multiplier,
      tokenAmount: side === 'sell' ? amountIn.toString() : undefined,
      usdgAmount: side === 'buy' ? amountIn.toString() : undefined,
    },
  };
}
