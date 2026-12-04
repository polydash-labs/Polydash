import { NextResponse } from 'next/server';
import { getProofSnapshot } from '@/lib/proof/server';

// Public JSON for the /proof page — the same snapshot the page renders,
// so Telegram / Grok surfaces and anyone else can pull the numbers
// programmatically and compare them with the page.
export const revalidate = 60;

export async function GET() {
  const snapshot = await getProofSnapshot();
  return NextResponse.json(snapshot, {
    headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=60' },
  });
}
