import { formatEther } from 'viem'
import { prisma } from '../db'

export async function notifySubscribers(round: { totalAmountWei: string; windowStart: Date; windowEnd: Date }, origin: string) {
  const subs = await prisma.rewardSubscriber.findMany({ select: { email: true } })
  if (!subs.length) return { sent: 0, failed: 0 }
  const url = `${origin}/trading-rewards#claim`
  const fmt = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const amount = Number(formatEther(BigInt(round.totalAmountWei))).toLocaleString('en-US', { maximumFractionDigits: 6 })
  const body = `
  <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#111">
    <h2 style="margin:0 0 8px">Weekly trading rewards are ready</h2>
    <p style="color:#555;margin:0 0 16px">The Polydash trading rewards for ${fmt(round.windowStart)} – ${fmt(round.windowEnd)} have been calculated.</p>
    <div style="background:#F2FBF5;border-radius:12px;padding:16px 20px;margin:0 0 16px">
      <p style="margin:0;color:#555;font-size:13px">Reward pool this week</p>
      <p style="margin:4px 0 0;font-size:24px;font-weight:bold">${amount} ETH</p>
    </div>
    <p style="color:#555">If you bought <b>and</b> sold $POLYDASH this week, enter your wallet on the Trading Rewards page to check your share and claim it.</p>
    <p><a href="${url}" style="display:inline-block;background:#00C853;color:#000;text-decoration:none;padding:10px 18px;border-radius:999px;font-weight:600">Check &amp; claim</a></p>
    <p style="color:#888;font-size:12px">Rewards must be claimed before the next weekly round is published. Unclaimed rewards are not carried over.</p>
  </div>`
  let host = 'polydash'
  try {
    host = new URL(origin).hostname
  } catch {}
  let sent = 0
  let failed = 0
  for (const s of subs) {
    try {
      const res = await fetch('https://apps.abacus.ai/api/sendNotificationEmail', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.ABACUSAI_API_KEY}` },
        body: JSON.stringify({
          app_id: process.env.WEB_APP_ID,
          notification_id: process.env.NOTIF_ID_TRADING_REWARDS_READY,
          subject: 'Your Polydash trading rewards are ready to claim',
          body,
          is_html: true,
          recipient_email: s.email,
          sender_email: `noreply@${host}`,
          sender_alias: 'Polydash',
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (json?.success || json?.notification_disabled) sent++
      else {
        failed++
        console.error('Reward email failed for subscriber:', json?.message)
      }
    } catch (e) {
      failed++
      console.error('Reward email error:', e)
    }
  }
  return { sent, failed }
}
