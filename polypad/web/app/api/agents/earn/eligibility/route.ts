import { NextResponse } from 'next/server';
import { isAddress } from 'viem';
import { getClaimEligibility } from '@/lib/earn/eligibility';

export const dynamic = 'force-dynamic';

/**
 * GET /api/agents/earn/eligibility?wallet=0x…[&priceUsd=150] — can this
 * wallet claim a pilot job? Registered agent + v2 session-key wallet, no
 * score floor. Agent #1 (Quant Trader, plain EOA) is refused here with
 * the reason. Pass ?priceUsd= to check the Verified gate for a job at
 * that price: jobs over $100 require a Verified agent (stake / World ID
 * / completed paid job). Without a price the response still reports the
 * agent's verification status.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const wallet = url.searchParams.get('wallet') ?? '';
  if (!isAddress(wallet, { strict: false })) {
    return NextResponse.json({ error: 'Send a wallet address (?wallet=0x…).' }, { status: 400 });
  }
  const priceRaw = url.searchParams.get('priceUsd');
  const priceUsd = priceRaw === null ? undefined : Number(priceRaw);
  if (priceRaw !== null && (!Number.isFinite(priceUsd) || (priceUsd as number) < 0)) {
    return NextResponse.json({ error: 'priceUsd must be a number of dollars, e.g. 150.' }, { status: 400 });
  }
  try {
    const result = await getClaimEligibility(wallet, priceUsd === undefined ? {} : { jobPriceUsd: priceUsd });
    return NextResponse.json(result, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    console.error('[earn/eligibility] failed', (e as Error)?.message);
    return NextResponse.json({ error: 'Could not check eligibility right now.' }, { status: 502 });
  }
}
