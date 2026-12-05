import { NextResponse } from 'next/server'
import { prisma } from '../../../../lib/db'
import { isAddr } from '../../../../lib/rewards/chain'
import { sendEth } from '../../../../lib/rewards/payout'
import { clientIp, rateLimit, tooMany } from '../../../../lib/security'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(req: Request) {
  if (!rateLimit(`claim:${clientIp(req)}`, 10, 60_000)) return tooMany()
  const { wallet: raw } = (await req.json().catch(() => ({}))) as { wallet?: string }
  const wallet = String(raw || '').trim().toLowerCase()
  if (!isAddr(wallet)) return NextResponse.json({ error: 'Enter a valid wallet address' }, { status: 400 })

  const live = await prisma.rewardRound.findFirst({ where: { status: 'live' }, orderBy: { publishedAt: 'desc' } })
  if (!live) return NextResponse.json({ error: 'There is no open reward round right now.' }, { status: 400 })

  const alloc = await prisma.rewardAllocation.findUnique({ where: { roundId_wallet: { roundId: live.id, wallet } } })
  if (!alloc || BigInt(alloc.amountWei) === 0n) return NextResponse.json({ error: 'This wallet has no reward this week.' }, { status: 400 })
  if (alloc.status === 'claimed') return NextResponse.json({ error: 'Already claimed.', claimTx: alloc.claimTx }, { status: 409 })

  // Atomic lock: only one request can move unclaimed -> processing
  const lock = await prisma.rewardAllocation.updateMany({
    where: { id: alloc.id, status: 'unclaimed' },
    data: { status: 'processing' },
  })
  if (lock.count !== 1) return NextResponse.json({ error: 'A claim for this wallet is already in progress.' }, { status: 409 })

  // Re-check the round is still live after locking
  const still = await prisma.rewardRound.findUnique({ where: { id: live.id }, select: { status: true } })
  if (still?.status !== 'live') {
    await prisma.rewardAllocation.update({ where: { id: alloc.id }, data: { status: 'unclaimed' } })
    return NextResponse.json({ error: 'This reward round has closed.' }, { status: 400 })
  }

  let hash: string
  try {
    hash = await sendEth(wallet, BigInt(alloc.amountWei))
  } catch (e) {
    console.error('Reward payout failed:', e)
    await prisma.rewardAllocation.update({ where: { id: alloc.id }, data: { status: 'unclaimed' } })
    const msg = String((e as Error)?.message || '').toLowerCase()
    const reason = msg.includes('insufficient') ? 'The reward wallet is being topped up. Please try again later.' : 'Payout could not be sent. Please try again shortly.'
    return NextResponse.json({ error: reason }, { status: 502 })
  }

  await prisma.rewardAllocation.update({
    where: { id: alloc.id },
    data: { status: 'claimed', claimTx: hash, claimedAt: new Date() },
  })
  return NextResponse.json({ ok: true, claimTx: hash, amountWei: alloc.amountWei })
}
