import { defaultCtx } from '@/lib/agents-api/v2/core';
import { buildLlmsTxt } from '@/lib/agents-api/v2/discovery';
import { launchTerms } from '@/lib/agents-api/v2/launch-terms';
import { visibleTools } from '@/lib/agents-api/v2/tools';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /llms.txt — plain-text summary and key links. Launch numbers are included only when the live chain read succeeds. */
export async function GET() {
  let terms = null;
  try {
    terms = await launchTerms(defaultCtx(), visibleTools().map((t) => t.name));
  } catch {
    terms = null;
  }
  return new Response(buildLlmsTxt(terms), {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300, s-maxage=300' },
  });
}
