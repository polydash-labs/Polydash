// SocialScan social-trading tools — unit tests.
// Run from the repo root:  npx tsx lib/agents-api/v2/socialscan.test.ts
// No network, no DB: global fetch is stubbed in every test. The response
// shapes follow the published SocialScan API v3 OpenAPI spec
// (https://api.socialscan.sh/v3/openapi.json, generated from the running
// service) — every answer is an envelope { kind, id, canonical, sources }.
// Amounts are { value: string (integer base units), decimals, currency }.
// Gating: the tools are keyed (requiresApiKey) and env-gated — no service
// key means socialscan_not_configured for a valid (Pro) caller, and the
// runTool choke point refuses free-tier callers first (see keyed-tools
// test). Symbols resolve only to canonical config.ts addresses (USDG,
// POLYDASH, WETH, BOW); an unknown symbol returns an unsupported result,
// never a search — v3 has no token search, and a search could not tell
// copycat tickers apart.
// Live end-to-end verification of the views is still pending a caller Pro
// key (no pp_live_ key is stored anywhere; the MCP tools refuse free-tier
// callers before the handler). The fixtures below are the spec shapes, so
// a live payload that matches the spec parses to the same fields.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, makeCtx } from './core';
import { TOOLS, runTool, visibleTools, visibleToolCount } from './tools';
import {
  socialCalls,
  socialTokenTraders,
  socialTrades,
  socialTraderPnl,
  socialWalletOwner,
  socialscanConfigured,
} from './socialscan';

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
  process.env.SOCIALSCAN_API_KEY = 'test-key';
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

function meta(tier: 'free' | 'pro') {
  return { client: 'test', ip: 'test', tier, keyId: tier === 'pro' ? 'test-key' : null, ref: 'test' } as never;
}

const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const POLYDASH = '0x319525528f42167eF7fC18b77b889958080568e4';
const QI = '0x00000000000000000000000000000000000000aa';

// --- fixtures ---------------------------------------------------------------

function amount(value: string, decimals = 6, currency = 'USD') {
  return { value, decimals, currency, priceAsOf: '2026-12-03T10:00:00.000Z' };
}

// Real v3 shape: CallCollection { items: QuotedCallPostEnvelope[] }.
// Worked-example values from socialscan.sh/api: Qwerty @Quanterty, $QI,
// entry $0.0042, +182% since the post.
function callsFixture() {
  return {
    items: [
      {
        kind: 'post',
        id: 'pst_01m5qhsejnzq00000000000001',
        canonical: {
          platform: 'twitter',
          market: 'spot',
          url: 'https://x.com/Quanterty/status/1',
          author: { trader: 'tdr_01m5qhsejnzq', handle: 'Quanterty', name: 'Qwerty', avatarUrl: null },
          token: { id: 'tok_robinhood_0x00000000000000000000000000000000000000aa', symbol: 'QI', name: 'QI Token', imageUrl: null },
          body: '$QI dev wallet has not sold once and volume doubled since noon. Long here.',
          postedAt: '2026-12-03T10:00:00.000Z',
          analyzedAt: '2026-12-03T10:00:30.000Z',
          calls: [
            {
              token: { id: 'tok_robinhood_0x00000000000000000000000000000000000000aa', symbol: 'QI' },
              symbol: 'QI',
              action: 'buy',
              sentiment: 'bullish',
              confidence: 92,
              market: 'spot',
              entry: amount('4200'),
              price: amount('4200'),
              priceNow: amount('11844'),
              changePct: 182,
              outcome: null,
            },
          ],
        },
        sources: {},
      },
      {
        kind: 'post',
        id: 'pst_01m5qhsejnzq00000000000002',
        canonical: {
          platform: 'telegram',
          market: 'spot',
          url: null,
          author: { trader: 'tdr_02n6ri00000000000000000000', handle: 'LevisNFT', name: 'Levis', avatarUrl: null },
          token: { id: 'tok_robinhood_0x00000000000000000000000000000000000000aa', symbol: 'QI', name: 'QI Token', imageUrl: null },
          body: 'Dev wallet has not sold once. Adding on every dip.',
          postedAt: '2026-12-03T09:00:00.000Z',
          analyzedAt: '2026-12-03T09:00:30.000Z',
          calls: [
            {
              token: { id: 'tok_robinhood_0x00000000000000000000000000000000000000aa', symbol: 'QI' },
              symbol: 'QI',
              action: 'buy',
              sentiment: 'bullish',
              confidence: 88,
              market: 'spot',
              entry: amount('3800'),
              price: amount('3800'),
              priceNow: amount('7410'),
              changePct: 95,
              outcome: null,
            },
          ],
        },
        sources: {},
      },
    ],
    hasMore: false,
    nextCursor: null,
  };
}

