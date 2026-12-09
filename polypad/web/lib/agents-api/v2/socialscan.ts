/**
 * SocialScan (FomoScan) social-trading tools (v2.7.0) — what traders are
 * saying and doing, from SocialScan API v3.
 *
 * SocialScan maps wallets to the traders who use them (1M+ wallets) and
 * turns Telegram/X posts into queryable calls: asset, direction, entry
 * price, move since the post. It is the social half next to DexScreener's
 * on-chain pools: DexScreener says what the market is doing; SocialScan
 * says who is doing it and whether they actually made money (realized PnL,
 * not paper — the anti-LARP angle).
 *
 * API: REST only (the live WebSocket feed starts at the Growth plan, and
 * MCP tools are request/response anyway). Base https://api.socialscan.sh,
 * Bearer auth. Verified Dec 3, 2026: /v3/calls and /v3/capabilities answer
 * HTTP 401 without a key — the host and the /v3 paths are live; only the
 * key is missing. Docs: docs.socialscan.sh (v3) and docs.fomoscan.sh.
 *
 * ENV-GATED on SOCIALSCAN_API_KEY (free Explore tier: 25,000 credits, no
 * card): the tools return socialscan_not_configured until Jon adds the key.
 * KEYED tools (requiresApiKey in tools.ts): a valid Polypad API key is
 * required first, like the other keyed-service tools — the handler's
 * not_configured answer is only for a valid caller.
 *
 * KEY SCOPE — read this before adding endpoints: the v3 key does NOT open
 * SocialScan's On-Chain Data API (https://data.socialscan.sh/v1 — token
 * prices, candles, holders, positions; that API takes its own key). Only
 * the v3 social endpoints below are used here. Nothing here touches the
 * on-chain API.
 *
 * COPYCAT RULE (same as the DexScreener fix, Dec 3): a symbol is resolved
 * to a canonical address ONLY from config.ts (USDG, POLYDASH, WETH, BOW).
 * An unknown symbol is never resolved through a search — v3 has no token
 * search endpoint, and guessing would mix copycat tickers — so the tool
 * returns an unsupported result telling the caller to use the address.
 *
 * RESPONSE SHAPES — verified Dec 4, 2026 against the published v3
 * OpenAPI spec (https://api.socialscan.sh/v3/openapi.json, generated from
 * the running service) + the docs (docs.socialscan.sh/v3/concepts/objects,
 * /v3/guides/calls, /v3/guides/posts). Every v3 answer is an envelope:
 * { kind, id, canonical, sources }. The views read the nested canonical
 * fields FIRST and keep the old flat aliases as fallbacks:
 * - GET /v3/calls -> CallCollection { items: QuotedCallPostEnvelope[] }.
 *   Each item is a post envelope + canonical.analyzedAt +
 *   canonical.calls[]: { token: { id, symbol } | null, symbol, asset,
 *   action (buy|sell), sentiment, confidence, market, side, leverage,
 *   entry: Amount | null, targets[]: Amount, stop: Amount | null,
 *   price: Amount | null, priceAt, priceKind, priceNow: Amount | null,
 *   priceNowAt, changePct (number|null), outcome }. Post fields live at
 *   canonical.{platform, market, url, author: { trader, handle, name,
 *   avatarUrl }, token: { id, symbol, name, imageUrl }, body, postedAt}.
 *   Per-platform outcome multiples live at
 *   sources.<platform>.callPerformance.{priceAtCall, multiple}.
 * - GET /v3/tokens/{network}/{address}/posts -> PostCollection
 *   { items: PostEnvelope[] } — same canonical block, no calls; the
 *   position (if any) is canonical.position { side (long|short),
 *   entryPrice: Amount, pnl: { percent } }.
 * - GET /v3/tokens/{network}/{address}/traders ->
 *   TokenTradersDocument { token, window, sort, from, to, items[] } with
 *   items[]: { rank, trader: TraderEnvelope, realized: Amount,
 *   unpricedProceeds, buyVolume, sellVolume, volume: Amount, buys,
 *   sells, trades }. Trader identity is
 *   trader.canonical.display.{handle, name, avatarUrl}; there is NO
 *   pnl.{24h,7d,30d} and NO winRate on this endpoint — realized is the
 *   PnL for the requested window. Amounts are { value: string (integer
 *   base units), decimals, currency, priceAsOf } — value / 10^decimals.
 * - GET /v3/traders/{id}/pnl and /v3/wallets/{family}/{address}/pnl ->
 *   PnlDocument { trader, status (ready|pending), retryAfterSeconds,
 *   wallets, windows: { '24h'|'7d'|'30d'|'all': { realized, unrealized,
 *   total, volume, ...: Amount } }, unrealized, asOf, stale }. No trade
 *   counts, no win rate.
 * - GET /v3/wallets/{family}/{address} -> WalletEnvelope { kind, id,
 *   canonical: { family, address, labels[]: { label, platform },
 *   owners[]: { trader, tier, links[] } } }. Owners carry NO handle —
 *   the handle comes from GET /v3/traders/{traderId}
 *   (canonical.display.handle), fetched best-effort for the first owner.
 * - GET /v3/trades -> TradeCollection { items: TradeEnvelope[] } with
 *   canonical.{market, network, txHash, executedAt, wallet, side, token,
 *   quantity: Amount, quoteToken, quoteQuantity: Amount, platform,
 *   verification, owner: { trader, handle, tier } | null }.
 * Live end-to-end verification of these views is still pending a caller
 * Pro key (the MCP tools refuse free-tier callers before the handler, and
 * no pp_live_ key is stored anywhere — see the Dec 4 task notes). The
 * fixtures in socialscan.test.ts now use these real nested shapes.
 */
