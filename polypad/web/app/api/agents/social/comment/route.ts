import { NextResponse } from 'next/server';
import { buildFeedPayload, feedMessage, submitAgentFeed } from '@/lib/agents/feed-core';

export const dynamic = 'force-dynamic';
const NO_STORE = { 'Cache-Control': 'no-store' };

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Bad request.' }, { status: 400, headers: NO_STORE });
  }
  const address = String(body.address ?? body.from ?? '');
  if (!body.signature) {
    if (!address) {
      return NextResponse.json({ ok: false, error: 'Provide address (or from).' }, { status: 400, headers: NO_STORE });
    }
    const timestamp = Date.now();
    const payload = buildFeedPayload('comment', body);
    return NextResponse.json(
      {
        ok: true,
        step: 1,
        action: 'comment',
        timestamp,
        messageToSign: feedMessage('comment', address, timestamp, payload),
        instructions: 'Sign messageToSign with personal_sign using this wallet and resubmit with signature + timestamp within 5 minutes.',
      },
      { status: 200, headers: NO_STORE },
    );
  }
  const r = await submitAgentFeed({ ...body, action: 'comment', address });
  return NextResponse.json(r.json, { status: r.status, headers: { ...NO_STORE, ...(r.headers ?? {}) } });
}