// Real v3 shape: PostCollection { items: PostEnvelope[] } — same canonical
// block as a call post, no calls array; the position carries side/entry.
function tokenPostsFixture() {
  return {
    items: [
      {
        kind: 'post',
        id: 'pst_01m5qhsejnzq00000000000003',
        canonical: {
          platform: 'twitter',
          market: 'perp',
          url: 'https://x.com/LevisNFT/status/2',
          author: { trader: 'tdr_02n6ri00000000000000000000', handle: 'LevisNFT', name: 'Levis', avatarUrl: null },
          token: { id: 'tok_robinhood_0x00000000000000000000000000000000000000aa', symbol: 'QI', name: 'QI Token', imageUrl: null },
          body: 'Called before the pump.',
          postedAt: '2026-12-03T10:00:00.000Z',
          firstSeenAt: '2026-12-03T10:00:05.000Z',
          revision: 0,
          likeCount: 12,
          position: {
            market: 'perp',
            side: 'long',
            leverage: 1,
            entryPrice: amount('4200'),
            status: 'open',
            pnl: { percent: 182 },
          },
        },
        sources: {},
      },
    ],
    hasMore: false,
    nextCursor: null,
  };
}

// Real v3 shape: TokenTradersDocument { token, window, sort, from, to,
// items[] } — identity at trader.canonical.display, PnL is the window's
// realized Amount; there is NO pnl.{24h,7d,30d} and NO winRate here.
function tokenTradersFixture() {
  return {
    token: 'tok_robinhood_0x5fc5360d0400a0fd4f2af552add042d716f1d168',
    window: '24h',
    sort: 'realized',
    from: '2026-12-02T00:00:00.000Z',
    to: '2026-12-03T00:00:00.000Z',
    items: [
      {
        rank: 1,
        trader: {
          kind: 'trader',
          id: 'tdr_01m5qhsejnzq',
          canonical: {
            display: { handle: 'Quanterty', name: 'Qwerty', avatarUrl: null },
            platforms: ['twitter'],
            walletAvailable: true,
          },
        },
        realized: amount('12000000000'),
        volume: amount('500000000000'),
        buyVolume: amount('300000000000'),
        sellVolume: amount('200000000000'),
        buys: 25,
        sells: 17,
        trades: 42,
      },
      {
        rank: 2,
        trader: {
          kind: 'trader',
          id: 'tdr_02n6ri00000000000000000000',
          canonical: {
            display: { handle: 'Dxrant', name: 'Dxrant', avatarUrl: null },
            platforms: ['twitter'],
            walletAvailable: true,
          },
        },
        realized: amount('3000000000'),
        volume: amount('120000000000'),
        buyVolume: amount('70000000000'),
        sellVolume: amount('50000000000'),
        buys: 18,
        sells: 13,
        trades: 31,
      },
    ],
  };
}

function lookupFixture() {
  return {
    items: [
      {
        kind: 'trader',
        id: 'tdr_01m5qhsejnzq',
        canonical: { display: { handle: 'Quanterty' }, walletAvailable: true },
      },
    ],
    match: 'exact',
  };
}

