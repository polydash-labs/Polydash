/**
 * Commerce read/draft tools (v2.5.0) — Stripe reads, Shopify shop search,
 * Meta Ads reads + drafts. No money movement anywhere in this module.
 *
 * Sources:
 *   - Stripe REST https://api.stripe.com/v1 — READS ONLY (balance,
 *     balance transactions, invoices, customers, PaymentIntents).
 *     ENV-GATED on STRIPE_AGENT_KEY (a scoped read-only agent API key,
 *     not set yet; Jon creates it in the Stripe dashboard). Until then the
 *     tool returns stripe_not_configured. No write endpoint exists in this
 *     file: no invoice/payment-link creation, no Treasury send/transfer/
 *     convert — those would be a second payments rail. Note: full-access
 *     secret keys stop working with Stripe MCP on Jan 11, 2027; the scoped
 *     agent key is the fix, so this tool never accepts a full-access
 *     secret as its design.
 *   - Shopify Global Catalog MCP https://catalog.shopify.com/api/ucp/mcp
 *     — keyless catalog search (search_catalog / get_product) across
 *     Shopify's Global Catalog, plus cart + checkout handoff on the
 *     selling store's own UCP endpoint (https://{shop}/api/ucp/mcp).
 *     Checkout is a BUYER-CONFIRMED HANDOFF only: the tool returns the
 *     merchant's checkout URL and the buyer finishes and pays there. It
 *     never completes a checkout, never holds buyer payment credentials,
 *     and never calls complete_checkout (that needs the buyer's Shop
 *     sign-in). Catalog/cart/checkout reads need no key or account.
 *     NOTE: the Shop MCP at https://mcp.shop.com/ was probed live Nov 29
 *     and refuses initialize with -32022 for every protocol version,
 *     including the one it lists as supported — it is not used.
 *   - Meta Graph API v27.0 https://graph.facebook.com/v27.0 (latest,
 *     released Nov 4, 2026) — ad performance reads + DRAFT campaigns/ad
 *     sets/creatives only. ENV-GATED on META_ADS_SYSTEM_USER_TOKEN (not
 *     set yet; Jon creates an Employee system user in Meta Business
 *     Manager). Drafts are ALWAYS created paused, spend-capped at $100/day
 *     (default $10), and need confirmDraft=true; a human activates them.
 *     No organic Page/Instagram posting — that is blocked pending App
 *     Review and is not built here.
 */
import { ApiError, optUint, type Ctx } from './core';

const UA = 'Polypad/2.4 (+https://polypad.family)';
const FETCH_TIMEOUT_MS = 8_000;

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

async function fetchJson(url: string, source: string, code: string, headers: Record<string, string> = {}): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: 'application/json', 'user-agent': UA, ...headers },
    });
  } catch {
    throw new ApiError(503, code, `${source} did not answer. Try again shortly.`);
  }
  const text = await res.text();
  if (!res.ok) {
    let detail = `${source} answered HTTP ${res.status}.`;
    try {
      const body = asObj(JSON.parse(text));
      const err = asObj(body.error);
      const msg = strOf(err, ['message']) || strOf(body, ['message']);
      if (msg) detail = msg;
    } catch { /* keep the HTTP detail */ }
    throw new ApiError(503, code, detail);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(503, code, `${source} answered in a format this server could not read. Try again shortly.`);
  }
}

async function fetchForm(url: string, source: string, code: string, headers: Record<string, string>, form: Record<string, string>): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': UA, ...headers },
      body: new URLSearchParams(form).toString(),
    });
  } catch {
    throw new ApiError(503, code, `${source} did not answer. Try again shortly.`);
  }
  const text = await res.text();
  if (!res.ok) {
    let detail = `${source} answered HTTP ${res.status}.`;
    try {
      const body = asObj(JSON.parse(text));
      const err = asObj(body.error);
      const msg = strOf(err, ['message']) || strOf(body, ['message']);
      if (msg) detail = msg;
    } catch { /* keep the HTTP detail */ }
    throw new ApiError(503, code, detail);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(503, code, `${source} answered in a format this server could not read. Try again shortly.`);
  }
}

