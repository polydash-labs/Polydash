// SocialScan social-trading tools — unit tests.
// Run from the repo root:  npx tsx lib/agents-api/v2/socialscan.test.ts
// No network, no DB: global fetch is stubbed in every test. The response
// shapes follow the SocialScan API v3 docs (docs.socialscan.sh overview
// table + the API page's worked examples: items[] with kind/id/canonical,
// posts carrying asset/direction/entry/move-since, PnL by 24h/7d/30d) —
// they are NOT yet verified against a live key, so the fixtures are the
// documented shape, and live verification is pending SOCIALSCAN_API_KEY.
// Gating: the tools are keyed (requiresApiKey) and env-gated — no service
// key means socialscan_not_configured for a valid (Pro) caller, and the
// runTool choke point refuses free-tier callers first (see keyed-tools
// test). Symbols resolve only to canonical config.ts addresses (USDG,
// POLYDASH, WETH, BOW); an unknown symbol returns an unsupported result,
// never a search — v3 has no token search, and a search could not tell
// copycat tickers apart.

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

function callsFixture() {
  return {
    items: [
      {
        trader: 'Qwerty', handle: 'Quanterty', platform: 'x',
        asset: 'QI', tokenAddress: QI, direction: 'Long',
        entryPrice: 0.0042, priceAtCall: 0.0042, moveSince: 182,
        postedAt: '2026-12-03T10:00:00.000Z',
        text: '$QI dev wallet has not sold once and volume doubled since noon. Long here.',
        url: 'https://x.com/Quanterty/status/1',
      },
      {
        trader: 'Levis', platform: 'telegram',
        asset: 'QI', tokenAddress: QI, direction: 'Long',
        entryPrice: 0.0038, moveSince: 95,
        postedAt: '2026-12-03T09:00:00.000Z',
        text: 'Dev wallet has not sold once. Adding on every dip.',
      },
    ],
  };
}

function tokenPostsFixture() {
  return {
    items: [
      {
        trader: 'Levis', platform: 'x', asset: 'QI', direction: 'Long',
        entryPrice: 0.0042, moveSince: 182, postedAt: '2026-12-03T10:00:00.000Z',
        text: 'Called before the pump.',
      },
    ],
  };
}

function tokenTradersFixture() {
  return {
    items: [
      { id: 'tdr_01m5qh', handle: 'Qwerty', pnl: { '24h': 12000, '7d': 1240000, '30d': 2400000 }, trades: 42, winRate: 0.61 },
      { id: 'tdr_02n6ri', handle: 'Dxrant', pnl: { '24h': 3000, '7d': 386200, '30d': 900000 }, trades: 31, winRate: 0.55 },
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

function traderPnlFixture() {
  return { '24h': 12000, '7d': 1240000, '30d': 2400000, realizedPnl: 2400000, trades: 42, winRate: 0.61 };
}

function traderWalletsFixture() {
  return {
    items: [
      { family: 'evm', address: '0x1111111111111111111111111111111111111111', label: 'main', verified: true },
      { family: 'evm', address: '0x2222222222222222222222222222222222222222', label: 'hidden', verified: true },
    ],
  };
}

function walletOwnerFixture() {
  return { id: 'tdr_01m5qhsejnzq', handle: 'Quanterty', labels: ['KOL'] };
}

function walletPnlFixture() {
  return { '24h': 500, '7d': 54000, '30d': 210000, realizedPnl: 210000, trades: 18, winRate: 0.58 };
}

function tradesFixture() {
  return {
    items: [
      { trader: 'Qwerty', side: 'buy', asset: 'QI', tokenAddress: QI, amountUsd: 8200, price: 0.0042, at: '2026-12-03T10:00:00.000Z', txHash: '0xabc0000000000000000000000000000000000000000000000000000000000001' },
      { trader: 'zeus', side: 'sell', asset: 'SIB', tokenAddress: '0x00000000000000000000000000000000000000bb', amountUsd: 14000, price: 0.0011, at: '2026-12-03T10:00:04.000Z' },
    ],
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
  assert.equal(calls[0]?.asset, 'QI');
  assert.equal(calls[0]?.direction, 'Long');
  assert.equal(calls[0]?.entryPrice, 0.0042);
  assert.equal(calls[0]?.moveSincePct, 182);
  assert.equal(calls[1]?.platform, 'telegram');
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
  assert.equal((out.posts as unknown[]).length, 1);
  assert.equal((out.topTraders as unknown[]).length, 2);
  const traders = out.topTraders as Record<string, unknown>[];
  assert.equal(traders[0]?.handle, 'Qwerty');
  assert.equal(traders[0]?.pnlUsd7d, 1240000);
  assert.equal(traders[0]?.pnlUsd30d, 2400000);
  assert.equal(traders[1]?.handle, 'Dxrant');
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
  assert.equal((out.wallets as unknown[]).length, 2);
  const pnl = out.pnl as Record<string, unknown>;
  assert.equal(pnl.pnlUsd24h, 12000);
  assert.equal(pnl.pnlUsd7d, 1240000);
  assert.equal(pnl.pnlUsd30d, 2400000);
  assert.equal(pnl.trades, 42);
  assert.equal(fetchCalls.length, 3, 'lookup + pnl + wallets, one call each');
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
    assert.match(call.url, new RegExp(`/v3/wallets/evm/${addr}$`));
    return json(200, walletOwnerFixture());
  };
  const out = await socialWalletOwner(ctx(), { address: addr });
  assert.equal(out.ok, true);
  assert.equal(out.found, true);
  assert.equal(out.family, 'evm');
  assert.equal(out.handle, 'Quanterty');
  assert.deepEqual(out.labels, ['KOL']);
  const pnl = out.pnl as Record<string, unknown>;
  assert.equal(pnl.pnlUsd7d, 54000);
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
  assert.equal(trades[0]?.amountUsd, 8200);
  assert.equal(trades[1]?.side, 'sell');
});

// --- temporary debug (remove with the debug branch) -----------------------

test('TEMPORARY DEBUG: socialCalls debugRaw returns pruned upstream payload + status', async () => {
  fetchImpl = async (call) => {
    if (call.url.includes('/capabilities')) return json(200, { platforms: { x: { calls: ['handle'] } } });
    return json(200, { items: [{ trader: 'A', extra: 'x'.repeat(300) }, { trader: 'B' }, { trader: 'C' }] });
  };
  const out = await socialCalls(ctx(), { debugRaw: true }) as Record<string, unknown>;
  assert.equal(out.debug, true);
  const calls = out.calls as Record<string, unknown>[];
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.upstreamStatus, 200);
  const raw = calls[0]?.raw as Record<string, unknown>;
  assert.equal((raw.items as unknown[]).length, 2, 'arrays prune to 2 items');
  assert.equal(((raw.items as Record<string, unknown>[])[0]?.extra as string).length, 201, 'long strings truncate to 200 + ellipsis');
});

test('TEMPORARY DEBUG: socialTrades debugRaw passes a 401 through as data, not a throw', async () => {
  fetchImpl = async () => json(401, { error: 'plan_upgrade_required', message: 'Live trades need Growth' });
  const out = await socialTrades(ctx(), { debugRaw: true }) as Record<string, unknown>;
  assert.equal(out.debug, true);
  const calls = out.calls as Record<string, unknown>[];
  assert.equal(calls[0]?.upstreamStatus, 401);
  assert.equal((calls[0]?.raw as Record<string, unknown>)?.error, 'plan_upgrade_required');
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
  assert.equal(TOOLS.length, 84);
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
  assert.equal(visibleToolCount(), 64);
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