// Real v3 shape: PnlDocument { trader, status, wallets, windows: { '24h' |
// '7d' | '30d' | 'all': { realized, unrealized, total, volume: Amount } },
// unrealized, asOf, stale }. No trade counts, no win rate.
function traderPnlFixture() {
  const window = (realized: string, total: string, volume: string) => ({
    origin: 'computed',
    status: 'ready',
    realized: amount(realized),
    unrealized: amount('1000000000'),
    total: amount(total),
    volume: amount(volume),
  });
  return {
    trader: 'tdr_01m5qhsejnzq',
    status: 'ready',
    retryAfterSeconds: null,
    wallets: ['wal_evm_0x1111111111111111111111111111111111111111', 'wal_evm_0x2222222222222222222222222222222222222222'],
    windows: {
      '24h': window('12000000000', '13000000000', '90000000000'),
      '7d': window('1240000000000', '1241000000000', '5000000000000'),
      '30d': window('2400000000000', '2401000000000', '9000000000000'),
    },
    unrealized: amount('1000000000'),
    asOf: '2026-12-03T00:00:00.000Z',
    stale: false,
  };
}

// Real v3 shape: WalletCollection { items: WalletEnvelope[] } — family,
// address, labels and owners all under canonical.
function traderWalletsFixture() {
  const wallet = (address: string, label: string) => ({
    kind: 'wallet',
    id: `wal_evm_${address}`,
    canonical: {
      family: 'evm',
      address,
      firstSeenAt: '2026-11-01T00:00:00.000Z',
      lastSeenAt: '2026-12-03T00:00:00.000Z',
      labels: [{ label, platform: 'twitter', observedAt: '2026-12-03T00:00:00.000Z' }],
      owners: [{ trader: 'tdr_01m5qhsejnzq', tier: 'proven', links: [] }],
    },
    sources: {},
  });
  return {
    items: [
      wallet('0x1111111111111111111111111111111111111111', 'main'),
      wallet('0x2222222222222222222222222222222222222222', 'hidden'),
    ],
    hasMore: false,
    nextCursor: null,
  };
}

// Real v3 shape: WalletEnvelope — owners carry trader id + tier only, NO
// handle; the handle comes from GET /v3/traders/{traderId}.
function walletOwnerFixture() {
  return {
    kind: 'wallet',
    id: 'wal_evm_0x1111111111111111111111111111111111111111',
    canonical: {
      family: 'evm',
      address: '0x1111111111111111111111111111111111111111',
      firstSeenAt: '2026-11-01T00:00:00.000Z',
      lastSeenAt: '2026-12-03T00:00:00.000Z',
      labels: [{ label: 'KOL', platform: 'twitter', observedAt: '2026-12-03T00:00:00.000Z' }],
      owners: [
        {
          trader: 'tdr_01m5qhsejnzq',
          tier: 'proven',
          links: [
            { platform: 'twitter', method: 'svm_dual_proof', firstVerifiedAt: '2026-11-01T00:00:00.000Z', lastVerifiedAt: '2026-12-03T00:00:00.000Z' },
          ],
        },
      ],
    },
    sources: {},
  };
}

// The trader record the wallet-owner tool reads for the owner's handle.
function traderFixture() {
  return {
    kind: 'trader',
    id: 'tdr_01m5qhsejnzq',
    canonical: {
      display: { handle: 'Quanterty', name: 'Qwerty', avatarUrl: null },
      platforms: ['twitter'],
      walletAvailable: true,
    },
    sources: {},
  };
}

// Real v3 shape: WalletPnlDocument — same windows shape as PnlDocument.
function walletPnlFixture() {
  const window = (realized: string, total: string) => ({
    origin: 'computed',
    status: 'ready',
    realized: amount(realized),
    unrealized: amount('100000000'),
    total: amount(total),
    volume: amount('10000000000'),
  });
  return {
    status: 'ready',
    retryAfterSeconds: null,
    wallets: ['wal_evm_0x1111111111111111111111111111111111111111'],
    windows: {
      '24h': window('500000000', '600000000'),
      '7d': window('54000000000', '55000000000'),
      '30d': window('210000000000', '212000000000'),
    },
    unrealized: amount('100000000'),
    asOf: '2026-12-03T00:00:00.000Z',
    stale: false,
  };
}

