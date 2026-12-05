import { NextResponse } from 'next/server'
import { checkPassword, isAdmin } from './rewards/secure'

type Bucket = { count: number; reset: number }
const buckets = new Map<string, Bucket>()

export function clientIp(req: Request): string {
  return req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || req.headers.get('x-real-ip') || 'local'
}

/** Fixed-window in-memory rate limit. Returns true when the request is allowed. */
export function rateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now()
  if (buckets.size > 20000) {
    buckets.forEach((b, k) => {
      if (b.reset < now) buckets.delete(k)
    })
  }
  const b = buckets.get(key)
  if (!b || b.reset < now) {
    buckets.set(key, { count: 1, reset: now + windowMs })
    return true
  }
  b.count++
  return b.count <= limit
}

export const tooMany = () =>
  NextResponse.json({ error: 'Too many requests. Please slow down and try again shortly.' }, { status: 429 })

/**
 * Admin check for DAO admin actions: either a signed-in admin session (from /admin/rewards)
 * or the admin password typed on the page. Failed password attempts are rate limited per IP.
 */
const adminFails = new Map<string, Bucket>()

export function verifyAdmin(req: Request, secret: unknown): 'ok' | 'denied' | 'locked' {
  if (isAdmin()) return 'ok'
  const ip = clientIp(req)
  const now = Date.now()
  const f = adminFails.get(ip)
  if (f && f.reset > now && f.count >= 5) return 'locked'
  if (typeof secret === 'string' && secret.length > 0 && secret.length < 200 && checkPassword(secret)) {
    adminFails.delete(ip)
    return 'ok'
  }
  if (!f || f.reset < now) adminFails.set(ip, { count: 1, reset: now + 10 * 60_000 })
  else f.count++
  return 'denied'
}

export function adminDeniedResponse(result: 'denied' | 'locked') {
  return result === 'locked'
    ? NextResponse.json({ error: 'Too many attempts. Try again in a few minutes.' }, { status: 429 })
    : NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