import { isAddress } from 'viem';
import { ApiError, cached, optUint, type Ctx } from './core';
import { ADDR } from './config';

const SOCIALSCAN_API = 'https://api.socialscan.sh';
const UA = 'Polypad/2.5 (+https://polypad.family)';
const FETCH_TIMEOUT_MS = 8_000;

/**
 * Canonical symbol -> address for the Hood tokens this platform knows by
 * name. Addresses come from config.ts (ADDR) — nothing here is invented.
 * A known symbol resolves to its canonical address and uses the address
 * endpoints, never a search, because search cannot tell copycat tickers
 * apart.
 */
const CANONICAL_SYMBOLS: Record<string, string> = {
  USDG: ADDR.usdg.toLowerCase(),
  POLYDASH: ADDR.polydashToken.toLowerCase(),
  WETH: ADDR.weth.toLowerCase(),
  BOW: ADDR.bowToken.toLowerCase(),
};

/** Network slugs SocialScan serves, per its API page (Robinhood Chain included). */
const NETWORKS = ['robinhood', 'solana', 'ethereum', 'base', 'bsc', 'monad', 'arc', 'hyperliquid'] as const;

/** One error code for every upstream failure, naming the source. */
function unavailable(detail?: string): ApiError {
  return new ApiError(
    503,
    'socialscan_unavailable',
    detail ?? 'SocialScan did not answer, or answered in a format this server could not read. Try again shortly.',
  );
}

export function socialscanConfigured(): boolean {
  return typeof process.env.SOCIALSCAN_API_KEY === 'string' && process.env.SOCIALSCAN_API_KEY !== '';
}

function requireConfigured(): string {
  if (!socialscanConfigured()) {
    throw new ApiError(
      503,
      'socialscan_not_configured',
      'Social trading is not configured yet — Polypad needs a SocialScan API key (free Explore tier, 25,000 credits, no card). Until Jon adds SOCIALSCAN_API_KEY, this tool cannot query SocialScan.',
    );
  }
  return process.env.SOCIALSCAN_API_KEY as string;
}

type FetchResult = { status: number; body: unknown };

async function fetchRaw(path: string, key: string): Promise<FetchResult> {
  let res: Response;
  try {
    res = await fetch(`${SOCIALSCAN_API}${path}`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: 'application/json', authorization: `Bearer ${key}`, 'user-agent': UA },
    });
  } catch {
    throw unavailable();
  }
  const text = await res.text();
  if (res.status === 401 || res.status === 403) {
    // The server's own key was refused — say so plainly (no key material
    // in the message) so the fix is obvious: check SOCIALSCAN_API_KEY.
    throw unavailable('SocialScan refused the server\'s API key (HTTP 401/403). The key may be missing, revoked, or for the wrong SocialScan product — the v3 key does not open the On-Chain Data API, and vice versa.');
  }
  if (res.status === 429) {
    throw unavailable('SocialScan rate-limited the request (HTTP 429). The free Explore tier has a small credit balance — try again shortly.');
  }
  let body: unknown = null;
  if (text !== '') {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      throw unavailable();
    }
  }
  return { status: res.status, body };
}