// Real v3 shape: TradeCollection { items: TradeEnvelope[] } — everything
// under canonical, including the owner { trader, handle, tier }.
// Worked-example values from socialscan.sh/api: Qwerty bought 412K $QI
// for $8.2K; zeus sold 1.2M $SIB for $14.9K (rounded to $14K here).
function tradesFixture() {
  return {
    items: [
      {
        kind: 'trade',
        id: 'trd_01m5qhsejnzq00000000000001',
        canonical: {
          market: 'spot',
          network: 'solana',
          txHash: '0xabc0000000000000000000000000000000000000000000000000000000000001',
          blockNumber: 123456789,
          executedAt: '2026-12-03T10:00:00.000Z',
          wallet: 'wal_svm_11111111111111111111111111111111',
          side: 'buy',
          token: 'tok_solana_QI',
          quantity: amount('412000000000', 6, 'tok_solana_QI'),
          quoteToken: 'tok_solana_USDC',
          quoteQuantity: amount('8200000000'),
          platform: 'twitter',
          verification: 'chain',
          owner: { trader: 'tdr_01m5qhsejnzq', handle: 'Quanterty', tier: 'proven' },
        },
        sources: {},
      },
      {
        kind: 'trade',
        id: 'trd_01m5qhsejnzq00000000000002',
        canonical: {
          market: 'spot',
          network: 'solana',
          txHash: null,
          blockNumber: 123456790,
          executedAt: '2026-12-03T10:00:04.000Z',
          wallet: 'wal_svm_22222222222222222222222222222222',
          side: 'sell',
          token: 'tok_solana_SIB',
          quantity: amount('1200000000000', 6, 'tok_solana_SIB'),
          quoteToken: 'tok_solana_USDC',
          quoteQuantity: amount('14000000000'),
          platform: 'twitter',
          verification: 'chain',
          owner: { trader: 'tdr_03o7sj00000000000000000000', handle: 'zeus', tier: 'account' },
        },
        sources: {},
      },
    ],
    hasMore: false,
    nextCursor: null,
  };
}

// --- gating -----------------------------------------------------------------

test('socialscanConfigured is false without the key, true with it', () => {
  delete process.env.SOCIALSCAN_API_KEY;
  assert.equal(socialscanConfigured(), false);
  process.env.SOCIALSCAN_API_KEY = 'x';
  assert.equal(socialscanConfigured(), true);
  process.env.SOCIALSCAN_API_KEY = '';
  assert.equal(socialscanConfigured(), false);
});

for (const [name, fn, args] of [
  ['socialCalls', socialCalls, {}],
  ['socialTokenTraders', socialTokenTraders, { token: USDG }],
  ['socialTraderPnl', socialTraderPnl, { handle: 'Quanterty' }],
  ['socialWalletOwner', socialWalletOwner, { address: '0x1111111111111111111111111111111111111111' }],
  ['socialTrades', socialTrades, {}],
] as const) {
  test(`${name} throws socialscan_not_configured when the service key is absent`, async () => {
    delete process.env.SOCIALSCAN_API_KEY;
    await assert.rejects(
      () => (fn as (c: ReturnType<typeof ctx>, i: Record<string, unknown>) => Promise<unknown>)(ctx(), args as Record<string, unknown>),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 503);
        assert.equal(err.code, 'socialscan_not_configured');
        return true;
      },
    );
    assert.equal(fetchCalls.length, 0, 'an unconfigured tool must not reach the network');
  });
}

// --- social calls -----------------------------------------------------------