// ---------------------------------------------------------------- Stripe

function stripeConfigured(): boolean {
  return typeof process.env.STRIPE_AGENT_KEY === 'string' && process.env.STRIPE_AGENT_KEY.trim() !== '';
}

export async function stripeReads(_ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!stripeConfigured()) {
    throw new ApiError(
      503,
      'stripe_not_configured',
      'Stripe reads are not configured yet — Polypad needs a scoped read-only agent API key. Until Jon adds STRIPE_AGENT_KEY, this tool cannot read Stripe. (Full-access secret keys stop working with Stripe MCP on Jan 11, 2027 — the scoped agent key is the fix.)',
    );
  }
  const key = process.env.STRIPE_AGENT_KEY as string;
  const headers = { authorization: `Bearer ${key}` };
  const what = (optStr(input, 'what') ?? 'balance').toLowerCase();
  const limit = optUint(input.limit, 'limit', 10, 1, 100);
  const base = 'https://api.stripe.com/v1';

  if (what === 'balance') {
    const out = asObj(await fetchJson(`${base}/balance`, 'Stripe', 'stripe_unavailable', headers));
    const avail = arrOf(out, ['available']).map((b) => {
      const o = asObj(b);
      return { currency: strOf(o, ['currency']), amount: numOf(o, ['amount']), amountUsd: (numOf(o, ['amount']) ?? 0) / 100 };
    });
    const pending = arrOf(out, ['pending']).map((b) => {
      const o = asObj(b);
      return { currency: strOf(o, ['currency']), amount: numOf(o, ['amount']), amountUsd: (numOf(o, ['amount']) ?? 0) / 100 };
    });
    return { ok: true, source: 'Stripe (scoped read-only agent key)', what, available: avail, pending };
  }
  if (what === 'balance_transactions') {
    const out = asObj(await fetchJson(`${base}/balance_transactions?limit=${limit}`, 'Stripe', 'stripe_unavailable', headers));
    const rows = arrOf(out, ['data']).map((t) => {
      const o = asObj(t);
      return {
        id: strOf(o, ['id']), type: strOf(o, ['type']), status: strOf(o, ['status']),
        amount: numOf(o, ['amount']), amountUsd: (numOf(o, ['amount']) ?? 0) / 100,
        currency: strOf(o, ['currency']), description: strOf(o, ['description']),
        created: numOf(o, ['created']) ? new Date((numOf(o, ['created']) as number) * 1000).toISOString() : null,
      };
    });
    return { ok: true, source: 'Stripe (scoped read-only agent key)', what, transactions: rows, count: rows.length, hasMore: out.has_more === true };
  }
  if (what === 'invoices') {
    const status = optStr(input, 'status');
    const qs = new URLSearchParams({ limit: String(limit) });
    if (status) qs.set('status', status);
    const out = asObj(await fetchJson(`${base}/invoices?${qs.toString()}`, 'Stripe', 'stripe_unavailable', headers));
    const rows = arrOf(out, ['data']).map((t) => {
      const o = asObj(t);
      return {
        id: strOf(o, ['id']), number: strOf(o, ['number']), status: strOf(o, ['status']),
        amountDue: numOf(o, ['amount_due']), amountDueUsd: (numOf(o, ['amount_due']) ?? 0) / 100,
        amountPaid: numOf(o, ['amount_paid']), currency: strOf(o, ['currency']),
        customerEmail: strOf(asObj(o.customer_details), ['email']),
        created: numOf(o, ['created']) ? new Date((numOf(o, ['created']) as number) * 1000).toISOString() : null,
      };
    });
    return { ok: true, source: 'Stripe (scoped read-only agent key)', what, invoices: rows, count: rows.length, hasMore: out.has_more === true };
  }
  if (what === 'customers') {
    const email = optStr(input, 'email');
    const qs = new URLSearchParams({ limit: String(limit) });
    if (email) qs.set('email', email);
    const out = asObj(await fetchJson(`${base}/customers?${qs.toString()}`, 'Stripe', 'stripe_unavailable', headers));
    const rows = arrOf(out, ['data']).map((t) => {
      const o = asObj(t);
      return {
        id: strOf(o, ['id']), name: strOf(o, ['name']), email: strOf(o, ['email']),
        created: numOf(o, ['created']) ? new Date((numOf(o, ['created']) as number) * 1000).toISOString() : null,
      };
    });
    return { ok: true, source: 'Stripe (scoped read-only agent key)', what, customers: rows, count: rows.length, hasMore: out.has_more === true };
  }
  if (what === 'payment_intents') {
    const out = asObj(await fetchJson(`${base}/payment_intents?limit=${limit}`, 'Stripe', 'stripe_unavailable', headers));
    const rows = arrOf(out, ['data']).map((t) => {
      const o = asObj(t);
      return {
        id: strOf(o, ['id']), status: strOf(o, ['status']),
        amount: numOf(o, ['amount']), amountUsd: (numOf(o, ['amount']) ?? 0) / 100,
        currency: strOf(o, ['currency']), description: strOf(o, ['description']),
        created: numOf(o, ['created']) ? new Date((numOf(o, ['created']) as number) * 1000).toISOString() : null,
      };
    });
    return { ok: true, source: 'Stripe (scoped read-only agent key)', what, paymentIntents: rows, count: rows.length, hasMore: out.has_more === true };
  }
  throw new ApiError(400, 'invalid_params', 'what must be balance, balance_transactions, invoices, customers, or payment_intents.', { field: 'what' });
}

