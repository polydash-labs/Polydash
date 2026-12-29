import { cronAuthorized, snapshotOptedInDigests } from '@/lib/agents/notify-core';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: Request) {
  const allowed = cronAuthorized({
    authorization: req.headers.get('authorization'),
    userAgent: req.headers.get('user-agent'),
    secret: process.env.CRON_SECRET,
  });
  if (!allowed) return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  try {
    const result = await snapshotOptedInDigests();
    return Response.json({ ok: true, ...result, emailSent: 0, pushSent: 0 });
  } catch {
    return Response.json({ ok: false, error: 'Digest snapshot failed.' }, { status: 500 });
  }
}
