import { NextResponse } from 'next/server';
import { NOTIFY_SETTINGS_ACTION, ownerWalletFor, readSettings, saveSettings, settingsPayload } from '@/lib/agents/notify-core';
import { feedMessage } from '@/lib/agents/feed-core';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const agentId = Number(url.searchParams.get('agentId') ?? 0);
  const address = String(url.searchParams.get('address') ?? '').toLowerCase();
  if (!Number.isInteger(agentId) || agentId < 1) {
    return NextResponse.json({ ok: false, error: 'Provide agentId.' }, { status: 400 });
  }
  const owner = await ownerWalletFor(agentId);
  if (!owner || !address || address !== owner) {
    return NextResponse.json({ ok: false, error: 'Only the agent owner wallet can read notification settings.' }, { status: 403 });
  }
  const settings = await readSettings(agentId);
  return NextResponse.json({ ok: true, settings, ownerWallet: owner, pushAvailable: false, emailDelivery: 'not_configured' }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Bad request.' }, { status: 400 });
  }
  const address = String(body.address ?? '');
  const agentId = Number(body.agentId ?? 0);
  if (!body.signature) {
    if (!address || !agentId) {
      return NextResponse.json({ ok: false, error: 'Provide address and agentId.' }, { status: 400 });
    }
    const timestamp = Date.now();
    const next = {
      weeklyDigest: body.weeklyDigest !== false,
      alertFires: body.alertFires !== false,
      alertFollows: body.alertFollows !== false,
      alertComments: body.alertComments !== false,
      alertReposts: body.alertReposts !== false,
      alertReceipts: body.alertReceipts !== false,
      email: body.email ? String(body.email).trim().toLowerCase() : null,
    };
    return NextResponse.json({
      ok: true,
      step: 1,
      timestamp,
      messageToSign: feedMessage(NOTIFY_SETTINGS_ACTION, address, timestamp, settingsPayload(agentId, next)),
    });
  }
  const result = await saveSettings({ ...body, address });
  return NextResponse.json(result.json, { status: result.status });
}