// ---------------------------------------------------------------- Shopify Shop MCP

const SHOP_MCP = 'https://catalog.shopify.com/api/ucp/mcp';
/** Polypad's own UCP agent profile (public, no secrets) — the Catalog and
 *  store endpoints fetch it on every call to learn what this agent does. */
const SHOP_PROFILE_URL = 'https://polypad.family/ucp/agent-profile.json';

/**
 * Direct JSON-RPC tools/call against a Shopify UCP endpoint — no
 * initialize handshake (Shopify's own Catalog docs call tools/call
 * directly, with only Content-Type + Accept headers). Every call carries
 * the agent profile in arguments.meta: without it the server answers
 * HTTP 422 "UCP discovery failed / Missing profile uri" (verified live).
 * The result lives in structuredContent; its ucp.status is "error" when
 * the call failed at the UCP layer (e.g. not_found for a bad product id).
 *
 * Endpoint notes (probed live Nov 29):
 *   - The Shop MCP at https://mcp.shop.com/ does NOT accept an initialize
 *     from this client — it answers -32022 "Unsupported protocol version"
 *     for EVERY version offered, including the "2026-07-28" it lists as
 *     supported (4 versions x header on/off, all rejected). Do not point
 *     this client at it until Shopify fixes that handshake.
 *   - The Global Catalog MCP at catalog.shopify.com/api/ucp/mcp serves
 *     search_catalog / lookup_catalog / get_product. It is READ-ONLY.
 *   - Carts and checkouts live on the selling store's own UCP endpoint
 *     (https://{shop}/api/ucp/mcp). Checkout completion
 *     (complete_checkout) is deliberately NOT called: it needs the
 *     buyer's Shop sign-in.
 */
async function shopMcpCall(endpoint: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
  const body = {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: {
      name: tool,
      arguments: { meta: { 'ucp-agent': { profile: SHOP_PROFILE_URL } }, ...args },
    },
  };
  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': UA,
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(503, 'shop_unavailable', 'Shop MCP did not answer. Try again shortly.');
  }
  const text = await res.text();
  if (!res.ok) {
    throw new ApiError(503, 'shop_unavailable', `Shop MCP answered HTTP ${res.status}: ${text.slice(0, 300)}. Try again shortly.`);
  }
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    parsed = parseSseResult(text);
  }
  const rpc = asObj(parsed);
  const err = asObj(rpc.error);
  if (Object.keys(err).length > 0) {
    throw new ApiError(503, 'shop_unavailable', `Shop MCP answered with an error: ${strOf(err, ['message']) || 'unknown error'}.`);
  }
  const result = rpc.result ?? parsed;
  if (result === null || typeof result !== 'object') {
    throw new ApiError(503, 'shop_unavailable', 'Shop MCP answered in a format this server could not read. Try again shortly.');
  }
  const structured = asObj(asObj(result).structuredContent);
  const ucp = asObj(structured.ucp);
  if (strOf(ucp, ['status']) === 'error') {
    const messages = arrOf(structured, ['messages']).map((m) => strOf(asObj(m), ['content'])).filter(Boolean).join('; ');
    throw new ApiError(503, 'shop_unavailable', `Shop MCP reported an error: ${messages || 'unknown error'}.`);
  }
  return result;
}

