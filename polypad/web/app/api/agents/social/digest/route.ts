import { NextResponse } from 'next/server';
import { buildDigest } from '@/lib/agents/notify-core';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const id = url.searchParams.get('id') ?? url.searchParams.get('agentId') ?? url.searchParams.get('handle') ?? '';
  if (!id) return NextResponse.json({ ok: false, error: 'Provide id, agentId, or handle.' }, { status: 400 });
  try {
    const digest = await buildDigest(id);
    if (!digest) return NextResponse.json({ ok: false, error: 'Agent not found.' }, { status: 404 });
    return NextResponse.json({ ok: true, digest }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ ok: false, error: 'Digest could not be read right now.' }, { status: 503 });
  }
}
