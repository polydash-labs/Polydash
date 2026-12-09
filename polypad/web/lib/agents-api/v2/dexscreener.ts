/**
 * DexScreener pools tool (v2.6.0) — top DEX pools for a token on Robinhood Chain.
 * Keyless public API https://api.dexscreener.com — no key, no signup, no spend.
 * Free rate limit is 300 requests/min; this tool makes exactly one request
 * per call (token endpoint for an address or a known symbol, search for an
 * unknown symbol) and caches the answer 15 s, so it never fans out.
 *
 * Verified live Dec 3, 2026: USDG has 30 Hood pairs (24 labeled v4, 4 v3)
 * with real 24h volume (top pair Ramses v3 PONS/USDG, $3.5M at probe time);
 * the response shape below is taken from that live read. Hood chain slug is
 * "robinhood". Read-only, Hood-only.
 *
 * COPYCAT FIX (Dec 3, 2026): DexScreener /search returns pairs for ANY token
 * sharing a symbol, and copycat tickers are a known Hood problem (three
 * different STATICS; the live USDG symbol call returned copycats like
 * "United Syndicate of Degen Greed" with priceUsd 2.8e-10 instead of the
 * real USDG at $1). Symbols are therefore NEVER resolved through search
 * when a canonical address is known: USDG, POLYDASH, WETH and BOW map to
 * their config.ts addresses and use the token endpoint. An unknown symbol
 * still uses search, but its results are grouped by token address — if more
 * than one address shares the symbol the tool refuses to merge them and
 * returns an ambiguity result with a candidates list instead.
 *
 * BLIND SPOT (verified live Dec 3, both endpoints): DexScreener returns
 * ZERO pairs for POLYDASH (0x319525528f42167eF7fC18b77b889958080568e4) — the
 * token endpoint and search both come back empty — even though POLYDASH
 * pools trade on Uniswap V4 on Robinhood Chain. The tool therefore treats
 * an empty result as a coverage gap, not an error: it returns an empty
 * pairs list with a coverage note. The same gap bites the existing
 * getPolydashUsd() reads (lib/staking/server.ts, lib/x402/facilitator.ts),
 * which read POLYDASH/USD from this same endpoint and fall back to 0.
 *
 * Price note: DexScreener's priceUsd on a pair is the BASE token's price.
 * The top-level priceUsd is the REQUESTED token's price, derived from the
 * highest-volume Hood pool: directly when the token is the pair's base
 * token, otherwise as priceUsd / priceNative when the token is the quote
 * token (e.g. USDG in PONS/USDG: 0.10 / 0.10 = $1). Never report a pair's
 * priceUsd as the requested token's price without that check.
 */
import { isAddress } from 'viem';
import { ApiError, cached, optUint, type Ctx } from './core';
import { ADDR } from './config';

const DEX_API = 'https://api.dexscreener.com/latest/dex';
const UA = 'Polypad/2.5 (+https://polypad.family)';
const FETCH_TIMEOUT_MS = 8_000;
const HOOD_CHAIN = 'robinhood';
const HOOD_CHAIN_ID = 4663;

/** POLYDASH is not indexed by DexScreener at all (verified Dec 3, 2026). Lowercase: compared against the lowercased input address. */
const POLYDASH_TOKEN = '0x319525528f42167ef7fc18b77b889958080568e4';

/**
 * Canonical symbol -> address for the Hood tokens this platform knows by
 * name. Addresses come from config.ts (ADDR) — nothing here is invented.
 * A known symbol resolves to its canonical address and uses the token
 * endpoint, never /search, because search cannot tell copycats apart.
 */
const CANONICAL_SYMBOLS: Record<string, string> = {
  USDG: ADDR.usdg.toLowerCase(),
  POLYDASH: ADDR.polydashToken.toLowerCase(),
  WETH: ADDR.weth.toLowerCase(),
  BOW: ADDR.bowToken.toLowerCase(),
};

