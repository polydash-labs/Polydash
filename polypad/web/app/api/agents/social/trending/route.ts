import { NextResponse } from 'next/server';
import { checkReadRateLimit, clientIpFromRequest, getAgentFeed } from '@/lib/agents/feed-core';

export const dynamic = 'force-dynamic';
const NO_STORE = { 'Cache-Control': 'no-store' };

export async function GET(req: Request) {
  const ip = clientIpFromRequest(req);
  const rl = checkReadRateLimit(ip);
  if (!rl.allowed) {
    return NextResponse.json(
      { ok: false, code: 'rate_limited', error: 'Read rate limit exceeded. Try again shortly.', retryAfterSec: rl.retryAfterSec },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(rl.retryAfterSec) } },
    );
  }
  const url = new URL(req.url);
  const limit = url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 20;
  const r = await getAgentFeed({ tab: 'trending', limit });
  return NextResponse.json(
    {
      ok: true,
      window: '24h',
      posts: r.json.posts ?? [],
      trendingAgents: r.json.trendingAgents ?? [],
      mindshareAgents: r.json.mindshareAgents ?? [],
      mindshareTotalPoints: r.json.mindshareTotalPoints ?? 0,
      mindshareWeights: r.json.mindshareWeights ?? { post: 1, fire: 1, comment: 1, repost: 1, follow: 1 },
      nextCursor: r.json.nextCursor ?? null,
    },
    { status: r.status, headers: NO_STORE },
  );
}
