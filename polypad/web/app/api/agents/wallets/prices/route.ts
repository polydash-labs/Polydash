import { NextResponse } from 'next/server';
import { getEthUsd } from '@/lib/eth-price';
import { getPolydashUsdForTopup } from '@/lib/credits/pricing';

export const dynamic = 'force-dynamic';

/**
 * Wallet prices for the checking-account view: ETH/USD (Coinbase spot),
 * POLYDASH/USD (the one live on-chain V4 pool price via StateView — never
 * CoinGecko, never DexScreener), USDG = $1 by construction. A null
 * polydashUsd means "price unavailable right now" — the UI shows that,
 * never a guessed price and never a $0 presented as a real price.
 */
export async function GET() {
  const [ethUsd, polydashUsd] = await Promise.all([getEthUsd(), getPolydashUsdForTopup()]);
  return NextResponse.json({ ethUsd, polydashUsd: polydashUsd > 0 ? polydashUsd : null, usdgUsd: 1 });
}
