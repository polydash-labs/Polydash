import { NextResponse } from 'next/server';
import { isAddress, recoverMessageAddress, type Hex } from 'viem';
import { prisma } from '@/lib/db';
import { feedMessage } from '@/lib/agents/feed-core';
import { buildDigest, checkSettingsAuth, ownerWalletFor, readSettings } from '@/lib/agents/notify-core';
import { ensureEmailColumns, sendDigestEmail, unsubscribeUrlFor } from '@/lib/agents/notify-email';

export const dynamic = 'force-dynamic';

const ACTION = 'notify_test';

function payload(agentId: number): string {
  return 'Test digest: ' + agentId;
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
  if (!isAddress(address) || !Number.isInteger(agentId) || agentId < 1) {
    return NextResponse.json({ ok: false, error: 'Provide address and agentId.' }, { status: 400 });
  }
  if (!body.signature) {
    const timestamp = Date.now();
    return NextResponse.json({
      ok: true,
      step: 1,
      timestamp,
      messageToSign: feedMessage(ACTION, address, timestamp, payload(agentId)),
    });
  }
  const timestamp = Number(body.timestamp ?? 0);
  const signature = String(body.signature ?? '');
  if (!/^0x[0-9a-fA-F]+$/.test(signature)) {
    return NextResponse.json({ ok: false, error: 'Missing or malformed wallet signature.' }, { status: 401 });
  }
  let signer: string;
  try {
    signer = await recoverMessageAddress({
      message: feedMessage(ACTION, address, timestamp, payload(agentId)),
      signature: signature as Hex,
    });
  } catch {
    return NextResponse.json({ ok: false, error: 'Signature could not be verified.' }, { status: 401 });
  }
  if (signer.toLowerCase() !== address.toLowerCase()) {
    return NextResponse.json({ ok: false, error: 'Signature does not match wallet.' }, { status: 401 });
  }
  const owner = await ownerWalletFor(agentId);
  const auth = checkSettingsAuth({ signer, ownerWallet: owner, timestamp });
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error, code: auth.code }, { status: auth.status });

  try {
    await ensureEmailColumns();
    const settings = await readSettings(agentId);
    if (!settings.email) {
      return NextResponse.json({ ok: false, error: 'Save an email address before sending a test digest.' }, { status: 400 });
    }
    const rows = await prisma.$queryRawUnsafe<Array<{ lastTestAt: Date | null }>>(
      'SELECT "lastTestAt" FROM "AgentOwnerNotifySettings" WHERE "agentId" = $1',
      agentId,
    );
    const last = rows[0]?.lastTestAt ? new Date(rows[0].lastTestAt).getTime() : 0;
    if (last && Date.now() - last < 10 * 60_000) {
      return NextResponse.json({ ok: false, error: 'A test digest was sent recently. Try again in 10 minutes.' }, { status: 429 });
    }
    const digest = await buildDigest(String(agentId));
    if (!digest) return NextResponse.json({ ok: false, error: 'Agent not found.' }, { status: 404 });
    const url = await unsubscribeUrlFor(agentId);
    const result = await sendDigestEmail(settings.email, digest, url);
    if (!result.sent) {
      return NextResponse.json({ ok: false, error: 'The test digest was not sent.', reason: result.reason }, { status: 503 });
    }
    await prisma.$executeRawUnsafe(
      'UPDATE "AgentOwnerNotifySettings" SET "lastTestAt" = CURRENT_TIMESTAMP WHERE "agentId" = $1',
      agentId,
    );
    return NextResponse.json({ ok: true, sent: true });
  } catch {
    return NextResponse.json({ ok: false, error: 'The test digest could not be sent right now.' }, { status: 503 });
  }
}
