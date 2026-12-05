import { NextResponse } from 'next/server'
import { checkPassword, clearSession, createSession, isAdmin } from '../../../../lib/rewards/secure'

export const dynamic = 'force-dynamic'

const attempts = new Map<string, { n: number; until: number }>()

export async function GET() {
  return NextResponse.json({ admin: isAdmin(), configured: !!process.env.ADMIN_PASSWORD })
}

export async function POST(req: Request) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local'
  const a = attempts.get(ip)
  if (a && a.until > Date.now()) {
    return NextResponse.json({ error: 'Too many attempts. Try again in a few minutes.' }, { status: 429 })
  }
  if (!process.env.ADMIN_PASSWORD) {
    return NextResponse.json({ error: 'Admin password is not configured on the server.' }, { status: 503 })
  }
  const { password } = (await req.json().catch(() => ({}))) as { password?: string }
  if (typeof password !== 'string' || !checkPassword(password)) {
    const n = (a?.n ?? 0) + 1
    attempts.set(ip, { n: n >= 5 ? 0 : n, until: n >= 5 ? Date.now() + 10 * 60_000 : 0 })
    await new Promise((r) => setTimeout(r, 600))
    return NextResponse.json({ error: 'Incorrect password' }, { status: 401 })
  }
  attempts.delete(ip)
  createSession()
  return NextResponse.json({ ok: true })
}

export async function DELETE() {
  clearSession()
  return NextResponse.json({ ok: true })
}
