import { LLMS_TXT_TEMPLATE } from '@/lib/discovery/static-docs';
import { toolCounts } from '@/lib/agents-api/v2/tools';

export const dynamic = 'force-dynamic';

export async function GET() {
  const body = LLMS_TXT_TEMPLATE.split('__TOOL_COUNT__').join(String(toolCounts().public));
  return new Response(body, {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300, s-maxage=300', 'access-control-allow-origin': '*' },
  });
}
