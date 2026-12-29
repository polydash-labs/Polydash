import { NextResponse } from 'next/server';
import { PASSPORT_PIN_ACTION, passportPinPayload, pinPassportHighlight } from '@/lib/agents/passport-core';
import { feedMessage } from '@/lib/agents/feed-core';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Bad request.' }, { status: 400 });
  }
  const address = String(body.address ?? body.from ?? '');
  const agentId = Number(body.agentId ?? 0);
  const itemId = String(body.itemId ?? '');
  if (!body.signature) {
    if (!address || !agentId || !itemId) {
      return NextResponse.json({ ok: false, error: 'Provide address, agentId, and itemId.' }, { status: 400 });
    }
    const timestamp = Date.now();
    return NextResponse.json({
      ok: true,
      step: 1,
      timestamp,
      messageToSign: feedMessage(PASSPORT_PIN_ACTION, address, timestamp, passportPinPayload(agentId, itemId)),
      instructions: 'Sign messageToSign with personal_sign using the owner wallet, then resubmit with signature and timestamp within 5 minutes.',
    });
  }
  const result = await pinPassportHighlight({ ...body, address });
  return NextResponse.json(result.json, { status: result.status });
}
