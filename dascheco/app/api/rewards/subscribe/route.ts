import { NextResponse } from 'next/server'
import { prisma } from '../../../../lib/db'
import { clientIp, rateLimit, tooMany } from '../../../../lib/security'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  if (!rateLimit(`subscribe:${clientIp(req)}`, 5, 60 * 60_000)) return tooMany()
  const { email: raw } = (await req.json().catch(() => ({}))) as { email?: string }
  const email = String(raw || '').trim().toLowerCase()
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return NextResponse.json({ error: 'Enter a valid email address' }, { status: 400 })
  }
  await prisma.rewardSubscriber.upsert({ where: { email }, create: { email }, update: {} })
  return NextResponse.json({ ok: true })
}