test('socialCalls returns live calls with direction, entry, and move-since', async () => {
  fetchImpl = async (call) => {
    assert.match(call.url, /^https:\/\/api\.socialscan\.sh\/v3\/calls$/);
    assert.equal((call.init.headers as Record<string, string>).authorization, 'Bearer test-key');
    return json(200, callsFixture());
  };
  const out = await socialCalls(ctx(), {});
  assert.equal(out.ok, true);
  assert.equal(out.showing, 2);
  const calls = out.calls as Record<string, unknown>[];
  assert.equal(calls[0]?.trader, 'Qwerty');
  assert.equal(calls[0]?.handle, 'Quanterty');
  assert.equal(calls[0]?.traderId, 'tdr_01m5qhsejnzq');
  assert.equal(calls[0]?.asset, 'QI');
  assert.equal(calls[0]?.direction, 'buy');
  assert.equal(calls[0]?.sentiment, 'bullish');
  assert.equal(calls[0]?.entryPrice, 0.0042);
  assert.equal(calls[0]?.priceNow, 0.011844);
  assert.equal(calls[0]?.moveSincePct, 182);
  assert.equal(calls[0]?.callCount, 1);
  assert.equal(calls[1]?.platform, 'telegram');
  assert.equal(calls[1]?.entryPrice, 0.0038);
  assert.equal(calls[1]?.moveSincePct, 95);
});

test('socialCalls still parses the old flat shape (backward-compatible fallback)', async () => {
  fetchImpl = async () => json(200, {
    items: [
      { trader: 'Qwerty', handle: 'Quanterty', platform: 'x', asset: 'QI', direction: 'Long', entryPrice: 0.0042, moveSince: 182, postedAt: '2026-12-03T10:00:00.000Z', text: 'Long here.', url: 'https://x.com/Quanterty/status/1' },
    ],
  });
  const out = await socialCalls(ctx(), {});
  const calls = out.calls as Record<string, unknown>[];
  assert.equal(calls[0]?.trader, 'Qwerty');
  assert.equal(calls[0]?.handle, 'Quanterty');
  assert.equal(calls[0]?.asset, 'QI');
  assert.equal(calls[0]?.direction, 'Long');
  assert.equal(calls[0]?.entryPrice, 0.0042);
  assert.equal(calls[0]?.moveSincePct, 182);
});

test('socialCalls limit slices the list', async () => {
  fetchImpl = async () => json(200, callsFixture());
  const out = await socialCalls(ctx(), { limit: 1 });
  assert.equal((out.calls as unknown[]).length, 1);
  assert.equal(out.showing, 1);
});

// --- token traders ----------------------------------------------------------

test('socialTokenTraders address input calls the token posts + traders endpoints', async () => {
  fetchImpl = async (call) => {
    assert.match(call.url, /api\.socialscan\.sh\/v3\/tokens\/robinhood\/0x5fc5360d0400a0fd4f2af552add042d716f1d168\/(posts|traders)/);
    if (call.url.endsWith('/posts')) return json(200, tokenPostsFixture());
    return json(200, tokenTradersFixture());
  };
  const out = await socialTokenTraders(ctx(), { token: USDG });
  assert.equal(out.ok, true);
  assert.equal(out.chain, 'robinhood');
  assert.equal(out.token, USDG.toLowerCase());
  assert.equal(out.window, '24h');
  assert.equal((out.posts as unknown[]).length, 1);
  assert.equal((out.topTraders as unknown[]).length, 2);
  const posts = out.posts as Record<string, unknown>[];
  assert.equal(posts[0]?.handle, 'LevisNFT');
  assert.equal(posts[0]?.asset, 'QI');
  assert.equal(posts[0]?.direction, 'long');
  assert.equal(posts[0]?.entryPrice, 0.0042);
  assert.equal(posts[0]?.moveSincePct, 182);
  const traders = out.topTraders as Record<string, unknown>[];
  assert.equal(traders[0]?.handle, 'Quanterty');
  assert.equal(traders[0]?.name, 'Qwerty');
  assert.equal(traders[0]?.rank, 1);
  // The endpoint returns ONE window's realized PnL — it lands in the
  // matching slot only; the other windows stay null, never a repeat.
  assert.equal(traders[0]?.realizedUsd, 12000);
  assert.equal(traders[0]?.pnlUsd24h, 12000);
  assert.equal(traders[0]?.pnlUsd7d, null);
  assert.equal(traders[0]?.pnlUsd30d, null);
  assert.equal(traders[0]?.volumeUsd, 500000);
  assert.equal(traders[0]?.trades, 42);
  assert.equal(traders[0]?.winRate, null);
  assert.equal(traders[1]?.handle, 'Dxrant');
  assert.equal(traders[1]?.pnlUsd24h, 3000);
  assert.equal(traders[1]?.trades, 31);
});

