import { buildMcpCard } from '@/lib/agents-api/v2/discovery';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /.well-known/mcp.json — MCP server card. Version from SERVER_INFO and tool count from visibleTools(), at request time. */
export function GET() {
  return Response.json(buildMcpCard(), {
    headers: { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300, s-maxage=300' },
  });
}
