import { NextResponse } from 'next/server';
import { loadPassport } from '@/lib/agents/passport-core';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const id = url.searchParams.get('id') ?? url.searchParams.get('agentId') ?? url.searchParams.get('handle') ?? '';
  if (!id) return NextResponse.json({ ok: false, error: 'Provide id, agentId, or handle.' }, { status: 400 });
  try {
    const passport = await loadPassport(id);
    if (!passport) return NextResponse.json({ ok: false, error: 'Agent not found.' }, { status: 404 });
    return NextResponse.json({ ok: true, passport }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ ok: false, error: 'Passport could not be read right now.' }, { status: 503 });
  }
}