/** GET that treats 404 as "not found" (null) instead of an upstream failure — a lookup miss is a normal outcome, not an error. */
async function fetchJson(path: string, key: string): Promise<unknown> {
  const { status, body } = await fetchRaw(path, key);
  if (status === 404) return null;
  if (!body || (typeof body === 'object' && 'error' in (body as Record<string, unknown>) && status >= 400)) {
    throw unavailable(`SocialScan answered HTTP ${status}. Try again shortly.`);
  }
  if (status >= 400) throw unavailable(`SocialScan answered HTTP ${status}. Try again shortly.`);
  return body;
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

/** v3 Amount: { value: string (integer base units), decimals, currency, priceAsOf } — value ÷ 10^decimals. */
function amountOf(v: unknown): number | null {
  const o = asObj(v);
  if (typeof o.value !== 'string' || o.value === '') return null;
  const decimals = typeof o.decimals === 'number' && Number.isFinite(o.decimals) ? (o.decimals as number) : 0;
  const n = Number(o.value) / 10 ** decimals;
  return Number.isFinite(n) ? n : null;
}

/** Amount as USD, or null when the amount is in another currency (a tok_ id) — never present a token quantity as dollars. */
function amountUsdOf(v: unknown): number | null {
  const o = asObj(v);
  if (typeof o.currency === 'string' && o.currency !== 'USD') return null;
  return amountOf(v);
}

/** The v3 envelope's canonical block — the one shape every object shares. */
function canonicalOf(item: Obj): Obj {
  return asObj(item.canonical);
}

/** canonical.author: { trader (tdr_ id), handle, name, avatarUrl } | null. */
function authorOf(item: Obj): Obj {
  return asObj(canonicalOf(item).author);
}

/** First (primary) call of a calls post, or {} when the post carries none. */
function firstCall(item: Obj): Obj {
  const calls = canonicalOf(item).calls;
  return Array.isArray(calls) && calls.length > 0 ? asObj(calls[0]) : {};
}

function reqStr(input: Record<string, unknown>, field: string, what: string): string {
  const v = typeof input[field] === 'string' ? (input[field] as string).trim() : '';
  if (!v) throw new ApiError(400, 'invalid_params', `${field} is required: ${what}.`, { field });
  return v;
}

function optNetwork(input: Record<string, unknown>): string {
  const v = typeof input.network === 'string' ? input.network.trim().toLowerCase() : '';
  if (v === '') return 'robinhood';
  if (!(NETWORKS as readonly string[]).includes(v)) {
    throw new ApiError(400, 'invalid_params', `network must be one of ${NETWORKS.join(', ')}.`, { field: 'network' });
  }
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
  // Known symbol: resolve to the canonical address. An unknown symbol is
  // never searched — v3 has no token search, and a search could not tell
  // copycat tickers apart anyway.
  const canonical = CANONICAL_SYMBOLS[symbol];
  if (canonical) return { kind: 'address', address: canonical };
  return { kind: 'symbol', symbol };
}

function unsupportedSymbol(symbol: string, what: string): Record<string, unknown> {
  return {
    ok: true,
    source: 'SocialScan API v3 (socialscan.sh)',
    token: symbol,
    unsupported: true,
    coverageNote: `${symbol} is not one of the tokens Polypad resolves by symbol (USDG, POLYDASH, WETH, BOW), and SocialScan v3 has no token search to resolve it safely — a symbol lookup could mix copycat tickers sharing the name. Retry with the token address (0x…) to ${what}.`,
  };
}

/**
 * One row per calls post (QuotedCallPostEnvelope), keyed on its FIRST
 * call — a post can carry several calls, so the full parsed calls array
 * rides along in `calls` and `callCount` says how many. Nested v3 paths
 * first (canonical.author / canonical.calls[]), flat aliases as fallback.
 */
function callView(c: Obj): Record<string, unknown> {
  const canonical = canonicalOf(c);
  const author = authorOf(c);
  const call = firstCall(c);
  const callToken = asObj(call.token);
  const postToken = asObj(canonical.token);
  const position = asObj(canonical.position);
  const positionPnl = asObj(position.pnl);
  const callsRaw = Array.isArray(canonical.calls) ? (canonical.calls as unknown[]) : [];
  const parsedCalls = callsRaw.map((raw) => {
    const k = asObj(raw);
    const kt = asObj(k.token);
    return {
      asset: strOf(kt, ['symbol']) || strOf(k, ['symbol', 'asset']),
      tokenId: strOf(kt, ['id']),
      action: strOf(k, ['action', 'side']),
      sentiment: strOf(k, ['sentiment']),
      confidence: numOf(k, ['confidence']),
      market: strOf(k, ['market']),
      side: strOf(k, ['side']),
      leverage: numOf(k, ['leverage']),
      entryPrice: amountOf(k.entry) ?? amountOf(k.price),
      priceAtCall: amountOf(k.price),
      priceNow: amountOf(k.priceNow),
      changePct: numOf(k, ['changePct']),
      outcome: strOf(k, ['outcome', 'status']),
      targets: (Array.isArray(k.targets) ? (k.targets as unknown[]) : []).map(amountOf).filter((n) => n !== null),
      stop: amountOf(k.stop),
    };
  });
  return {
    trader: strOf(author, ['name', 'handle']) || strOf(c, ['trader', 'handle', 'traderHandle', 'author', 'userHandle']),
    traderId: strOf(author, ['trader']) || strOf(c, ['traderId', 'userId']),
    handle: strOf(author, ['handle']) || strOf(c, ['handle', 'traderHandle', 'userHandle']),
    platform: strOf(canonical, ['platform']) || strOf(c, ['platform', 'source']),
    asset:
      strOf(callToken, ['symbol']) ||
      strOf(call, ['symbol', 'asset']) ||
      strOf(postToken, ['symbol']) ||
      strOf(c, ['asset', 'symbol', 'token', 'tokenSymbol']),
    tokenId: strOf(callToken, ['id']) || strOf(postToken, ['id']),
    tokenAddress: strOf(c, ['tokenAddress', 'address', 'token']),
    direction:
      strOf(call, ['action', 'side']) ||
      strOf(position, ['side']) ||
      strOf(c, ['direction', 'position', 'side']),
    sentiment: strOf(call, ['sentiment']),
    entryPrice: amountOf(call.entry) ?? amountOf(call.price) ?? amountOf(position.entryPrice) ?? numOf(c, ['entryPrice', 'entry', 'price']),
    priceAtCall: amountOf(call.price) ?? numOf(c, ['priceAtCall', 'callPrice']),
    priceNow: amountOf(call.priceNow),
    moveSincePct: numOf(call, ['changePct']) ?? numOf(positionPnl, ['percent']) ?? numOf(c, ['moveSince', 'moveSincePct', 'changeSince', 'pnlPct']),
    postedAt: strOf(canonical, ['postedAt']) || strOf(c, ['postedAt', 'createdAt', 'timestamp', 'time']),
    analyzedAt: strOf(canonical, ['analyzedAt']),
    text: (strOf(canonical, ['body']) || strOf(c, ['text', 'content', 'summary'])).slice(0, 500),
    url: strOf(canonical, ['url']) || strOf(c, ['url', 'postUrl', 'link']),
    callCount: parsedCalls.length,
    calls: parsedCalls,
  };
}

/** One post about a token (PostEnvelope): same canonical block as a call post, minus the calls array. */
function postView(p: Obj): Record<string, unknown> {
  const canonical = canonicalOf(p);
  const author = authorOf(p);
  const token = asObj(canonical.token);
  const position = asObj(canonical.position);
  const positionPnl = asObj(position.pnl);
  return {
    trader: strOf(author, ['name', 'handle']) || strOf(p, ['trader', 'handle', 'traderHandle', 'author', 'userHandle']),
    traderId: strOf(author, ['trader']) || strOf(p, ['traderId', 'userId']),
    handle: strOf(author, ['handle']) || strOf(p, ['handle', 'traderHandle', 'userHandle']),
    platform: strOf(canonical, ['platform']) || strOf(p, ['platform', 'source']),
    text: (strOf(canonical, ['body']) || strOf(p, ['text', 'content', 'summary'])).slice(0, 500),
    asset: strOf(token, ['symbol']) || strOf(p, ['asset', 'symbol', 'token', 'tokenSymbol']),
    tokenId: strOf(token, ['id']),
    direction: strOf(position, ['side']) || strOf(p, ['direction', 'position', 'side']),
    entryPrice: amountOf(position.entryPrice) ?? numOf(p, ['entryPrice', 'entry', 'price']),
    moveSincePct: numOf(positionPnl, ['percent']) ?? numOf(p, ['moveSince', 'moveSincePct', 'changeSince', 'pnlPct']),
    postedAt: strOf(canonical, ['postedAt']) || strOf(p, ['postedAt', 'createdAt', 'timestamp', 'time']),
    url: strOf(canonical, ['url']) || strOf(p, ['url', 'postUrl', 'link']),
    market: strOf(canonical, ['market']),
    likeCount: numOf(canonical, ['likeCount']),
  };
}

/**
 * One top trader of a token (TokenTradersDocument items[]).
 * Identity is trader.canonical.display.{handle, name}; PnL is the
 * window's realized Amount — there is NO pnl.{24h,7d,30d} and NO winRate
 * on this endpoint. `window` (default 24h) decides which pnlUsd* slot
 * the realized figure lands in; the others stay null rather than
 * repeating a 24h figure as a 7d one.
 */
function traderView(t: Obj, window = '24h'): Record<string, unknown> {
  const trader = asObj(t.trader);
  const display = asObj(asObj(trader.canonical).display);
  const realized = amountOf(t.realized) ?? numOf(asObj(t.pnl), ['24h', 'pnl24h', 'day', 'daily']);
  const flatPnl = asObj(t.pnl ?? t.statistics ?? t.stats);
  return {
    rank: numOf(t, ['rank']),
    traderId: strOf(trader, ['id']) || strOf(t, ['id', 'traderId', 'userId']),
    handle: strOf(display, ['handle']) || strOf(t, ['handle', 'userHandle', 'displayName', 'name']),
    name: strOf(display, ['name']) || strOf(t, ['name', 'displayName']),
    walletAvailable: asObj(trader.canonical).walletAvailable === true,
    realizedUsd: realized,
    pnlUsd24h: window === '24h' ? realized : (numOf(flatPnl, ['24h', 'pnl24h', 'day', 'daily']) ?? null),
    pnlUsd7d: window === '7d' ? realized : (numOf(flatPnl, ['7d', 'pnl7d', 'week', 'weekly']) ?? null),
    pnlUsd30d: window === '30d' ? realized : (numOf(flatPnl, ['30d', 'pnl30d', 'month', 'monthly']) ?? null),
    pnlUsd: realized ?? numOf(t, ['pnlUsd', 'pnl', 'realizedPnl', 'totalPnl']),
    volumeUsd: amountOf(t.volume),
    buyVolumeUsd: amountOf(t.buyVolume),
    sellVolumeUsd: amountOf(t.sellVolume),
    buys: numOf(t, ['buys']),
    sells: numOf(t, ['sells']),
    trades: numOf(t, ['trades', 'tradeCount', 'totalTrades']),
    winRate: numOf(t, ['winRate', 'winrate']),
    wallets: arrOf(t, ['wallets']).map((w) => strOf(asObj(w), ['address', 'walletAddress'])).filter(Boolean),
  };
}

/**
 * One mapped-trader trade (TradeEnvelope): everything lives under
 * canonical, including the owner — canonical.owner.{trader, handle, tier}.
 * quantity/quoteQuantity are Amounts; price is quote-per-token when both
 * are present; amountUsd only when the quote amount is actually USD.
 */
function tradeView(t: Obj): Record<string, unknown> {
  const canonical = canonicalOf(t);
  const owner = asObj(canonical.owner);
  const quantity = amountOf(canonical.quantity);
  const quoteQuantity = amountOf(canonical.quoteQuantity);
  const price =
    quantity !== null && quoteQuantity !== null && quantity !== 0
      ? quoteQuantity / quantity
      : numOf(t, ['price', 'priceUsd']);
  return {
    trader: strOf(owner, ['handle']) || strOf(t, ['trader', 'handle', 'traderHandle', 'author', 'userHandle']),
    traderId: strOf(owner, ['trader']) || strOf(t, ['traderId', 'userId']),
    handle: strOf(owner, ['handle']) || strOf(t, ['handle', 'traderHandle', 'userHandle']),
    tier: strOf(owner, ['tier']),
    side: strOf(canonical, ['side']) || strOf(t, ['side', 'direction', 'action']),
    market: strOf(canonical, ['market']),
    network: strOf(canonical, ['network']),
    asset: strOf(t, ['asset', 'symbol', 'token', 'tokenSymbol']),
    token: strOf(canonical, ['token']),
    tokenAddress: strOf(t, ['tokenAddress', 'address', 'token']),
    quantity,
    quoteToken: strOf(canonical, ['quoteToken']),
    quoteQuantity,
    amountUsd: amountUsdOf(canonical.quoteQuantity) ?? numOf(t, ['amountUsd', 'usdValue', 'valueUsd', 'notionalUsd']),
    price,
    at: strOf(canonical, ['executedAt']) || strOf(t, ['at', 'timestamp', 'createdAt', 'time']),
    txHash: strOf(canonical, ['txHash']) || strOf(t, ['txHash', 'hash', 'signature']),
    verification: strOf(canonical, ['verification']),
  };
}

/** Shared PnlDocument reader: windows carry realized/total/volume as Amounts; status pending means every value is null. */
function pnlWindows(doc: Obj): Record<string, unknown> {
  const windows = asObj(doc.windows);
  const read = (key: string, field: string): number | null => amountOf(asObj(windows[key])[field]);
  return {
    pnlStatus: strOf(doc, ['status']) || null,
    retryAfterSeconds: numOf(doc, ['retryAfterSeconds']),
    pnlAsOf: strOf(doc, ['asOf']) || null,
    pnlStale: doc.stale === true,
    pnlUsd24h: read('24h', 'realized'),
    pnlUsd7d: read('7d', 'realized'),
    pnlUsd30d: read('30d', 'realized'),
    totalPnlUsd24h: read('24h', 'total'),
    totalPnlUsd7d: read('7d', 'total'),
    totalPnlUsd30d: read('30d', 'total'),
    unrealizedPnlUsd: amountOf(doc.unrealized),
    volumeUsd24h: read('24h', 'volume'),
  };
}

/** WalletEnvelope reader: family/address/labels/owners all live under canonical. */
function walletEnvelopeView(w: Obj): Record<string, unknown> {
  const canonical = canonicalOf(w);
  const labels = (Array.isArray(canonical.labels) ? (canonical.labels as unknown[]) : [])
    .map((l) => strOf(asObj(l), ['label']))
    .filter(Boolean);
  const owners = (Array.isArray(canonical.owners) ? (canonical.owners as unknown[]) : []).map((o) => {
    const oo = asObj(o);
    return { traderId: strOf(oo, ['trader']), tier: strOf(oo, ['tier']) };
  });
  return {
    family: strOf(canonical, ['family']) || strOf(w, ['family', 'chain']),
    address: strOf(canonical, ['address']) || strOf(w, ['address', 'walletAddress']),
    labels,
    label: labels[0] ?? strOf(w, ['label', 'tag']),
    verified: owners.length > 0 || w.verified === true,
    owners,
  };
}

// ---------------------------------------------------------------- tools

export async function socialCalls(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const limit = optUint(input.limit, 'limit', 10, 1, 50);
  const key = requireConfigured();
  const out = asObj(
    await cached(ctx, `socialscan:calls:${limit}`, 60_000, () => fetchJson('/v3/calls', key)),
  );
  const calls = arrOf(out, ['items', 'calls', 'results']).map((c) => asObj(c));
  return {
    ok: true,
    source: 'SocialScan API v3 (socialscan.sh) — live calls from Telegram and X posts.',
    showing: Math.min(calls.length, limit),
    calls: calls.slice(0, limit).map(callView),
    reading: 'A call is a post naming a token with a direction — it is a trader\'s public claim, not a fact about the token. The move-since figure is the price change since the post, not a return you would have made.',
  };
}

export async function socialTokenTraders(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const ref = resolveToken(input);
  const network = optNetwork(input);
  const limit = optUint(input.limit, 'limit', 10, 1, 50);
  if (ref.kind === 'symbol') return unsupportedSymbol(ref.symbol, 'see its posts and top traders');
  const key = requireConfigured();
  const address = ref.address;
  const [postsRaw, tradersRaw] = await Promise.all([
    cached(ctx, `socialscan:token-posts:${network}:${address}:${limit}`, 60_000, () =>
      fetchJson(`/v3/tokens/${network}/${address}/posts`, key),
    ),
    cached(ctx, `socialscan:token-traders:${network}:${address}:${limit}`, 60_000, () =>
      fetchJson(`/v3/tokens/${network}/${address}/traders`, key),
    ),
  ]);
  const posts = arrOf(postsRaw, ['items', 'posts', 'results']).map((p) => asObj(p));
  const traders = arrOf(tradersRaw, ['items', 'traders', 'results']).map((t) => asObj(t));
  // The document echoes the window its realized figures cover (default
  // 24h) — pass it through so traderView lands realized in the right slot.
  const window = strOf(asObj(tradersRaw), ['window']) || '24h';
  return {
    ok: true,
    source: 'SocialScan API v3 (socialscan.sh) — posts about this token and who made the most on it.',
    chain: network,
    token: address,
    window,
    showingPosts: Math.min(posts.length, limit),
    posts: posts.slice(0, limit).map(postView),
    topTraders: traders.slice(0, limit).map((t) => traderView(t, window)),
    reading: 'Top traders are ranked by realized PnL on this token in the window above — what they actually made, not paper gains. Posts are claims; check the move-since figure against the entry price before trusting a call.',
  };
}

export async function socialTraderPnl(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const handle = reqStr(input, 'handle', 'a trader handle (e.g. the X or Telegram handle, without @).');
  const key = requireConfigured();
  const lookup = await cached(ctx, `socialscan:lookup:${handle.toLowerCase()}`, 60_000, () =>
    fetchJson(`/v3/traders/lookup?handle=${encodeURIComponent(handle.replace(/^@/, ''))}`, key),
  );
  if (lookup === null) {
    return {
      ok: true,
      source: 'SocialScan API v3 (socialscan.sh)',
      handle,
      found: false,
      note: `No trader matched the handle "${handle}" — SocialScan has no verified record for it. Check the spelling, or use the wallet address with polypad_social_wallet_owner instead.`,
    };
  }
  const items = arrOf(lookup, ['items', 'traders', 'results']).map((t) => asObj(t));
  if (items.length === 0) {
    return {
      ok: true,
      source: 'SocialScan API v3 (socialscan.sh)',
      handle,
      found: false,
      note: `No trader matched the handle "${handle}" — SocialScan has no verified record for it. Check the spelling, or use the wallet address with polypad_social_wallet_owner instead.`,
    };
  }
  const trader = items[0] as Obj;
  const traderId = strOf(trader, ['id', 'traderId', 'userId']);
  if (traderId === '') {
    return {
      ok: true,
      source: 'SocialScan API v3 (socialscan.sh)',
      handle,
      found: false,
      note: `SocialScan matched the handle "${handle}" but returned no trader id to look up further. Try again shortly.`,
    };
  }
  const [pnlRaw, walletsRaw] = await Promise.all([
    cached(ctx, `socialscan:trader-pnl:${traderId}`, 60_000, () => fetchJson(`/v3/traders/${traderId}/pnl`, key)),
    cached(ctx, `socialscan:trader-wallets:${traderId}`, 60_000, () => fetchJson(`/v3/traders/${traderId}/wallets`, key)),
  ]);
  const pnl = asObj(pnlRaw);
  const wallets = arrOf(walletsRaw, ['items', 'wallets', 'results']).map((w) => walletEnvelopeView(asObj(w)));
  const canonical = asObj(trader.canonical);
  const display = asObj(canonical.display);
  const windows = pnlWindows(pnl);
  return {
    ok: true,
    source: 'SocialScan API v3 (socialscan.sh) — verified wallet links and realized PnL.',
    found: true,
    traderId,
    handle: strOf(display, ['handle']) || strOf(trader, ['handle', 'userHandle', 'displayName']) || handle,
    wallets,
    pnl: {
      ...windows,
      realizedPnlUsd: windows.pnlUsd24h,
      trades: null,
      winRate: null,
    },
    ...(windows.pnlStatus === 'pending'
      ? { note: `SocialScan is still computing this trader's PnL — the figures are null until then. Retry after ${windows.retryAfterSeconds ?? 60} seconds.` }
      : {}),
    reading: 'PnL here is realized — what the trader actually banked, not the paper value of what they hold. A short window can be one lucky trade; the 30-day figure is the honest one. Trade counts and win rate are not in SocialScan\'s PnL answer, so they are null rather than guessed.',
  };
}

export async function socialWalletOwner(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const raw = reqStr(input, 'address', 'a wallet address (0x… for EVM, base58 for Solana).');
  let family = typeof input.family === 'string' ? input.family.trim().toLowerCase() : '';
  if (raw.startsWith('0x')) {
    if (!isAddress(raw, { strict: false })) {
      throw new ApiError(400, 'invalid_params', `"${raw}" is not a valid wallet address.`, { field: 'address' });
    }
    if (family === '') family = 'evm';
  } else {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(raw)) {
      throw new ApiError(400, 'invalid_params', `"${raw}" is not a wallet address this tool can look up. Use a 0x EVM address or a Solana address.`, { field: 'address' });
    }
    if (family === '') family = 'solana';
  }
  if (family !== 'evm' && family !== 'solana') {
    throw new ApiError(400, 'invalid_params', 'family must be "evm" or "solana".', { field: 'family' });
  }
  const key = requireConfigured();
  const address = raw.toLowerCase();
  const [ownerRaw, pnlRaw] = await Promise.all([
    cached(ctx, `socialscan:wallet:${family}:${address}`, 60_000, () => fetchJson(`/v3/wallets/${family}/${address}`, key)),
    cached(ctx, `socialscan:wallet-pnl:${family}:${address}`, 60_000, () => fetchJson(`/v3/wallets/${family}/${address}/pnl`, key)),
  ]);
  if (ownerRaw === null) {
    return {
      ok: true,
      source: 'SocialScan API v3 (socialscan.sh)',
      family,
      address,
      found: false,
      note: 'No trader is verified for this wallet — SocialScan has no wallet-to-trader match for it. That does not mean the wallet is inactive, only that its owner is not a mapped trader.',
    };
  }
  const envelope = walletEnvelopeView(asObj(ownerRaw));
  const pnl = asObj(pnlRaw);
  const windows = pnlWindows(pnl);
  const owners = envelope.owners as { traderId: string; tier: string }[];
  const firstOwner = owners[0];
  const traderId = firstOwner?.traderId ?? '';
  const tier = firstOwner?.tier ?? '';
  // The wallet envelope names owners by trader id only — no handle. The
  // handle comes from the trader record (canonical.display.handle), one
  // best-effort lookup for the first owner; a miss leaves handle null and
  // the trader id + tier still answer the question.
  let handle: string | null = null;
  if (traderId !== '') {
    try {
      const traderRaw = await cached(ctx, `socialscan:trader:${traderId}`, 60_000, () =>
        fetchJson(`/v3/traders/${traderId}`, key),
      );
      const display = asObj(asObj(asObj(traderRaw).canonical).display);
      handle = strOf(display, ['handle']) || null;
    } catch {
      handle = null;
    }
  }
  return {
    ok: true,
    source: 'SocialScan API v3 (socialscan.sh) — who is behind this wallet, and what it made.',
    found: true,
    family,
    address,
    traderId,
    tier,
    handle,
    owners,
    labels: envelope.labels,
    pnl: {
      ...windows,
      realizedPnlUsd: windows.pnlUsd24h,
      trades: null,
      winRate: null,
    },
    reading: 'A verified wallet-to-trader match is SocialScan\'s core claim — the wallet really belongs to that trader. PnL is realized, not paper. Trade counts and win rate are not in SocialScan\'s PnL answer, so they are null rather than guessed.',
  };
}

export async function socialTrades(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const limit = optUint(input.limit, 'limit', 10, 1, 50);
  const key = requireConfigured();
  const out = asObj(
    await cached(ctx, `socialscan:trades:${limit}`, 60_000, () => fetchJson('/v3/trades', key)),
  );
  const trades = arrOf(out, ['items', 'trades', 'results']).map((t) => asObj(t));
  return {
    ok: true,
    source: 'SocialScan API v3 (socialscan.sh) — what the traders SocialScan maps are buying and selling.',
    showing: Math.min(trades.length, limit),
    trades: trades.slice(0, limit).map(tradeView),
    reading: 'These are trades by mapped traders — wallets SocialScan verified as belonging to a trader. A single trade is noise; a cluster of traders buying the same token is the signal.',
  };
}
