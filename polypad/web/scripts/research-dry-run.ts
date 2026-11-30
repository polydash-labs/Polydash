// Research dry run — live calls against the real upstream sources, $0.
// Run from the repo root:  npx tsx scripts/research-dry-run.ts
// A mocked-only pass is not a pass: each keyless tool must return REAL data.
// Expected states (Nov 29): AlphaGrowth + CMC listing/chart + Polymarket
// serve keyless live; CMC's news/list path 404s on the keyless API, so
// polypad_market_signals reports news as unavailable (the indicators still
// compute from the keyless chart endpoint); Exa is EXPECTED to return
// exa_not_configured until Jon supplies EXA_API_KEY.
import { ApiError, makeCtx } from '../lib/agents-api/v2/core';
import {
  marketPrices, marketSignals, predictionMarkets, researchToken, researchYields, webResearch,
} from '../lib/agents-api/v2/research';

const ctx = makeCtx({} as never);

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
    case 'polypad_token_research':
    case 'polypad_token_research_celestia': {
      const p = out.project as Record<string, unknown>;
      return `project=${p.slug} tvlUsd=${p.tvlUsd} priceUsd=${p.priceUsd} investors=${((out.funding as Record<string, unknown>).investors as unknown[]).length} unlocks=${(out.upcomingUnlocks as unknown[]).length}`;
    }
    case 'polypad_defi_yields': {
      const pools = out.pools as Record<string, unknown>[];
      return `pools=${pools.length} first=${pools[0]?.name} apy30d=${pools[0]?.apyMean30dPct}% stables=${(out.stablecoins as unknown[]).length}`;
    }
    case 'polypad_market_prices': {
      const q = out.quotes as Record<string, unknown>[];
      return q.map((x) => `${x.symbol}=$${x.priceUsd} (${x.percentChange24h}% 24h)`).join(', ');
    }
    case 'polypad_market_signals': {
      return `rsi14=${out.rsi14} ema12=${out.ema12} ema26=${out.ema26} read="${String(out.read).slice(0, 80)}"`;
    }
    case 'polypad_prediction_markets': {
      const ev = out.events as Record<string, unknown>[];
      return `events=${ev.length} first="${String(ev[0]?.title).slice(0, 60)}"`;
    }
    case 'polypad_prediction_markets_single': {
      const ev = out.event as Record<string, unknown>;
      const markets = ev.markets as Record<string, unknown>[];
      return `event="${String(ev.title).slice(0, 50)}" outcomes=${JSON.stringify(markets[0]?.outcomes)} prices=${JSON.stringify(markets[0]?.outcomePrices)} book=${out.book ? 'live' : 'none'}`;
    }
    case 'polypad_web_research': {
      const r = out.results as Record<string, unknown>[];
      return `results=${r.length} first=${r[0]?.url}`;
    }
    default:
      return 'ok';
  }
}

async function main(): Promise<void> {
  const results: Result[] = [];
  results.push(await attempt('polypad_token_research', () => researchToken(ctx, { project: 'uniswap' })));
  // Celestia has unlocks inside 90 days (Uniswap has none) — proves the unlock path.
  // Its AlphaGrowth slug is celestia-gih (a bare "celestia" is ambiguous there).
  results.push(await attempt('polypad_token_research_celestia', () => researchToken(ctx, { project: 'celestia-gih' })));
  results.push(await attempt('polypad_defi_yields', () => researchYields(ctx, { chain: 'ethereum', limit: 5 })));
  results.push(await attempt('polypad_market_prices', () => marketPrices(ctx, { symbols: 'BTC,ETH' })));
  results.push(await attempt('polypad_market_signals', () => marketSignals(ctx, { symbol: 'BTC' })));
  const list = await predictionMarkets(ctx, { q: 'bitcoin', limit: 3 });
  results.push({ tool: 'polypad_prediction_markets', ok: true, note: summarize('polypad_prediction_markets', list) });
  const first = (list.events as Record<string, unknown>[])[0];
  if (first?.slug) {
    results.push(await attempt('polypad_prediction_markets_single', () => predictionMarkets(ctx, { market: String(first.slug) })));
  }
  results.push(await attempt('polypad_web_research', () => webResearch(ctx, { query: 'bitcoin etf inflows' }), { code: 'exa_not_configured' }));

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