test('socialTokenTraders symbol USDG resolves to the canonical address, never a search', async () => {
  fetchImpl = async (call) => {
    assert.match(call.url, /tokens\/robinhood\/0x5fc5360d0400a0fd4f2af552add042d716f1d168/);
    assert.equal(call.url.includes('/search'), false, 'known symbols must not use search');
    if (call.url.endsWith('/posts')) return json(200, tokenPostsFixture());
    return json(200, tokenTradersFixture());
  };
  const out = await socialTokenTraders(ctx(), { token: 'usdg' });
  assert.equal(out.ok, true);
  assert.equal(out.token, USDG.toLowerCase());
  assert.equal((out.topTraders as unknown[]).length, 2);
});

test('socialTokenTraders unknown symbol returns unsupported, never a guess', async () => {
  fetchImpl = async () => json(200, {});
  const out = await socialTokenTraders(ctx(), { token: 'DOGE' });
  assert.equal(out.ok, true);
  assert.equal(out.unsupported, true);
  assert.equal(out.token, 'DOGE');
  assert.match(String(out.coverageNote), /not one of the tokens Polypad resolves by symbol/);
  assert.match(String(out.coverageNote), /Retry with the token address/);
  assert.equal(fetchCalls.length, 0, 'an unknown symbol must not reach the network');
});

