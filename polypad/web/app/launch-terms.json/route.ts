import { defaultCtx } from '@/lib/agents-api/v2/core';
import { launchTerms } from '@/lib/agents-api/v2/launch-terms';
import { visibleTools } from '@/lib/agents-api/v2/tools';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEADERS = {
  'access-control-allow-origin': '*',
  // Values are read on-chain at request time and cached 5 minutes per instance; the CDN may hold them 5 minutes too.
  'cache-control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
};

/** GET /launch-terms.json — Polypad launch terms read from the live Robinhood Chain contracts, each value with its source. */
export async function GET() {
  try {
    const terms = await launchTerms(defaultCtx(), visibleTools().map((t) => t.name));
    return Response.json(terms, { headers: HEADERS });
  } catch {
    return Response.json(
      { ok: false, error: { code: 'chain_unavailable', message: 'Could not read the launch contracts on Robinhood Chain right now. No values are returned rather than guessed. Try again shortly.' } },
      { status: 503, headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' } },
    );
  }
}
