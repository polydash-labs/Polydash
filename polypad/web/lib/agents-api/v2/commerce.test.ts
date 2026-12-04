// Commerce read/draft tools (v2.6.0) — unit tests.
// Run from the repo root:  npx tsx lib/agents-api/v2/commerce.test.ts
// No network, no DB: global fetch is stubbed in every test. The live
// vectors are in scripts/plus10-dry-run.ts (real data, $0).

import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, makeCtx } from './core';
import { TOOLS, runTool, visibleTools, visibleToolCount } from './tools';
import { metaAds, shopSearch, stripeReads } from './commerce';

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
  delete process.env.STRIPE_AGENT_KEY;
  delete process.env.META_ADS_SYSTEM_USER_TOKEN;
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

function meta(tier: 'free' | 'pro' = 'free') {
  return { client: 'test', tier, keyId: tier === 'pro' ? 'test-key' : null, ref: 'test' } as never;
}

// --- Stripe -----------------------------------------------------------------

test('stripeReads env-gates with stripe_not_configured', async () => {
  await assert.rejects(stripeReads(ctx(), { what: 'balance' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'stripe_not_configured' && e.status === 503);
    return true;
  });
  assert.equal(fetchCalls.length, 0, 'no upstream call before the key exists');
});

test('stripeReads balance returns available and pending in USD', async () => {
  process.env.STRIPE_AGENT_KEY = 'rk_test_agent';
  fetchImpl = async (call) => {
    assert.match(call.url, /api\.stripe\.com\/v1\/balance$/);
    assert.equal((call.init.headers as Record<string, string>).authorization, 'Bearer rk_test_agent');
    return json(200, {
      available: [{ currency: 'usd', amount: 123456 }],
      pending: [{ currency: 'usd', amount: 5000 }],
    });
  };
  const out = await stripeReads(ctx(), { what: 'balance' });
  assert.equal(out.ok, true);
  assert.equal(((out.available as Record<string, unknown>[])[0] as Record<string, unknown>).amountUsd, 1234.56);
  assert.equal(((out.pending as Record<string, unknown>[])[0] as Record<string, unknown>).amountUsd, 50);
});

test('stripeReads invoices and customers trim to the fields agents need', async () => {
  process.env.STRIPE_AGENT_KEY = 'rk_test_agent';
  fetchImpl = async (call) => {
    if (call.url.includes('/v1/invoices')) {
      return json(200, { data: [{ id: 'in_1', number: 'INV-1', status: 'paid', amount_due: 2500, amount_paid: 2500, currency: 'usd', created: 1795977000, customer_details: { email: 'buyer@example.com' } }], has_more: false });
    }
    if (call.url.includes('/v1/customers')) {
      return json(200, { data: [{ id: 'cus_1', name: 'Buyer', email: 'buyer@example.com', created: 1795977000 }], has_more: false });
    }
    throw new Error(`unexpected fetch ${call.url}`);
  };
  const inv = await stripeReads(ctx(), { what: 'invoices', limit: 5 });
  assert.equal(((inv.invoices as Record<string, unknown>[])[0] as Record<string, unknown>).customerEmail, 'buyer@example.com');
  const cus = await stripeReads(ctx(), { what: 'customers', email: 'buyer@example.com' });
  assert.equal(((cus.customers as Record<string, unknown>[])[0] as Record<string, unknown>).id, 'cus_1');
  assert.match(fetchCalls[1]?.url ?? '', /email=buyer%40example\.com/);
});

test('stripeReads rejects an unknown what', async () => {
  process.env.STRIPE_AGENT_KEY = 'rk_test_agent';
  fetchImpl = async () => json(200, {});
  await assert.rejects(stripeReads(ctx(), { what: 'send_money' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'invalid_params');
    return true;
  });
});

// --- Shopify Shop MCP -------------------------------------------------------

function shopSse(result: unknown): string {
  return `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result })}\n\n`;
}