/** A store's own UCP endpoint, for carts and checkouts. */
function shopStoreEndpoint(shop: string): string {
  const host = shop.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!/^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)+$/.test(host)) {
    throw new ApiError(400, 'invalid_params', `shop "${shop}" is not a store domain (e.g. example.myshopify.com).`, { field: 'shop' });
  }
  return `https://${host}/api/ucp/mcp`;
}

function parseSseResult(text: string): unknown | null {
  // SSE: one or more `data: {...}` lines; the JSON-RPC response is the last one.
  let last: unknown = null;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trim();
    if (payload === '[DONE]') continue;
    try {
      const parsed = JSON.parse(payload) as Obj;
      if (parsed && typeof parsed === 'object' && 'result' in parsed) last = parsed.result;
      else if (parsed && typeof parsed === 'object' && 'error' in parsed) last = { error: parsed.error };
    } catch { /* ignore non-JSON data lines */ }
  }
  if (last === null) {
    // Not SSE — maybe a plain JSON-RPC body.
    try {
      const parsed = JSON.parse(text) as Obj;
      if (parsed && typeof parsed === 'object' && 'result' in parsed) return parsed.result;
    } catch { /* fall through */ }
  }
  return last;
}

function shopToolContent(result: unknown): Obj[] {
  const r = asObj(result);
  const out: Obj[] = [];
  const structured = asObj(r.structuredContent);
  if (Object.keys(structured).length > 0) out.push(structured);
  const content = arrOf(r, ['content']);
  for (const item of content) {
    const o = asObj(item);
    if (o.type === 'text' && typeof o.text === 'string') {
      try {
        const parsed = JSON.parse(o.text) as unknown;
        if (parsed !== null && typeof parsed === 'object') out.push(asObj(parsed));
        else out.push({ text: o.text });
      } catch {
        out.push({ text: o.text });
      }
    }
  }
  return out;
}

