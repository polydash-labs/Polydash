import { cronAuthorized } from '@/lib/agents/notify-core';
import { sendOptedInDigests } from '@/lib/agents/notify-email';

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
    const result = await sendOptedInDigests();
    return Response.json({ ok: true, ...result, pushSent: 0 });
  } catch {
    return Response.json({ ok: false, error: 'Digest snapshot failed.' }, { status: 500 });
  }
}