test('shopSearch search returns products from the Shop MCP catalog', async () => {
  fetchImpl = async (call) => {
    const body = JSON.parse(String((call.init as Record<string, unknown>).body ?? '{}')) as Record<string, unknown>;
    if (body.method === 'initialize') return { status: 200, text: shopSse({ protocolVersion: '2026-07-28', capabilities: {}, serverInfo: { name: 'shop', version: '1.0.0' } }) };
    if (body.method === 'notifications/initialized') return { status: 202, text: '' };
    if (body.method === 'tools/call') {
      const params = body.params as Record<string, unknown>;
      assert.equal(params.name, 'search_catalog');
      // UCP shape: the agent profile rides in arguments.meta, the query
      // rides in arguments.catalog (Shopify Catalog API docs).
      const args = params.arguments as Record<string, unknown>;
      const meta = args.meta as Record<string, unknown>;
      assert.equal((meta['ucp-agent'] as Record<string, unknown>).profile, 'https://polypad.family/ucp/agent-profile.json');
      assert.equal(((args.catalog as Record<string, unknown>).query), 'trail shoes');
      return {
        status: 200,
        text: JSON.stringify({
          jsonrpc: '2.0', id: 1,
          result: {
            structuredContent: {
              ucp: { version: '2026-08-25', status: 'success' },
              // Real catalog shape (verified live Nov 29): the seller, the
              // product URL, the checkout URL and the purchasable variant id
              // all live on variants[0], not on the product.
              products: [{ id: 'gid://shopify/p/1', title: 'Trail Shoes', variants: [{ id: 'gid://shopify/ProductVariant/1', price: { amount: 8999, currencyCode: 'USD' }, url: 'https://example.myshopify.com/products/trail-shoes', checkout_url: 'https://example.myshopify.com/buy/1:1', seller: { name: 'Acme', url: 'https://example.myshopify.com', domain: 'example.myshopify.com' } }] }],
            },
          },
        }),
      };
    }
    throw new Error(`unexpected method ${String(body.method)}`);
  };
  const out = await shopSearch(ctx(), { action: 'search', q: 'trail shoes', limit: 5 });
  assert.equal(out.ok, true);
  assert.equal((out.products as unknown[]).length, 1);
  const p = ((out.products as Record<string, unknown>[])[0] as Record<string, unknown>);
  assert.equal(p.title, 'Trail Shoes');
  assert.equal(p.price, 89.99);
  assert.equal(p.variantId, 'gid://shopify/ProductVariant/1');
  assert.equal(p.vendor, 'Acme');
  assert.equal(p.shop, 'example.myshopify.com');
  assert.equal(p.url, 'https://example.myshopify.com/products/trail-shoes');
  assert.match(String(out.note), /buyer finishes and pays/);
});

test('shopSearch cart returns the checkout URL as a handoff, never a purchase', async () => {
  fetchImpl = async (call) => {
    const body = JSON.parse(String((call.init as Record<string, unknown>).body ?? '{}')) as Record<string, unknown>;
    if (body.method === 'initialize') return { status: 200, text: shopSse({ protocolVersion: '2026-07-28', capabilities: {}, serverInfo: { name: 'shop', version: '1.0.0' } }) };
    if (body.method === 'notifications/initialized') return { status: 202, text: '' };
    if (body.method === 'tools/call') {
      const params = body.params as Record<string, unknown>;
      assert.equal(params.name, 'create_cart');
      // The cart takes the VARIANT gid as the item id, never the product gid.
      const args = params.arguments as Record<string, unknown>;
      const cart = args.cart as Record<string, unknown>;
      const line = (cart.line_items as Record<string, unknown>[])[0];
      assert.equal(((line.item as Record<string, unknown>).id), 'gid://shopify/ProductVariant/1');
      return {
        status: 200,
        text: shopSse({ content: [{ type: 'text', text: JSON.stringify({ cartId: 'cart_1', checkoutUrl: 'https://example.shop/checkouts/abc' }) }] }),
      };
    }
    throw new Error(`unexpected method ${String(body.method)}`);
  };
  const out = await shopSearch(ctx(), { action: 'cart', variantId: 'gid://shopify/ProductVariant/1', shop: 'example.myshopify.com', quantity: 2 });
  assert.equal(out.checkoutUrl, 'https://example.shop/checkouts/abc');
  assert.equal(out.itemId, 'gid://shopify/ProductVariant/1');
  assert.match(String(out.note), /never completes a checkout/);
});

test('shopSearch surfaces a Shop MCP error instead of faking a result', async () => {
  fetchImpl = async (call) => {
    const body = JSON.parse(String((call.init as Record<string, unknown>).body ?? '{}')) as Record<string, unknown>;
    if (body.method === 'initialize') return { status: 200, text: shopSse({ protocolVersion: '2026-07-28', capabilities: {}, serverInfo: { name: 'shop', version: '1.0.0' } }) };
    if (body.method === 'notifications/initialized') return { status: 202, text: '' };
    return { status: 200, text: shopSse({ error: { code: -32602, message: 'Invalid params' } }) };
  };
  await assert.rejects(shopSearch(ctx(), { action: 'search', q: 'shoes' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'shop_unavailable');
    return true;
  });
});

// --- Meta Ads ---------------------------------------------------------------