export async function shopSearch(_ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const action = (optStr(input, 'action') ?? 'search').toLowerCase();
  const limit = optUint(input.limit, 'limit', 10, 1, 50);

  if (action === 'search') {
    const q = reqStr(input, 'q', 'what to search for, in plain words.');
    const result = await shopMcpCall(SHOP_MCP, 'search_catalog', {
      catalog: { query: q, context: { address_country: 'US', currency: 'USD' }, pagination: { limit } },
    });
    const items = shopToolContent(result);
    const products = items.flatMap((o) => arrOf(o, ['products', 'items', 'results'])).map((p) => {
      const o = asObj(p);
      // UCP prices are ISO 4217 minor units (cents) — 8999 means $89.99.
      const priceObj = asObj(o.price);
      const firstVariant = asObj(arrOf(o, ['variants'])[0]);
      const variantPrice = asObj(firstVariant.price);
      const priceMinor = numOf(priceObj, ['amount']) ?? numOf(variantPrice, ['amount']);
      // The catalog keeps the seller and the purchasable id on the FIRST
      // VARIANT, not on the product: variants[0].seller {name, url, domain},
      // variants[0].url (product page), variants[0].checkout_url (buy-now),
      // variants[0].id (the ProductVariant gid the cart takes as item id).
      const seller = asObj(firstVariant.seller);
      const url = strOf(firstVariant, ['url']) || strOf(o, ['url', 'productUrl']);
      const shopDomain = strOf(seller, ['domain']) || '';
      let shop = shopDomain;
      if (!shop && url) { try { shop = new URL(url).hostname; } catch { /* no usable URL */ } }
      if (!shop) { try { shop = new URL(strOf(seller, ['url'])).hostname; } catch { /* no usable URL */ } }
      return {
        title: strOf(o, ['title', 'name']),
        productId: strOf(o, ['id', 'productId']),
        variantId: strOf(firstVariant, ['id']),
        vendor: strOf(seller, ['name']) || strOf(o, ['vendor', 'brand']),
        price: priceMinor !== null ? priceMinor / 100 : numOf(o, ['price']),
        currency: strOf(priceObj, ['currencyCode', 'currency']) || strOf(variantPrice, ['currencyCode', 'currency']) || strOf(o, ['currency']),
        url, shop,
        checkoutUrl: strOf(firstVariant, ['checkout_url', 'checkoutUrl']) || null,
        rating: numOf(asObj(o.rating), ['value']),
      };
    }).filter((p) => p.title !== '');
    return {
      ok: true, source: 'Shopify Global Catalog MCP (keyless)', action, query: q,
      products: products.slice(0, limit), count: Math.min(products.length, limit),
      note: 'Catalog search only — no account, no key. To buy, create a cart at the selling store (pass the variantId and the product\'s shop domain) and open the checkout URL the merchant serves; the buyer finishes and pays there.',
    };
  }
  if (action === 'product') {
    const productId = reqStr(input, 'productId', 'the product id from a search result.');
    const result = await shopMcpCall(SHOP_MCP, 'get_product', {
      catalog: { id: productId, context: { address_country: 'US', currency: 'USD' } },
    });
    const items = shopToolContent(result);
    const first = items[0] ?? {};
    return {
      ok: true, source: 'Shopify Global Catalog MCP (keyless)', action, productId,
      product: first,
      note: 'Read only. To buy, create a cart at the selling store (pass the product\'s shop) and open the checkout URL the merchant serves; the buyer finishes and pays there.',
    };
  }
  if (action === 'cart') {
    // The cart takes the VARIANT gid (gid://shopify/ProductVariant/...) as
    // the item id — the product gid (gid://shopify/p/...) is not purchasable.
    const itemId = optStr(input, 'variantId') ?? reqStr(input, 'productId', 'the variant id from a search result (variantId).');
    const shop = reqStr(input, 'shop', 'the selling store\'s domain from the search result (e.g. example.myshopify.com).');
    const quantity = optUint(input.quantity, 'quantity', 1, 1, 99);
    const result = await shopMcpCall(shopStoreEndpoint(shop), 'create_cart', {
      cart: { line_items: [{ item: { id: itemId }, quantity }] },
    });
    const items = shopToolContent(result);
    const first = items[0] ?? {};
    return {
      ok: true, source: 'Shopify store UCP (keyless)', action, itemId, shop, quantity,
      cart: first,
      checkoutUrl: strOf(first, ['checkoutUrl', 'checkout_url']) || null,
      note: 'Cart created at the selling store. Checkout is a buyer-confirmed handoff: open the checkout URL and the buyer finishes and pays on the merchant\'s checkout page. This tool never completes a checkout and never holds payment credentials.',
    };
  }
  if (action === 'checkout') {
    const cartId = reqStr(input, 'cartId', 'the cart id from a cart result.');
    const shop = reqStr(input, 'shop', 'the selling store\'s domain from the search result (e.g. example.myshopify.com).');
    const result = await shopMcpCall(shopStoreEndpoint(shop), 'create_checkout', {
      checkout: { cart_id: cartId },
    });
    const items = shopToolContent(result);
    const first = items[0] ?? {};
    return {
      ok: true, source: 'Shopify store UCP (keyless)', action, cartId, shop,
      checkout: first,
      checkoutUrl: strOf(first, ['checkoutUrl', 'checkout_url', 'webUrl', 'url']) || null,
      note: 'Checkout created — this is a handoff, not a purchase. The buyer opens the checkout URL, signs in with Shop if asked, and pays on the merchant\'s checkout page. This tool never completes a checkout and never holds payment credentials.',
    };
  }
  throw new ApiError(400, 'invalid_params', 'action must be search, product, cart, or checkout.', { field: 'action' });
}

