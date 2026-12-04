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
 * RESPONSE SHAPE CAVEAT: the shapes below follow the docs (v3 overview
 * table + the API page's worked examples: items[] with kind/id/canonical,
 * posts carrying asset/direction/entry/move-since, PnL by 24h/7d/30d) and
 * the fixtures in socialscan.test.ts. They are NOT yet verified against a
 * live key — live verification is pending SOCIALSCAN_API_KEY. If the live
 * shape differs, the views come back sparse (nulls) rather than wrong.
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

// ---- TEMPORARY DEBUG (Dec 3, 2026 — remove before the Production deploy) ----
// debugRaw support: when a handler receives input.debugRaw === true it
// bypasses the view and returns the raw upstream status + pruned body, so
// the real payload shapes can be captured from a Preview deployment (the
// published docs carry no response schemas). fetchDebug never throws on
// HTTP status — the status IS the finding: a 401 on an endpoint is a tier
// gate, not a code bug. Nothing here prints or stores the API key.
async function fetchDebug(path: string, key: string): Promise<{ status: number; body: unknown }> {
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
  let body: unknown = null;
  if (text !== '') {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = text.slice(0, 500);
    }
  }
  return { status: res.status, body };
}

/** Shape-preserving prune: arrays sliced to 2 items, long strings cut to 200 chars. Keys and nesting survive; bulk does not. */
function prune(v: unknown): unknown {
  if (Array.isArray(v)) return v.slice(0, 2).map(prune);
  if (v !== null && typeof v === 'object') {
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Obj)) o[k] = prune(val);
    return o;
  }
  if (typeof v === 'string') return v.length > 200 ? `${v.slice(0, 200)}…` : v;
  return v;
}

function debugOut(calls: { path: string; status: number; body: unknown }[]): Record<string, unknown> {
  return {
    ok: true,
    debug: true,
    source: 'SocialScan API v3 (socialscan.sh) — RAW upstream payload, pruned to 2 items per array.',
    calls: calls.map((c) => ({ path: c.path, upstreamStatus: c.status, raw: prune(c.body) })),
  };
}
// ---- END TEMPORARY DEBUG ----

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

function callView(c: Obj): Record<string, unknown> {
  return {
    trader: strOf(c, ['trader', 'handle', 'traderHandle', 'author', 'userHandle']),
    platform: strOf(c, ['platform', 'source']),
    asset: strOf(c, ['asset', 'symbol', 'token', 'tokenSymbol']),
    tokenAddress: strOf(c, ['tokenAddress', 'address', 'token']),
    direction: strOf(c, ['direction', 'position', 'side']),
    entryPrice: numOf(c, ['entryPrice', 'entry', 'price']),
    priceAtCall: numOf(c, ['priceAtCall', 'callPrice']),
    moveSincePct: numOf(c, ['moveSince', 'moveSincePct', 'changeSince', 'pnlPct']),
    postedAt: strOf(c, ['postedAt', 'createdAt', 'timestamp', 'time']),
    text: strOf(c, ['text', 'content', 'summary']).slice(0, 500),
    url: strOf(c, ['url', 'postUrl', 'link']),
  };
}

function postView(p: Obj): Record<string, unknown> {
  return {
    trader: strOf(p, ['trader', 'handle', 'traderHandle', 'author', 'userHandle']),
    platform: strOf(p, ['platform', 'source']),
    text: strOf(p, ['text', 'content', 'summary']).slice(0, 500),
    asset: strOf(p, ['asset', 'symbol', 'token', 'tokenSymbol']),
    direction: strOf(p, ['direction', 'position', 'side']),
    entryPrice: numOf(p, ['entryPrice', 'entry', 'price']),
    moveSincePct: numOf(p, ['moveSince', 'moveSincePct', 'changeSince', 'pnlPct']),
    postedAt: strOf(p, ['postedAt', 'createdAt', 'timestamp', 'time']),
    url: strOf(p, ['url', 'postUrl', 'link']),
  };
}

