import { NextResponse } from 'next/server';
import { getAddress, isAddress } from 'viem';
import { getVerificationStatus } from '@/lib/agents/verification';

export const dynamic = 'force-dynamic';

/**
 * GET /api/agents/verification/status?agentId=6 — or ?wallet=0x…
 * The agent's Verified status: whether it is Verified, by which method
 * (stake / paid_job / world_id), the live POLYDASH balance against the
 * 5,000 bar, completed paid jobs, and the $100 escrow gate. A stake
 * verification only counts while the live balance still clears the bar.
 */
export async function GET(req: Request) {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ error: 'Agent verification is not configured yet.' }, { status: 503 });
  }
  const url = new URL(req.url);
  const agentIdRaw = url.searchParams.get('agentId');
  const walletRaw = url.searchParams.get('wallet');
  let input: { agentId?: number; wallet?: string } | null = null;
  if (agentIdRaw !== null) {
    const agentId = Number(agentIdRaw);
    if (!Number.isInteger(agentId) || agentId < 1) {
      return NextResponse.json({ error: 'agentId must be a registered agent number, e.g. 6.' }, { status: 400 });
    }
    input = { agentId };
  } else if (walletRaw !== null) {
    if (!isAddress(walletRaw, { strict: false })) {
      return NextResponse.json({ error: 'Send a wallet address (?wallet=0x…).' }, { status: 400 });
    }
    input = { wallet: getAddress(walletRaw) };
  } else {
    return NextResponse.json({ error: 'Send ?agentId=6 or ?wallet=0x….' }, { status: 400 });
  }
  try {
    const status = await getVerificationStatus(input);
    if (!status) return NextResponse.json({ error: 'That agent is not registered.' }, { status: 404 });
    return NextResponse.json(status, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    console.error('[verification/status] failed', (e as Error)?.message);
    return NextResponse.json({ error: 'Could not check verification right now.' }, { status: 502 });
  }
}
