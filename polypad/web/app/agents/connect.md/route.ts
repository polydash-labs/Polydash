import { CONNECT_MARKDOWN } from '@/lib/agents/connect-guide';

export const dynamic = 'force-dynamic';

export function GET() {
  return new Response(CONNECT_MARKDOWN, {
    status: 200,
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Cache-Control': 'public, max-age=60',
    },
  });
}