function traderView(t: Obj): Record<string, unknown> {
  const pnl = asObj(t.pnl ?? t.statistics ?? t.stats);
  return {
    traderId: strOf(t, ['id', 'traderId', 'userId']),
    handle: strOf(t, ['handle', 'userHandle', 'displayName', 'name']),
    pnlUsd24h: numOf(pnl, ['24h', 'pnl24h', 'day', 'daily']),
    pnlUsd7d: numOf(pnl, ['7d', 'pnl7d', 'week', 'weekly']),
    pnlUsd30d: numOf(pnl, ['30d', 'pnl30d', 'month', 'monthly']),
    pnlUsd: numOf(t, ['pnlUsd', 'pnl', 'realizedPnl', 'totalPnl']),
    trades: numOf(t, ['trades', 'tradeCount', 'totalTrades']),
    winRate: numOf(t, ['winRate', 'winrate']),
    wallets: arrOf(t, ['wallets']).map((w) => strOf(asObj(w), ['address', 'walletAddress'])).filter(Boolean),
  };
}

function tradeView(t: Obj): Record<string, unknown> {
  return {
    trader: strOf(t, ['trader', 'handle', 'traderHandle', 'author', 'userHandle']),
    side: strOf(t, ['side', 'direction', 'action']),
    asset: strOf(t, ['asset', 'symbol', 'token', 'tokenSymbol']),
    tokenAddress: strOf(t, ['tokenAddress', 'address', 'token']),
    amountUsd: numOf(t, ['amountUsd', 'usdValue', 'valueUsd', 'notionalUsd']),
    price: numOf(t, ['price', 'priceUsd']),
    at: strOf(t, ['at', 'timestamp', 'createdAt', 'time']),
    txHash: strOf(t, ['txHash', 'hash', 'signature']),
  };
}

// ---------------------------------------------------------------- tools

export async function socialCalls(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const limit = optUint(input.limit, 'limit', 10, 1, 50);
  const key = requireConfigured();
  if (input.debugRaw === true) {
    // TEMPORARY DEBUG — remove before the Production deploy.
    const calls = await fetchDebug('/v3/calls', key);
    const caps = await fetchDebug('/v3/capabilities', key);
    return debugOut([
      { path: '/v3/calls', status: calls.status, body: calls.body },
      { path: '/v3/capabilities', status: caps.status, body: caps.body },
    ]);
  }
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
  if (input.debugRaw === true) {
    // TEMPORARY DEBUG — remove before the Production deploy.
    const posts = await fetchDebug(`/v3/tokens/${network}/${address}/posts`, key);
    const traders = await fetchDebug(`/v3/tokens/${network}/${address}/traders`, key);
    return debugOut([
      { path: `/v3/tokens/${network}/${address}/posts`, status: posts.status, body: posts.body },
      { path: `/v3/tokens/${network}/${address}/traders`, status: traders.status, body: traders.body },
    ]);
  }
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
  return {
    ok: true,
    source: 'SocialScan API v3 (socialscan.sh) — posts about this token and who made the most on it.',
    chain: network,
    token: address,
    showingPosts: Math.min(posts.length, limit),
    posts: posts.slice(0, limit).map(postView),
    topTraders: traders.slice(0, limit).map(traderView),
    reading: 'Top traders are ranked by realized PnL on this token — what they actually made, not paper gains. Posts are claims; check the move-since figure against the entry price before trusting a call.',
  };
}

