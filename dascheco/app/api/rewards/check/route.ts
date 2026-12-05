import { NextResponse } from 'next/server'
import { prisma } from '../../../../lib/db'
import { isAddr } from '../../../../lib/rewards/chain'
import { clientIp, rateLimit, tooMany } from '../../../../lib/security'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  if (!rateLimit(`check:${clientIp(req)}`, 30, 60_000)) return tooMany()
  const wallet = new URL(req.url).searchParams.get('wallet')?.trim() || ''
  if (!isAddr(wallet)) return NextResponse.json({ error: 'Enter a valid wallet address (0x…)' }, { status: 400 })
  const live = await prisma.rewardRound.findFirst({ where: { status: 'live' }, orderBy: { publishedAt: 'desc' } })
  if (!live) return NextResponse.json({ live: false })
  const alloc = await prisma.rewardAllocation.findUnique({
    where: { roundId_wallet: { roundId: live.id, wallet: wallet.toLowerCase() } },
  })
  return NextResponse.json({
    live: true,
    round: { windowStart: live.windowStart, windowEnd: live.windowEnd, tokenSymbol: live.tokenSymbol, tokenDecimals: live.tokenDecimals },
    allocation: alloc
      ? {
          amountWei: alloc.amountWei,
          volume: alloc.volume,
          buyVolume: alloc.buyVolume,
          sellVolume: alloc.sellVolume,
          buyCount: alloc.buyCount,
          sellCount: alloc.sellCount,
          status: alloc.status,
          claimTx: alloc.claimTx,
        }
      : null,
  })
}
