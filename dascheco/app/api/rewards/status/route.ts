import { NextResponse } from 'next/server'
import { prisma } from '../../../../lib/db'

export const dynamic = 'force-dynamic'

export async function GET() {
  const live = await prisma.rewardRound.findFirst({ where: { status: 'live' }, orderBy: { publishedAt: 'desc' } })
  if (!live) return NextResponse.json({ live: null })
  const [qualified, claimed] = await Promise.all([
    prisma.rewardAllocation.count({ where: { roundId: live.id } }),
    prisma.rewardAllocation.count({ where: { roundId: live.id, status: 'claimed' } }),
  ])
  return NextResponse.json({
    live: {
      id: live.id,
      windowStart: live.windowStart,
      windowEnd: live.windowEnd,
      publishedAt: live.publishedAt,
      totalAmountWei: live.totalAmountWei,
      tokenSymbol: live.tokenSymbol,
      qualified,
      claimed,
    },
  })
}