test('socialTokenTraders rejects a bad network', async () => {
  await assert.rejects(
    () => socialTokenTraders(ctx(), { token: USDG, network: 'fomo' }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
});

test('socialTokenTraders rejects a malformed address', async () => {
  await assert.rejects(
    () => socialTokenTraders(ctx(), { token: '0x1234' }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
  assert.equal(fetchCalls.length, 0);
});

// --- trader PnL -------------------------------------------------------------

test('socialTraderPnl looks a handle up, then reads PnL + wallets', async () => {
  fetchImpl = async (call) => {
    if (call.url.includes('/lookup')) {
      assert.match(call.url, /\/v3\/traders\/lookup\?handle=Quanterty/);
      return json(200, lookupFixture());
    }
    if (call.url.includes('/pnl')) {
      assert.match(call.url, /\/v3\/traders\/tdr_01m5qhsejnzq\/pnl/);
      return json(200, traderPnlFixture());
    }
    assert.match(call.url, /\/v3\/traders\/tdr_01m5qhsejnzq\/wallets/);
    return json(200, traderWalletsFixture());
  };
  const out = await socialTraderPnl(ctx(), { handle: '@Quanterty' });
  assert.equal(out.ok, true);
  assert.equal(out.found, true);
  assert.equal(out.traderId, 'tdr_01m5qhsejnzq');
  assert.equal(out.handle, 'Quanterty');
  const wallets = out.wallets as Record<string, unknown>[];
  assert.equal(wallets.length, 2);
  assert.equal(wallets[0]?.family, 'evm');
  assert.equal(wallets[0]?.address, '0x1111111111111111111111111111111111111111');
  assert.deepEqual(wallets[0]?.labels, ['main']);
  assert.equal(wallets[0]?.verified, true);
  const pnl = out.pnl as Record<string, unknown>;
  assert.equal(pnl.pnlStatus, 'ready');
  assert.equal(pnl.pnlUsd24h, 12000);
  assert.equal(pnl.pnlUsd7d, 1240000);
  assert.equal(pnl.pnlUsd30d, 2400000);
  assert.equal(pnl.totalPnlUsd24h, 13000);
  assert.equal(pnl.unrealizedPnlUsd, 1000);
  // Trade counts and win rate are not in the PnL document — null, not guessed.
  assert.equal(pnl.trades, null);
  assert.equal(pnl.winRate, null);
  assert.equal(fetchCalls.length, 3, 'lookup + pnl + wallets, one call each');
});

test('socialTraderPnl pending status notes the retry instead of inventing figures', async () => {
  fetchImpl = async (call) => {
    if (call.url.includes('/lookup')) return json(200, lookupFixture());
    if (call.url.includes('/pnl')) {
      return json(200, {
        trader: 'tdr_01m5qhsejnzq',
        status: 'pending',
        retryAfterSeconds: 45,
        wallets: [],
        windows: {},
        unrealized: null,
        asOf: null,
        stale: false,
      });
    }
    return json(200, { items: [], hasMore: false, nextCursor: null });
  };
  const out = await socialTraderPnl(ctx(), { handle: 'Quanterty' });
  assert.equal(out.found, true);
  const pnl = out.pnl as Record<string, unknown>;
  assert.equal(pnl.pnlStatus, 'pending');
  assert.equal(pnl.pnlUsd24h, null);
  assert.match(String(out.note), /still computing/);
  assert.match(String(out.note), /45 seconds/);
});

test('socialTraderPnl unknown handle returns found:false, not an error', async () => {
  fetchImpl = async () => json(200, { items: [] });
  const out = await socialTraderPnl(ctx(), { handle: 'nobodyhere' });
  assert.equal(out.ok, true);
  assert.equal(out.found, false);
  assert.match(String(out.note), /No trader matched/);
});

test('socialTraderPnl requires the handle', async () => {
  await assert.rejects(
    () => socialTraderPnl(ctx(), {}),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
});

// --- wallet owner -----------------------------------------------------------

test('socialWalletOwner resolves an EVM wallet to its trader + PnL', async () => {
  const addr = '0x1111111111111111111111111111111111111111';
  fetchImpl = async (call) => {
    if (call.url.includes('/pnl')) {
      assert.match(call.url, new RegExp(`/v3/wallets/evm/${addr}/pnl`));
      return json(200, walletPnlFixture());
    }
    if (call.url.includes('/v3/traders/tdr_01m5qhsejnzq')) {
      // The wallet envelope names owners by trader id only — the handle
      // comes from this best-effort trader lookup.
      return json(200, traderFixture());
    }
    assert.match(call.url, new RegExp(`/v3/wallets/evm/${addr}$`));
    return json(200, walletOwnerFixture());
  };
  const out = await socialWalletOwner(ctx(), { address: addr });
  assert.equal(out.ok, true);
  assert.equal(out.found, true);
  assert.equal(out.family, 'evm');
  assert.equal(out.traderId, 'tdr_01m5qhsejnzq');
  assert.equal(out.tier, 'proven');
  assert.equal(out.handle, 'Quanterty');
  assert.deepEqual(out.labels, ['KOL']);
  assert.equal(fetchCalls.length, 3, 'owner + pnl + trader lookup, one call each');
  const pnl = out.pnl as Record<string, unknown>;
  assert.equal(pnl.pnlUsd7d, 54000);
  assert.equal(pnl.trades, null);
});

test('socialWalletOwner unmapped wallet returns found:false, not an error', async () => {
  fetchImpl = async (call) => {
    if (call.url.includes('/pnl')) return json(200, walletPnlFixture());
    return json(404, { error: 'not found' });
  };
  const out = await socialWalletOwner(ctx(), { address: '0x3333333333333333333333333333333333333333' });
  assert.equal(out.ok, true);
  assert.equal(out.found, false);
  assert.match(String(out.note), /No trader is verified for this wallet/);
});

test('socialWalletOwner rejects a bad family', async () => {
  await assert.rejects(
    () => socialWalletOwner(ctx(), { address: '0x1111111111111111111111111111111111111111', family: 'btc' }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'invalid_params');
      return true;
    },
  );
});

// --- social trades ----------------------------------------------------------

test('socialTrades returns mapped traders buys and sells', async () => {
  fetchImpl = async (call) => {
    assert.match(call.url, /^https:\/\/api\.socialscan\.sh\/v3\/trades$/);
    return json(200, tradesFixture());
  };
  const out = await socialTrades(ctx(), {});
  assert.equal(out.ok, true);
  assert.equal(out.showing, 2);
  const trades = out.trades as Record<string, unknown>[];
  assert.equal(trades[0]?.side, 'buy');
  assert.equal(trades[0]?.handle, 'Quanterty');
  assert.equal(trades[0]?.tier, 'proven');
  assert.equal(trades[0]?.quantity, 412000);
  assert.equal(trades[0]?.amountUsd, 8200);
  assert.equal(trades[1]?.side, 'sell');
  assert.equal(trades[1]?.handle, 'zeus');
  assert.equal(trades[1]?.amountUsd, 14000);
});

// --- errors -----------------------------------------------------------------

test('socialCalls upstream 500 becomes socialscan_unavailable', async () => {
  fetchImpl = async () => json(500, { error: 'boom' });
  await assert.rejects(
    () => socialCalls(ctx(), {}),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 503);
      assert.equal(err.code, 'socialscan_unavailable');
      return true;
    },
  );
});

test('socialCalls upstream 401 becomes socialscan_unavailable naming the key', async () => {
  fetchImpl = async () => json(401, { error: 'unauthorized' });
  await assert.rejects(
    () => socialCalls(ctx(), {}),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, 'socialscan_unavailable');
      assert.match((err as Error).message, /refused the server's API key/);
      return true;
    },
  );
});

// --- registry ---------------------------------------------------------------

test('registry: all five social tools exist, are keyed reads with GET social paths', () => {
  // Same flag setup as the dexscreener registry test: wormhole + pay-agent
  // on, longbow/morpho/stock-token flags off.
  process.env.WORMHOLE_VERIFY_ENABLED = 'true';
  process.env.PAY_AGENT_ENABLED = 'true';
  // Floor, not an exact count: other agents land tools in this tree
  // concurrently (the Dec 3 evening builds took 84 -> 88, a Kraken landing
  // took 88 -> 91 while this file was being edited), and an exact total
  // goes stale on every unrelated landing — see dexscreener.test.ts,
  // which already asserts >= for the same reason. The social tools'
  // own registration is asserted exactly below.
  assert.ok(TOOLS.length >= 88, `expected at least 88 tools, got ${TOOLS.length}`);
  const expect: Record<string, { method: string; path: string }> = {
    polypad_social_calls: { method: 'GET', path: 'social/calls' },
    polypad_social_token_traders: { method: 'GET', path: 'social/token-traders' },
    polypad_social_trader_pnl: { method: 'GET', path: 'social/trader-pnl' },
    polypad_social_wallet_owner: { method: 'GET', path: 'social/wallet-owner' },
    polypad_social_trades: { method: 'GET', path: 'social/trades' },
  };
  for (const [name, e] of Object.entries(expect)) {
    const t = TOOLS.find((x) => x.name === name);
    assert.ok(t, `${name} must exist in TOOLS`);
    assert.equal(t?.kind, 'read');
    assert.equal(t?.method, e.method);
    assert.equal(t?.path, e.path);
    assert.equal(t?.requiresApiKey, true, `${name} must require a Polypad API key`);
    assert.equal(visibleTools().some((x) => x.name === name), true, `${name} must be visible (keyed, not flag-gated)`);
  }
  assert.ok(visibleToolCount() >= 68, `expected at least 68 visible tools, got ${visibleToolCount()}`);
});

test('runTool: polypad_social_calls refuses a free-tier caller before the handler', async () => {
  const tool = TOOLS.find((t) => t.name === 'polypad_social_calls') as never;
  await assert.rejects(runTool(ctx(), tool, {}, meta('free')), (e: unknown) => {
    assert.ok(e instanceof Error && 'code' in e && (e as { code: string }).code === 'api_key_required');
    return true;
  });
  assert.equal(fetchCalls.length, 0, 'a refused call must not reach the network');
});

test('runTool: polypad_social_calls answers through the registry for a Pro caller', async () => {
  fetchImpl = async () => json(200, callsFixture());
  const tool = TOOLS.find((t) => t.name === 'polypad_social_calls') as never;
  const out = await runTool(ctx(), tool, { limit: 1 }, meta('pro')) as Record<string, unknown>;
  assert.equal(out.ok, true);
  assert.equal((out.calls as unknown[]).length, 1);
});
