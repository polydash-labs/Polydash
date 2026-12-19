// +10 dry run — live calls against the real upstream sources, $0.
// Run from the repo root:  npx tsx scripts/plus10-dry-run.ts
// A mocked-only pass is not a pass: each keyless tool must return REAL data.
// Expected states (Nov 29): Kraken markets + paper sim + Chainlink feeds
// serve keyless live; Shopify Shop MCP is keyless but the VM's egress may
// block the MCP handshake — if it fails here, the Production tools/call
// check is authoritative (the call runs server-side on Vercel). Dune,
// Stripe, Meta Ads, model backends, Slack, and Notion are EXPECTED to
// return *_not_configured until Jon supplies their keys.
import { ApiError, defaultClient, makeCtx } from '../lib/agents-api/v2/core';
import { chainlinkPrices, duneAnalytics, krakenMarkets, krakenPaperTrade } from '../lib/agents-api/v2/markets';
import { metaAds, shopSearch, stripeReads } from '../lib/agents-api/v2/commerce';
import { modelAsk, notionSearch, slackSearch } from '../lib/agents-api/v2/ops';

const ctx = makeCtx(defaultClient());

type Result = { tool: string; ok: boolean; note: string };

async function attempt(tool: string, fn: () => Promise<Record<string, unknown>>, expect?: { code: string }): Promise<Result> {
  try {
    const out = await fn();
    if (expect) return { tool, ok: false, note: `expected ${expect.code}, but the call SUCCEEDED — re-check the expectation` };
    return { tool, ok: true, note: summarize(tool, out) };
  } catch (e) {
    if (e instanceof ApiError && expect && e.code === expect.code) {
      return { tool, ok: true, note: `expected ${expect.code}: ${e.message.slice(0, 140)}` };
    }
    const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    return { tool, ok: false, note: msg.slice(0, 300) };
  }
}

function summarize(tool: string, out: Record<string, unknown>): string {
  switch (tool) {
    case 'polypad_kraken_markets_ticker': {
      return `pair=${out.pair} price=$${out.price} ask=$${out.ask} bid=$${out.bid} high24h=$${out.high24h} low24h=$${out.low24h}`;
    }
    case 'polypad_kraken_markets_book': {
      const asks = out.asks as Record<string, unknown>[];
      const bids = out.bids as Record<string, unknown>[];
      return `asks=${asks.length} bestAsk=$${asks[0]?.price} bids=${bids.length} bestBid=$${bids[0]?.price}`;
    }
    case 'polypad_kraken_markets_ohlc': {
      const c = out.candles as Record<string, unknown>[];
      return `candles=${c.length} lastClose=$${c[c.length - 1]?.close}`;
    }
    case 'polypad_kraken_markets_trades': {
      const t = out.trades as Record<string, unknown>[];
      return `trades=${t.length} last=$${t[t.length - 1]?.price} ${String(t[t.length - 1]?.side)}`;
    }
    case 'polypad_kraken_markets_futures': {
      const p = out.perps as Record<string, unknown>[];
      return `perps=${p.length} first=${p[0]?.symbol} mark=$${p[0]?.markPrice}`;
    }
    case 'polypad_kraken_paper_trade': {
      return `mode=${out.mode} pair=${out.pair} fill=$${out.fillPriceUsd} qty=${out.quantity} fee=$${out.feeUsd} pnl=${out.paperPnlUsd !== undefined ? `$${Number(out.paperPnlUsd).toFixed(2)} (${Number(out.paperPnlPct).toFixed(2)}%)` : 'n/a'}`;
    }
    case 'polypad_chainlink_prices_eth': {
      return `${String(out.label)}=$${out.priceUsd} age=${out.ageSeconds}s stale=${out.stale}`;
    }
    case 'polypad_chainlink_prices_aapl': {
      return `${String(out.label)}=$${out.priceUsd} age=${out.ageSeconds}s stale=${out.stale}`;
    }
    case 'polypad_chainlink_prices_list': {
      return `feeds=${out.count}`;
    }
    case 'polypad_shop_search': {
      const p = out.products as Record<string, unknown>[];
      return `products=${p.length} first="${String(p[0]?.title).slice(0, 50)}" price=${p[0]?.price} ${p[0]?.currency} shop=${p[0]?.shop} vendor=${p[0]?.vendor} variantId=${String(p[0]?.variantId ?? '').slice(0, 45)}`;
    }
    case 'polypad_shop_search_cart': {
      return `cart=${JSON.stringify(out.cart).slice(0, 80)} checkoutUrl=${out.checkoutUrl}`;
    }
    default:
      return 'ok';
  }
}

