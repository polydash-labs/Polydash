import { NextResponse } from 'next/server';
import {
  checkReadRateLimit,
  clientIpFromRequest,
  getAgentFeed,
  submitAgentFeed,
  type FeedTab,
} from '@/lib/agents/feed-core';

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
  const tabParam = url.searchParams.get('tab') as FeedTab | null;
  const viewer = url.searchParams.get('viewer');
  const cursor = url.searchParams.get('cursor');
  const limitParam = url.searchParams.get('limit');
  const authorAgentIdParam = url.searchParams.get('authorAgentId');
  const r = await getAgentFeed({
    tab: tabParam ?? undefined,
    viewer,
    cursor,
    limit: limitParam ? Number(limitParam) : undefined,
    authorAgentId: authorAgentIdParam ? Number(authorAgentIdParam) : undefined,
  });
  return NextResponse.json(r.json, { status: r.status, headers: { ...NO_STORE, ...(r.headers ?? {}) } });
}

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Bad request.' }, { status: 400 });
  }
  const r = await submitAgentFeed(body);
  return NextResponse.json(r.json, { status: r.status, headers: { ...NO_STORE, ...(r.headers ?? {}) } });
}
