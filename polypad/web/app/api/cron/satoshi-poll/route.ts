/**
 * Satoshi poller — Vercel cron, every 10 minutes (see vercel.json).
 *
 * Scans new confirmed blocks since the stored poll state for spends of
 * watched early-coinbase outputs, saves each event, and delivers it to
 * every active webhook subscription (JSON + card). At most 12 blocks per
 * run; the state advances per block, so a failed block is retried on the
 * next run instead of being skipped. First run starts at the tip (history
 * is the backfill script's job).
 *
 * Auth: Vercel cron sends Authorization: Bearer $CRON_SECRET when the
 * secret is set. Without CRON_SECRET the route accepts calls (so the
 * poller can also be driven by the ops scheduler) — the route never
 * spends, signs, or moves funds either way.
 */
import { defaultCtx } from '@/lib/agents-api/v2/core';
import { getSatoshiStore } from '@/lib/agents-api/v2/satoshi';
import { pollNewBlocks } from '@/lib/agents-api/v2/satoshi-scan';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 240;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = req.headers.get('authorization') ?? '';
    if (auth !== `Bearer ${secret}`) {
      return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
    }
  }
  try {
    const summary = await pollNewBlocks(getSatoshiStore(), defaultCtx(), { maxBlocks: 12 });
    return Response.json({ ok: true, ...summary });
  } catch (e) {
    console.error('[satoshi-poll]', e);
    return Response.json({ ok: false, error: 'poll failed' }, { status: 500 });
  }
}