export async function socialTraderPnl(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const handle = reqStr(input, 'handle', 'a trader handle (e.g. the X or Telegram handle, without @).');
  const key = requireConfigured();
  if (input.debugRaw === true) {
    // TEMPORARY DEBUG — remove before the Production deploy.
    const lookupPath = `/v3/traders/lookup?handle=${encodeURIComponent(handle.replace(/^@/, ''))}`;
    const lookup = await fetchDebug(lookupPath, key);
    const out: { path: string; status: number; body: unknown }[] = [{ path: lookupPath, status: lookup.status, body: lookup.body }];
    const items = arrOf(lookup.body, ['items', 'traders', 'results']).map((t) => asObj(t));
    const traderId = items.length ? strOf(items[0] as Obj, ['id', 'traderId', 'userId']) : '';
    if (traderId !== '') {
      const pnl = await fetchDebug(`/v3/traders/${traderId}/pnl`, key);
      const wallets = await fetchDebug(`/v3/traders/${traderId}/wallets`, key);
      out.push(
        { path: `/v3/traders/${traderId}/pnl`, status: pnl.status, body: pnl.body },
        { path: `/v3/traders/${traderId}/wallets`, status: wallets.status, body: wallets.body },
      );
    }
    return debugOut(out);
  }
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
  const wallets = arrOf(walletsRaw, ['items', 'wallets', 'results']).map((w) => asObj(w));
  const canonical = asObj(trader.canonical);
  const display = asObj(canonical.display);
  return {
    ok: true,
    source: 'SocialScan API v3 (socialscan.sh) — verified wallet links and realized PnL.',
    found: true,
    traderId,
    handle: strOf(display, ['handle']) || strOf(trader, ['handle', 'userHandle', 'displayName']) || handle,
    wallets: wallets.map((w) => ({
      family: strOf(w, ['family', 'chain']),
      address: strOf(w, ['address', 'walletAddress']),
      label: strOf(w, ['label', 'tag']),
      verified: w.verified === true,
    })),
    pnl: {
      pnlUsd24h: numOf(pnl, ['24h', 'pnl24h', 'day', 'daily']),
      pnlUsd7d: numOf(pnl, ['7d', 'pnl7d', 'week', 'weekly']),
      pnlUsd30d: numOf(pnl, ['30d', 'pnl30d', 'month', 'monthly']),
      realizedPnlUsd: numOf(pnl, ['realizedPnl', 'realized', 'pnl', 'totalPnl', 'pnlUsd']),
      trades: numOf(pnl, ['trades', 'tradeCount', 'totalTrades']),
      winRate: numOf(pnl, ['winRate', 'winrate']),
    },
    reading: 'PnL here is realized — what the trader actually banked, not the paper value of what they hold. A short window can be one lucky trade; the 30-day figure is the honest one.',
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
  if (input.debugRaw === true) {
    // TEMPORARY DEBUG — remove before the Production deploy.
    const owner = await fetchDebug(`/v3/wallets/${family}/${address}`, key);
    const pnl = await fetchDebug(`/v3/wallets/${family}/${address}/pnl`, key);
    return debugOut([
      { path: `/v3/wallets/${family}/${address}`, status: owner.status, body: owner.body },
      { path: `/v3/wallets/${family}/${address}/pnl`, status: pnl.status, body: pnl.body },
    ]);
  }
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
  const owner = asObj(ownerRaw);
  const trader = asObj(owner.trader ?? owner);
  const pnl = asObj(pnlRaw);
  return {
    ok: true,
    source: 'SocialScan API v3 (socialscan.sh) — who is behind this wallet, and what it made.',
    found: true,
    family,
    address,
    traderId: strOf(trader, ['id', 'traderId', 'userId']),
    handle: strOf(trader, ['handle', 'userHandle', 'displayName', 'name']),
    labels: Array.isArray(trader.labels) ? (trader.labels as unknown[]).filter((l) => typeof l === 'string') : [],
    pnl: {
      pnlUsd24h: numOf(pnl, ['24h', 'pnl24h', 'day', 'daily']),
      pnlUsd7d: numOf(pnl, ['7d', 'pnl7d', 'week', 'weekly']),
      pnlUsd30d: numOf(pnl, ['30d', 'pnl30d', 'month', 'monthly']),
      realizedPnlUsd: numOf(pnl, ['realizedPnl', 'realized', 'pnl', 'totalPnl', 'pnlUsd']),
      trades: numOf(pnl, ['trades', 'tradeCount', 'totalTrades']),
      winRate: numOf(pnl, ['winRate', 'winrate']),
    },
    reading: 'A verified wallet-to-trader match is SocialScan\'s core claim — the wallet really belongs to that trader. PnL is realized, not paper.',
  };
}

export async function socialTrades(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const limit = optUint(input.limit, 'limit', 10, 1, 50);
  const key = requireConfigured();
  if (input.debugRaw === true) {
    // TEMPORARY DEBUG — remove before the Production deploy.
    const trades = await fetchDebug('/v3/trades', key);
    return debugOut([{ path: '/v3/trades', status: trades.status, body: trades.body }]);
  }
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
