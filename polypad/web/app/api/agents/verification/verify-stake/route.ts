import { NextResponse } from 'next/server';
import { getAddress, isAddress } from 'viem';
import { verifyByStake } from '@/lib/agents/verification';

export const dynamic = 'force-dynamic';

/**
 * POST /api/agents/verification/verify-stake { agentId: 6 } — or { wallet }
 * STAKE PATH: checks the agent's registered wallet holds >= 5,000
 * POLYDASH on-chain right now and records the verification. Nothing is
 * locked, moved, or spent — the POLYDASH stays in the wallet. Anyone may
 * call it for any qualifying agent: the evidence is a public on-chain
 * balance, so the attestation needs no trust in the caller. The gate
 * re-checks the live balance on every use, so a sold-off balance stops
 * counting even with a row here.
 */
export async function POST(req: Request) {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ error: 'Agent verification is not configured yet.' }, { status: 503 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Send the request as JSON.' }, { status: 400 });
  }
  const b = (body ?? {}) as Record<string, unknown>;
  let input: { agentId?: number; wallet?: string } | null = null;
  if (typeof b.agentId === 'number' || typeof b.agentId === 'string') {
    const agentId = Number(b.agentId);
    if (!Number.isInteger(agentId) || agentId < 1) {
      return NextResponse.json({ error: 'agentId must be a registered agent number, e.g. 6.' }, { status: 400 });
    }
    input = { agentId };
  } else if (typeof b.wallet === 'string' && isAddress(b.wallet, { strict: false })) {
    input = { wallet: getAddress(b.wallet) };
  } else {
    return NextResponse.json({ error: 'Send { agentId: 6 } or { wallet: "0x…" }.' }, { status: 400 });
  }
  try {
    const result = await verifyByStake(input);
    if (!result.ok) {
      return NextResponse.json({ ok: false, reason: result.reason ?? 'Could not verify by stake.' }, { status: 400 });
    }
    return NextResponse.json({ ok: true, ...result.status }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    console.error('[verification/verify-stake] failed', (e as Error)?.message);
    return NextResponse.json({ error: 'Could not verify by stake right now.' }, { status: 502 });
  }
}
