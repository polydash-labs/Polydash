// Stock-token dry run — live calls against the real upstream sources, $0.
// Run from the repo root:  npx tsx scripts/stock-tokens-dry-run.ts
// A mocked-only pass is not a pass: each read tool must return REAL data.
// Expected states (Nov 30): Robinhood Stock Token API is keyless and live
// (205 assets, /prices answers without auth); Chainlink stock feeds read
// on-chain via the public RPC; Velora quotes AAPL/USDg live; KyberSwap
// 429s from a shared egress IP and degrades — if it fails here, the
// Production tools/call check is authoritative (the call runs server-side
// on Vercel). The prepare call below only PREPARES (unsigned, never sent).
import { ApiError, defaultClient, makeCtx } from '../lib/agents-api/v2/core';
import {
  prepareStockTokenTrade, quoteStockTokenTrade, stockTokenAssets, stockTokenOverview,
  stockTokenPrices,
} from '../lib/agents-api/v2/stock-tokens';

const ctx = makeCtx(defaultClient());
const META = { ip: '127.0.0.1', client: 'dry-run', ref: 'dry-run', tier: 'free' as const, keyId: null };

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
    case 'polypad_stock_token_prices_aapl': {
      const row = (out.prices as Record<string, unknown>[])[0];
      const rhj = row.robinhood as Record<string, unknown>;
      const cl = row.chainlink as Record<string, unknown> | null;
      return `AAPL tokenBid=$${rhj.tokenBid} tokenAsk=$${rhj.tokenAsk} chainlink=$${cl?.priceUsd} spread=${row.spreadPct}%`;
    }
    case 'polypad_stock_token_prices_list': {
      return `covered=${out.count} totalTokens=${out.totalTokens}`;
    }
    case 'polypad_stock_token_overview': {
      const s = out.summary as Record<string, unknown>;
      return `rows=${out.count} totalTokens=${s.totalTokens} chainlinkCovered=${s.chainlinkCovered} halted=${s.haltedCount}`;
    }
    case 'polypad_stock_token_assets': {
      return `rows=${out.count} totalTokens=${out.totalTokens} first=${(out.rows as Record<string, unknown>[])[0]?.symbol}`;
    }
    case 'polypad_stock_token_assets_corp': {
      const rows = out.rows as Record<string, unknown>[];
      return `rows=${out.count} first=${rows[0]?.type} ${rows[0]?.symbol} ${rows[0]?.processDate}`;
    }
    case 'polypad_quote_stock_token_trade_buy': {
      const st = out.stockToken as Record<string, unknown>;
      const q = out.quote as Record<string, unknown>;
      return `buy $${st.amountUsd} ${st.symbol} @ $${st.priceUsd} best=${q.best} out=${q.bestAmountOutDisplay}`;
    }
    case 'polypad_prepare_stock_token_trade_buy': {
      const st = out.stockToken as Record<string, unknown>;
      const signing = out.signing as Record<string, unknown>;
      return `buy $${st.amountUsd} ${st.symbol} @ $${st.priceUsd} signing=${String(signing.url).slice(0, 60)}...`;
    }
    default:
      return JSON.stringify(out).slice(0, 200);
  }
}

async function main() {
  const results: Result[] = [];
  results.push(await attempt('polypad_stock_token_prices_aapl', () => stockTokenPrices(ctx, { symbol: 'AAPL' })));
  results.push(await attempt('polypad_stock_token_prices_list', () => stockTokenPrices(ctx, {})));
  results.push(await attempt('polypad_stock_token_overview', () => stockTokenOverview(ctx, {})));
  results.push(await attempt('polypad_stock_token_assets', () => stockTokenAssets(ctx, { limit: 5 })));
  results.push(await attempt('polypad_stock_token_assets_corp', () => stockTokenAssets(ctx, { what: 'corporate-actions', limit: 5 })));
  results.push(await attempt('polypad_quote_stock_token_trade_buy', () => quoteStockTokenTrade(ctx, { symbol: 'AAPL', side: 'buy', amountUsd: 10 })));
  results.push(await attempt(
    'polypad_prepare_stock_token_trade_buy',
    () => prepareStockTokenTrade(ctx, { from: '0x1111111111111111111111111111111111111111', symbol: 'AAPL', side: 'buy', amountUsd: 10 }, META),
    { code: 'insufficient_balance' },
  ));
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.tool}: ${r.note}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed === 0 ? '\nAll dry runs behaved as expected ($0 spent).' : `\n${failed} unexpected failure(s).`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