test('metaAds env-gates with meta_ads_not_configured', async () => {
  await assert.rejects(metaAds(ctx(), { adAccountId: '123', action: 'insights' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'meta_ads_not_configured' && e.status === 503);
    return true;
  });
  assert.equal(fetchCalls.length, 0, 'no upstream call before the token exists');
});

test('metaAds insights reads spend and clicks', async () => {
  process.env.META_ADS_SYSTEM_USER_TOKEN = 'meta-test-token';
  fetchImpl = async (call) => {
    assert.match(call.url, /graph\.facebook\.com\/v27\.0\/act_123\/insights/);
    return json(200, { data: [{ spend: '12.34', impressions: '1000', clicks: '42', ctr: '4.2', cpc: '0.29', reach: '900', date_start: '2026-10-30', date_stop: '2026-11-28' }] });
  };
  const out = await metaAds(ctx(), { adAccountId: 'act_123', action: 'insights' });
  assert.equal(out.ok, true);
  assert.equal(((out.insights as Record<string, unknown>[])[0] as Record<string, unknown>).spend, 12.34);
  assert.equal(((out.insights as Record<string, unknown>[])[0] as Record<string, unknown>).clicks, 42);
});

test('metaAds drafts require confirmDraft and are created paused and spend-capped', async () => {
  process.env.META_ADS_SYSTEM_USER_TOKEN = 'meta-test-token';
  // No confirmation → refused before any upstream call.
  await assert.rejects(metaAds(ctx(), { adAccountId: '123', action: 'draft_campaign', name: 'Test' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'invalid_params');
    return true;
  });
  assert.equal(fetchCalls.length, 0);
  // Over the cap → refused.
  await assert.rejects(metaAds(ctx(), { adAccountId: '123', action: 'draft_campaign', name: 'Test', confirmDraft: true, dailyBudgetUsd: 500 }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'invalid_params');
    return true;
  });
  // Confirmed → created PAUSED.
  fetchImpl = async (call) => {
    const body = new URLSearchParams(String((call.init as Record<string, unknown>).body ?? ''));
    assert.equal(body.get('status'), 'PAUSED');
    assert.equal(body.get('name'), 'Test');
    return json(200, { id: 'camp_1' });
  };
  const out = await metaAds(ctx(), { adAccountId: '123', action: 'draft_campaign', name: 'Test', confirmDraft: true, dailyBudgetUsd: 10 });
  assert.equal(out.campaignId, 'camp_1');
  assert.equal(out.status, 'PAUSED');
  assert.match(String(out.note), /DRAFT ONLY/);
});

// --- registry ---------------------------------------------------------------

test('registry: all three commerce tools exist with the right kinds and paths', () => {
  process.env.WORMHOLE_VERIFY_ENABLED = 'true';
  process.env.PAY_AGENT_ENABLED = 'true';
  const checks: Record<string, { kind: string; method: string; path: RegExp }> = {
    polypad_stripe_reads: { kind: 'read', method: 'GET', path: /^commerce\// },
    polypad_shop_search: { kind: 'read', method: 'GET', path: /^commerce\// },
    polypad_meta_ads: { kind: 'prepare', method: 'POST', path: /^commerce\// },
  };
  for (const [name, want] of Object.entries(checks)) {
    const t = TOOLS.find((x) => x.name === name);
    assert.ok(t, `${name} must exist in TOOLS`);
    assert.equal(t?.kind, want.kind);
    assert.equal(t?.method, want.method);
    assert.match(t?.path ?? '', want.path);
    assert.equal(visibleTools().some((x) => x.name === name), true, `${name} must be visible`);
  }
  // Lockdown: the public count is the visible registry minus the 4 owner-only tools (Slack, Notion, Stripe, Meta Ads).
  assert.equal(visibleToolCount(), visibleTools().length - 4);
});

test('runTool: polypad_stripe_reads answers through the registry with a stubbed upstream', async () => {
  process.env.STRIPE_AGENT_KEY = 'rk_test_agent';
  fetchImpl = async () => json(200, { available: [{ currency: 'usd', amount: 1000 }], pending: [] });
  const tool = TOOLS.find((t) => t.name === 'polypad_stripe_reads') as never;
  // Keyed tool (Nov 30, 2026): the registry path needs a Pro caller.
  // Owner-only since the lockdown (Nov 30, 2026): the registry path needs an owner-key caller.
  const out = await runTool(ctx(), tool, { what: 'balance' }, { ...(meta('pro') as object), owner: true } as never) as Record<string, unknown>;
  assert.equal(out.ok, true);
  assert.equal(((out.available as Record<string, unknown>[])[0] as Record<string, unknown>).amountUsd, 10);
});
