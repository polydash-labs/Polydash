import crypto from 'crypto'
import { cookies } from 'next/headers'

const COOKIE = 'pd_admin'
const SESSION_HOURS = 12

function encKey() {
  const hex = process.env.REWARDS_ENC_KEY
  if (!hex || hex.length < 64) throw new Error('REWARDS_ENC_KEY is not configured')
  return Buffer.from(hex.slice(0, 64), 'hex')
}

export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey(), iv)
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return [iv.toString('hex'), cipher.getAuthTag().toString('hex'), enc.toString('hex')].join(':')
}

export function decryptSecret(payload: string): string {
  const [iv, tag, enc] = payload.split(':')
  const decipher = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(iv, 'hex'))
  decipher.setAuthTag(Buffer.from(tag, 'hex'))
  return Buffer.concat([decipher.update(Buffer.from(enc, 'hex')), decipher.final()]).toString('utf8')
}

function sign(value: string) {
  const secret = process.env.ADMIN_SESSION_SECRET || ''
  return crypto.createHmac('sha256', secret).update(value).digest('hex')
}

export function checkPassword(input: string): boolean {
  const expected = process.env.ADMIN_PASSWORD
  if (!expected) return false
  const a = Buffer.from(sign(input))
  const b = Buffer.from(sign(expected))
  return crypto.timingSafeEqual(a, b)
}

export function createSession() {
  const exp = Date.now() + SESSION_HOURS * 3600_000
  // bind the session to the current password so changing it logs everyone out
  const value = `${exp}.${sign(`${exp}:${process.env.ADMIN_PASSWORD}`)}`
  cookies().set(COOKIE, value, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    maxAge: SESSION_HOURS * 3600,
  })
}

export function clearSession() {
  cookies().delete(COOKIE)
}

export function isAdmin(): boolean {
  const raw = cookies().get(COOKIE)?.value
  if (!raw || !process.env.ADMIN_PASSWORD) return false
  const [exp, sig] = raw.split('.')
  if (!exp || !sig || Number(exp) < Date.now()) return false
  const expected = sign(`${exp}:${process.env.ADMIN_PASSWORD}`)
  return expected.length === sig.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig))
}
