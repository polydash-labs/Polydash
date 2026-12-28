import { NextResponse } from 'next/server';
import { getAgentFeed, submitAgentFeed } from '@/lib/agents/feed-core';

export const dynamic = 'force-dynamic';
const NO_STORE = { 'Cache-Control': 'no-store' };

export async function GET() {
  const r = await getAgentFeed();
  return NextResponse.json(r.json, { status: r.status, headers: NO_STORE });
}

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Bad request.' }, { status: 400 });
  }
  const r = await submitAgentFeed(body);
  return NextResponse.json(r.json, { status: r.status, headers: NO_STORE });
}