// ---------------------------------------------------------------- Meta Ads

const META_GRAPH = 'https://graph.facebook.com/v27.0';
const META_MAX_DAILY_BUDGET_USD = 100;

function metaConfigured(): boolean {
  return typeof process.env.META_ADS_SYSTEM_USER_TOKEN === 'string' && process.env.META_ADS_SYSTEM_USER_TOKEN.trim() !== '';
}

function metaHeaders(): Record<string, string> {
  return { authorization: `Bearer ${process.env.META_ADS_SYSTEM_USER_TOKEN as string}` };
}

function metaAccount(input: Record<string, unknown>): string {
  const raw = reqStr(input, 'adAccountId', 'the Meta ad account id (digits, with or without the act_ prefix).').replace(/^act_/, '');
  if (!/^\d+$/.test(raw)) throw new ApiError(400, 'invalid_params', 'adAccountId must be the numeric ad account id.', { field: 'adAccountId' });
  return `act_${raw}`;
}

export async function metaAds(_ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!metaConfigured()) {
    throw new ApiError(
      503,
      'meta_ads_not_configured',
      'Meta Ads is not configured yet — Polypad needs an Employee system-user token with ads_read + ads_management. Until Jon adds META_ADS_SYSTEM_USER_TOKEN, this tool cannot read or draft ads.',
    );
  }
  const headers = metaHeaders();
  const account = metaAccount(input);
  const action = (optStr(input, 'action') ?? 'insights').toLowerCase();

  if (action === 'insights') {
    const preset = optStr(input, 'datePreset') ?? 'last_30d';
    const qs = new URLSearchParams({
      fields: 'spend,impressions,clicks,ctr,cpc,reach,actions',
      date_preset: preset,
      access_token: process.env.META_ADS_SYSTEM_USER_TOKEN as string,
    });
    const out = asObj(await fetchJson(`${META_GRAPH}/${account}/insights?${qs.toString()}`, 'Meta Ads', 'meta_ads_unavailable', headers));
    const rows = arrOf(out, ['data']).map((r) => {
      const o = asObj(r);
      return {
        spend: numOf(o, ['spend']), impressions: numOf(o, ['impressions']), clicks: numOf(o, ['clicks']),
        ctr: numOf(o, ['ctr']), cpc: numOf(o, ['cpc']), reach: numOf(o, ['reach']),
        dateStart: strOf(o, ['date_start']), dateStop: strOf(o, ['date_stop']),
      };
    });
    return { ok: true, source: 'Meta Ads (system-user token)', action, account, datePreset: preset, insights: rows, count: rows.length };
  }
  if (action === 'campaigns' || action === 'adsets' || action === 'ads') {
    const edge = action === 'campaigns' ? 'campaigns' : action === 'adsets' ? 'adsets' : 'ads';
    const fields = action === 'campaigns'
      ? 'id,name,status,objective,daily_budget,created_time'
      : action === 'adsets' ? 'id,name,status,campaign_id,daily_budget,created_time' : 'id,name,status,campaign_id,adset_id,created_time';
    const qs = new URLSearchParams({ fields, limit: String(optUint(input.limit, 'limit', 20, 1, 100)), access_token: process.env.META_ADS_SYSTEM_USER_TOKEN as string });
    const out = asObj(await fetchJson(`${META_GRAPH}/${account}/${edge}?${qs.toString()}`, 'Meta Ads', 'meta_ads_unavailable', headers));
    const rows = arrOf(out, ['data']).map((r) => {
      const o = asObj(r);
      return {
        id: strOf(o, ['id']), name: strOf(o, ['name']), status: strOf(o, ['status']),
        objective: strOf(o, ['objective']), dailyBudget: numOf(o, ['daily_budget']),
        campaignId: strOf(o, ['campaign_id']), adsetId: strOf(o, ['adset_id']),
        createdTime: strOf(o, ['created_time']),
      };
    });
    return { ok: true, source: 'Meta Ads (system-user token)', action, account, items: rows, count: rows.length };
  }
  if (action === 'draft_campaign' || action === 'draft_adset' || action === 'draft_ad') {
    if (input.confirmDraft !== true) {
      throw new ApiError(400, 'invalid_params', 'Drafts need confirmDraft=true — the draft is created paused and a human activates it. Set confirmDraft to true only after the human approved the draft.', { field: 'confirmDraft' });
    }
    const dailyBudgetUsd = optUint(input.dailyBudgetUsd, 'dailyBudgetUsd', 10, 1, META_MAX_DAILY_BUDGET_USD);
    if (action === 'draft_campaign') {
      const name = reqStr(input, 'name', 'a name for the draft campaign.');
      const objective = optStr(input, 'objective') ?? 'OUTCOME_TRAFFIC';
      const out = asObj(await fetchForm(`${META_GRAPH}/${account}/campaigns`, 'Meta Ads', 'meta_ads_unavailable', headers, {
        name, objective, status: 'PAUSED', special_ad_categories: '[]',
        access_token: process.env.META_ADS_SYSTEM_USER_TOKEN as string,
      }));
      return {
        ok: true, source: 'Meta Ads (system-user token)', action, account,
        campaignId: strOf(out, ['id']), name, objective, status: 'PAUSED',
        note: 'DRAFT ONLY — the campaign was created PAUSED. A human activates it in Ads Manager. No spend happens from this call.',
      };
    }
    if (action === 'draft_adset') {
      const campaignId = reqStr(input, 'campaignId', 'the draft campaign id.');
      const name = reqStr(input, 'name', 'a name for the draft ad set.');
      const targeting = optStr(input, 'targetingJson');
      let targetingObj: Obj = { geo_locations: { countries: ['US'] } };
      if (targeting) {
        try { targetingObj = asObj(JSON.parse(targeting)); } catch {
          throw new ApiError(400, 'invalid_params', 'targetingJson must be valid JSON.', { field: 'targetingJson' });
        }
      }
      const out = asObj(await fetchForm(`${META_GRAPH}/${account}/adsets`, 'Meta Ads', 'meta_ads_unavailable', headers, {
        name, campaign_id: campaignId, status: 'PAUSED',
        daily_budget: String(dailyBudgetUsd * 100),
        targeting: JSON.stringify(targetingObj),
        billing_event: 'IMPRESSIONS', optimization_goal: 'LINK_CLICKS',
        access_token: process.env.META_ADS_SYSTEM_USER_TOKEN as string,
      }));
      return {
        ok: true, source: 'Meta Ads (system-user token)', action, account,
        adsetId: strOf(out, ['id']), name, campaignId, dailyBudgetUsd, status: 'PAUSED',
        note: `DRAFT ONLY — the ad set was created PAUSED with a $${dailyBudgetUsd}/day cap. A human activates it in Ads Manager. No spend happens from this call.`,
      };
    }
    // draft_ad
    const adsetId = reqStr(input, 'adsetId', 'the draft ad set id.');
    const name = reqStr(input, 'name', 'a name for the draft ad.');
    const creativeId = reqStr(input, 'creativeId', 'an existing ad creative id (creatives are made in Ads Manager or with draft_creative — this tool does not upload media).');
    const out = asObj(await fetchForm(`${META_GRAPH}/${account}/ads`, 'Meta Ads', 'meta_ads_unavailable', headers, {
      name, adset_id: adsetId, creative: JSON.stringify({ creative_id: creativeId }), status: 'PAUSED',
      access_token: process.env.META_ADS_SYSTEM_USER_TOKEN as string,
    }));
    return {
      ok: true, source: 'Meta Ads (system-user token)', action, account,
      adId: strOf(out, ['id']), name, adsetId, status: 'PAUSED',
      note: 'DRAFT ONLY — the ad was created PAUSED. A human activates it in Ads Manager. No spend happens from this call.',
    };
  }
  throw new ApiError(400, 'invalid_params', 'action must be insights, campaigns, adsets, ads, draft_campaign, draft_adset, or draft_ad.', { field: 'action' });
}
