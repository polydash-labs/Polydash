import { unsubscribeByToken } from '@/lib/agents/notify-email';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get('token') ?? '';
  try {
    const ok = await unsubscribeByToken(token);
    if (!ok) {
      return new Response('This unsubscribe link is not valid.', { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    return new Response('The weekly digest is turned off for this agent.', { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  } catch {
    return new Response('Unsubscribe could not be completed right now.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
}
