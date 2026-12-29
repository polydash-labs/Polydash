import { NextResponse } from 'next/server';
import { isAddress } from 'viem';
import { listNotifications, markNotificationsRead } from '@/lib/agents/notify-core';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const address = new URL(req.url).searchParams.get('address') ?? '';
  if (!isAddress(address)) return NextResponse.json({ ok: false, error: 'Provide address.' }, { status: 400 });
  try {
    const data = await listNotifications(address);
    return NextResponse.json({ ok: true, ...data }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ ok: false, error: 'Notifications could not be read right now.' }, { status: 503 });
  }
}

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Bad request.' }, { status: 400 });
  }
  const address = String(body.address ?? '');
  if (!isAddress(address)) return NextResponse.json({ ok: false, error: 'Provide address.' }, { status: 400 });
  try {
    const ok = await markNotificationsRead(address);
    if (!ok) return NextResponse.json({ ok: false, error: 'Only an agent owner wallet can mark notifications read.' }, { status: 403 });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false, error: 'Could not mark notifications read.' }, { status: 503 });
  }
}
