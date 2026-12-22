import { NextResponse } from 'next/server';
import { toolCounts } from '@/lib/agents-api/v2/tools';

export const dynamic = 'force-dynamic';

// Read-only liveness probe for agents and uptime checks.
// No secrets, no internal details: status, public MCP tool count, timestamp.
export async function GET() {
  return NextResponse.json(
    { status: 'ok', tools: toolCounts().public, timestamp: new Date().toISOString() },
    { headers: { 'cache-control': 'no-store', 'access-control-allow-origin': '*' } },
  );
}
