import { NextResponse } from 'next/server';
import { MCP_CARD_TEMPLATE } from '@/lib/discovery/static-docs';
import { toolCounts } from '@/lib/agents-api/v2/tools';

export const dynamic = 'force-dynamic';

export async function GET() {
  const count = toolCounts().public;
  const card = {
    ...MCP_CARD_TEMPLATE,
    description: String(MCP_CARD_TEMPLATE.description).split('__TOOL_COUNT__').join(String(count)),
    tools: { ...MCP_CARD_TEMPLATE.tools, count },
  };
  return NextResponse.json(card, {
    headers: { 'cache-control': 'public, max-age=300, s-maxage=300', 'access-control-allow-origin': '*' },
  });
}