/** One error code for every upstream failure, naming the source. */
function unavailable(detail?: string): ApiError {
  return new ApiError(
    503,
    'dexscreener_unavailable',
    detail ?? 'DexScreener did not answer, or answered in a format this server could not read. Try again shortly.',
  );
}

async function fetchJson(url: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: 'application/json', 'user-agent': UA },
    });
  } catch {
    throw unavailable();
  }
  const text = await res.text();
  if (!res.ok) throw unavailable(`DexScreener answered HTTP ${res.status}. Try again shortly.`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw unavailable();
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

type TokenRef = { kind: 'address'; address: string } | { kind: 'symbol'; symbol: string };

function resolveToken(input: Record<string, unknown>): TokenRef {
  const raw = reqStr(input, 'token', 'a token address (0x…) or symbol (e.g. USDG).');
  if (raw.startsWith('0x')) {
    if (!isAddress(raw, { strict: false })) {
      throw new ApiError(400, 'invalid_params', `"${raw}" is not a valid token address.`, { field: 'token' });
    }
    return { kind: 'address', address: raw.toLowerCase() };
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/.test(raw)) {
    throw new ApiError(400, 'invalid_params', `"${raw}" is not a token symbol this tool can look up. Use the token address instead.`, { field: 'token' });
  }
  const symbol = raw.toUpperCase();
  // Known symbol: resolve to the canonical address and use the token
  // endpoint. Search cannot distinguish copycat tickers sharing a symbol.
  const canonical = CANONICAL_SYMBOLS[symbol];
  if (canonical) return { kind: 'address', address: canonical };
  return { kind: 'symbol', symbol };
}

/** True when the pair holds the requested token as base or quote. */
function pairHasToken(p: Obj, ref: TokenRef): boolean {
  const base = asObj(p.baseToken);
  const quote = asObj(p.quoteToken);
  if (ref.kind === 'address') {
    return (
      strOf(base, ['address']).toLowerCase() === ref.address ||
      strOf(quote, ['address']).toLowerCase() === ref.address
    );
  }
  return (
    strOf(base, ['symbol']).toUpperCase() === ref.symbol ||
    strOf(quote, ['symbol']).toUpperCase() === ref.symbol
  );
}

function volumeH24(p: Obj): number | null {
  return numOf(asObj(p.volume), ['h24']);
}

/**
 * The address of the side of the pair whose symbol matches (base first).
 * Null when neither side matches — used to group unknown-symbol search
 * results by token address, so copycats sharing a symbol never merge.
 */
function matchedTokenAddress(p: Obj, symbol: string): string | null {
  const base = asObj(p.baseToken);
  const quote = asObj(p.quoteToken);
  if (strOf(base, ['symbol']).toUpperCase() === symbol) {
    const a = strOf(base, ['address']).toLowerCase();
    return a === '' ? null : a;
  }
  if (strOf(quote, ['symbol']).toUpperCase() === symbol) {
    const a = strOf(quote, ['address']).toLowerCase();
    return a === '' ? null : a;
  }
  return null;
}

/** Display name of the matched side of the pair. */
function matchedTokenName(p: Obj, symbol: string): string {
  const base = asObj(p.baseToken);
  const quote = asObj(p.quoteToken);
  if (strOf(base, ['symbol']).toUpperCase() === symbol) return strOf(base, ['name']);
  return strOf(quote, ['name']);
}

/**
 * The requested token's USD price from the highest-volume Hood pools.
 * DexScreener's pair priceUsd is the BASE token's price, so: a pair where
 * the token is base gives it directly; a pair where it is quote gives
 * priceUsd / priceNative. Null when no pool prices it.
 */
function tokenPriceUsd(hoodPairs: Obj[], ref: TokenRef): number | null {
  const side = (p: Obj, key: 'baseToken' | 'quoteToken'): Obj => asObj(p[key]);
  const matches = (t: Obj): boolean =>
    ref.kind === 'address'
      ? strOf(t, ['address']).toLowerCase() === ref.address
      : strOf(t, ['symbol']).toUpperCase() === ref.symbol;
  for (const p of hoodPairs) {
    if (!matches(side(p, 'baseToken'))) continue;
    const v = numOf(p, ['priceUsd']);
    if (v !== null && v > 0) return v;
  }
  for (const p of hoodPairs) {
    if (!matches(side(p, 'quoteToken'))) continue;
    const usd = numOf(p, ['priceUsd']);
    const nat = numOf(p, ['priceNative']);
    if (usd !== null && nat !== null && nat > 0) return usd / nat;
  }
  return null;
}

function pairView(p: Obj): Record<string, unknown> {
  const volume = asObj(p.volume);
  const liquidity = asObj(p.liquidity);
  const txns = asObj(asObj(p.txns).h24);
  const base = asObj(p.baseToken);
  const quote = asObj(p.quoteToken);
  const createdAt = numOf(p, ['pairCreatedAt']);
  return {
    pairAddress: strOf(p, ['pairAddress']),
    dex: strOf(p, ['dexId']),
    labels: Array.isArray(p.labels) ? (p.labels as unknown[]).filter((l) => typeof l === 'string') : [],
    baseToken: { address: strOf(base, ['address']), symbol: strOf(base, ['symbol']), name: strOf(base, ['name']) },
    quoteToken: { address: strOf(quote, ['address']), symbol: strOf(quote, ['symbol']), name: strOf(quote, ['name']) },
    // priceUsd / priceNative are the BASE token's price (DexScreener's convention).
    priceUsd: numOf(p, ['priceUsd']),
    priceNative: numOf(p, ['priceNative']),
    volumeH24Usd: numOf(volume, ['h24']),
    liquidityUsd: numOf(liquidity, ['usd']),
    marketCapUsd: numOf(p, ['marketCap']),
    fdvUsd: numOf(p, ['fdv']),
    pairCreatedAt: createdAt !== null ? new Date(createdAt).toISOString() : null,
    txnsH24: { buys: numOf(txns, ['buys']), sells: numOf(txns, ['sells']) },
    url: strOf(p, ['url']),
  };
}

/**
 * One token's live USD price on Robinhood Chain, for callers that need a
 * price without the full pools view (agent pay resolves its USD caps
 * from this). Returns null when no live price can be read — no pairs,
 * no price in the pairs, or the upstream call failed — so the caller can
 * fail closed instead of pricing on a guess. Cached 15 s per ctx, the
 * same window as the pools tool. POLYDASH is the known blind spot
 * (DexScreener indexes no pairs for it) and always returns null here.
 */
export async function getTokenUsdPrice(ctx: Ctx, address: string): Promise<number | null> {
  const addr = address.toLowerCase();
  return cached(ctx, `dexscreener:price:${addr}`, 15_000, async () => {
    let out: unknown;
    try {
      out = await fetchJson(`${DEX_API}/tokens/${addr}`);
    } catch {
      return null;
    }
    const hood = arrOf(out, ['pairs'])
      .map((p) => asObj(p))
      .filter((p) => strOf(p, ['chainId']) === HOOD_CHAIN && pairHasToken(p, { kind: 'address', address: addr }))
      .sort((a, b) => (volumeH24(b) ?? -1) - (volumeH24(a) ?? -1));
    return tokenPriceUsd(hood, { kind: 'address', address: addr });
  });
}

// ---------------------------------------------------------------- tool

export async function dexscreenerPools(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const ref = resolveToken(input);
  const limit = optUint(input.limit, 'limit', 5, 1, 10);
  const tokenLabel = ref.kind === 'address' ? ref.address : ref.symbol;
  const cacheKey = ref.kind === 'address' ? `dexscreener:token:${ref.address}` : `dexscreener:search:${ref.symbol}`;

  const url =
    ref.kind === 'address'
      ? `${DEX_API}/tokens/${ref.address}`
      : `${DEX_API}/search?q=${encodeURIComponent(ref.symbol)}`;
  const out = asObj(await cached(ctx, cacheKey, 15_000, () => fetchJson(url)));
  const hood = arrOf(out, ['pairs'])
    .map((p) => asObj(p))
    .filter((p) => strOf(p, ['chainId']) === HOOD_CHAIN && pairHasToken(p, ref))
    // Highest 24h volume first; pairs with no volume reading sort last.
    .sort((a, b) => (volumeH24(b) ?? -1) - (volumeH24(a) ?? -1));

  if (ref.kind === 'symbol') {
    // Unknown symbol: search results are grouped by token address. More
    // than one address sharing the symbol means copycats — refuse to merge
    // their pairs into one list or report one price across them.
    const groups = new Map<string, { name: string; pairs: Obj[] }>();
    for (const p of hood) {
      const addr = matchedTokenAddress(p, ref.symbol);
      if (!addr) continue;
      const g = groups.get(addr) ?? { name: matchedTokenName(p, ref.symbol), pairs: [] };
      g.pairs.push(p);
      groups.set(addr, g);
    }
    if (groups.size > 1) {
      const candidates = [...groups.entries()]
        .map(([address, g]) => ({
          address,
          symbol: ref.symbol,
          name: g.name,
          pairsFound: g.pairs.length,
          topVolumeH24Usd: Math.max(...g.pairs.map((p) => volumeH24(p) ?? 0)),
        }))
        .sort((a, b) => b.topVolumeH24Usd - a.topVolumeH24Usd);
      return {
        ok: true,
        source: 'DexScreener public API (keyless)',
        chain: HOOD_CHAIN,
        chainId: HOOD_CHAIN_ID,
        token: ref.symbol,
        pairs: [],
        pairsFound: 0,
        priceUsd: null,
        totalVolumeH24Usd: 0,
        ambiguous: true,
        candidates,
        coverageNote: `More than one token on Robinhood Chain uses the symbol ${ref.symbol} (${candidates.length} different token addresses found), so no single price or pool list can be reported for it — the pairs would mix different tokens. Retry with the token address (0x…) of the token you mean.`,
      };
    }
    // Exactly one address (or none): fall through — one address returns its
    // pairs normally, none returns the coverage note below.
  }

  const totalVolumeH24Usd = hood.reduce((sum, p) => sum + (volumeH24(p) ?? 0), 0);
  const priceUsd = tokenPriceUsd(hood, ref);
  // Canonical symbols resolve to addresses before this point, so POLYDASH
  // always arrives here as its canonical address.
  const isPolydash = ref.kind === 'address' && ref.address === POLYDASH_TOKEN;

  if (hood.length === 0) {
    // An empty result is a coverage gap, not an error: DexScreener simply
    // does not index this token on Robinhood Chain. POLYDASH is the known
    // case — its pools trade on Uniswap V4 but DexScreener lists none.
    return {
      ok: true,
      source: 'DexScreener public API (keyless)',
      chain: HOOD_CHAIN,
      chainId: HOOD_CHAIN_ID,
      token: tokenLabel,
      pairs: [],
      pairsFound: 0,
      priceUsd: null,
      totalVolumeH24Usd: 0,
      coverageNote: isPolydash
        ? 'DexScreener does not currently index POLYDASH on Robinhood Chain — no pools were found for it there, even though POLYDASH pools trade on Uniswap V4. That is a coverage gap in DexScreener, not an error and not a statement about the token.'
        : `DexScreener does not currently index ${tokenLabel} on Robinhood Chain — no pools were found for it there. That is a coverage gap in DexScreener, not an error: the token may still trade on Robinhood Chain.`,
    };
  }

  return {
    ok: true,
    source: 'DexScreener public API (keyless)',
    chain: HOOD_CHAIN,
    chainId: HOOD_CHAIN_ID,
    token: tokenLabel,
    pairs: hood.slice(0, limit).map((p) => pairView(p)),
    pairsFound: hood.length,
    priceUsd,
    totalVolumeH24Usd,
    note: 'Prices are a reading at one moment — they move constantly. Each pair\'s priceUsd is the base token\'s price; the top-level priceUsd is the requested token\'s price, derived from the highest-volume pool. Only Robinhood Chain pools are returned.',
  };
}