async function main(): Promise<void> {
  const results: Result[] = [];
  results.push(await attempt('polypad_kraken_markets_ticker', () => krakenMarkets(ctx, { pair: 'BTC', what: 'ticker' })));
  results.push(await attempt('polypad_kraken_markets_book', () => krakenMarkets(ctx, { pair: 'ETH', what: 'book', limit: 5 })));
  results.push(await attempt('polypad_kraken_markets_ohlc', () => krakenMarkets(ctx, { pair: 'BTC', what: 'ohlc', interval: 60, limit: 3 })));
  results.push(await attempt('polypad_kraken_markets_trades', () => krakenMarkets(ctx, { pair: 'BTC', what: 'trades', limit: 3 })));
  results.push(await attempt('polypad_kraken_markets_futures', () => krakenMarkets(ctx, { pair: 'BTC', what: 'futures', limit: 3 })));
  // Paper sim: buy $1,000 of BTC, then value it against a $55,000 entry.
  results.push(await attempt('polypad_kraken_paper_trade', () => krakenPaperTrade(ctx, { pair: 'BTC', side: 'buy', amountUsd: 1000, entryPriceUsd: 55000 })));
  results.push(await attempt('polypad_chainlink_prices_eth', () => chainlinkPrices(ctx, { feed: 'ETH' })));
  results.push(await attempt('polypad_chainlink_prices_aapl', () => chainlinkPrices(ctx, { feed: 'AAPL' })));
  results.push(await attempt('polypad_chainlink_prices_list', () => chainlinkPrices(ctx, {})));
  const shopList = await shopSearch(ctx, { action: 'search', q: 'running shoes', limit: 3 });
  results.push({ tool: 'polypad_shop_search', ok: true, note: summarize('polypad_shop_search', shopList) });
  // Cart at the real selling store from the search result (proves the
  // per-store UCP endpoint, not just the global catalog).
  const firstProduct = ((shopList.products as Record<string, unknown>[]) ?? [])[0];
  if (firstProduct?.variantId && firstProduct?.shop) {
    results.push(await attempt('polypad_shop_search_cart', () => shopSearch(ctx, { action: 'cart', variantId: String(firstProduct.variantId), shop: String(firstProduct.shop), quantity: 1 })));
  } else {
    results.push({ tool: 'polypad_shop_search_cart', ok: false, note: 'no product with a shop domain in the search result — cart not attempted' });
  }
  results.push(await attempt('polypad_hood_analytics', () => duneAnalytics(ctx, { question: 'top_tokens' }), { code: 'dune_not_configured' }));
  results.push(await attempt('polypad_stripe_reads', () => stripeReads(ctx, { what: 'balance' }), { code: 'stripe_not_configured' }));
  results.push(await attempt('polypad_meta_ads', () => metaAds(ctx, { adAccountId: '123', action: 'insights' }), { code: 'meta_ads_not_configured' }));
  // Locally this env-gates (no keys on the VM). NOTE: Production's Vercel
  // env already carries OPENAI_API_KEY, so the live tool answers via OpenAI
  // — verified live Nov 29 (17 tokens, then gpt-4o-mini; now gpt-6-luna). Gemini/Anthropic unset.
  results.push(await attempt('polypad_model_ask', () => modelAsk(ctx, { prompt: 'Hello' }), { code: 'model_not_configured' }));
  results.push(await attempt('polypad_slack_search', () => slackSearch(ctx, { q: 'launch' }), { code: 'slack_not_configured' }));
  results.push(await attempt('polypad_notion_search', () => notionSearch(ctx, { q: 'roadmap' }), { code: 'notion_not_configured' }));

  let failed = 0;
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.tool}: ${r.note}`);
    if (!r.ok) failed += 1;
  }
  console.log(failed === 0 ? '\nAll dry runs behaved as expected ($0 spent).' : `\n${failed} unexpected failure(s).`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e: unknown) => {
  console.error('dry run crashed:', e);
  process.exit(1);
});
