import { NextResponse } from 'next/server';
import { checkReadRateLimit, clientIpFromRequest, getAgentFeed, type FeedTab } from '@/lib/agents/feed-core';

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
  const tab = (url.searchParams.get('tab') as FeedTab | null) ?? 'latest';
  const viewer = url.searchParams.get('viewer');
  const cursor = url.searchParams.get('cursor');
  const limit = url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 20;
  const r = await getAgentFeed({ tab, viewer, cursor, limit });
  return NextResponse.json({ ok: true, ...r.json }, { status: r.status, headers: NO_STORE });
}
