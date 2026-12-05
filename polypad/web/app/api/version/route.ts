import { NextResponse } from 'next/server';
import { BUILD_INFO } from '@/lib/build-info';
import { toolCounts } from '@/lib/agents-api/v2/tools';
import { SERVER_INFO } from '@/lib/agents-api/v2/mcp';

export const dynamic = 'force-dynamic';

// Read-only: which source the live build came from, so drift between
// GitHub main and production shows up at once. No secrets, no env values
// beyond Vercel's public deployment id.
const startedAt = new Date().toISOString();

export async function GET() {
  const counts = toolCounts();
  return NextResponse.json(
    {
      ok: true,
      gitSha: process.env.VERCEL_GIT_COMMIT_SHA || BUILD_INFO.gitSha,
      builtFrom: BUILD_INFO.builtFrom,
      stampedAt: BUILD_INFO.stampedAt,
      deploymentId: process.env.VERCEL_DEPLOYMENT_ID ?? null,
      environment: process.env.VERCEL_ENV ?? null,
      region: process.env.VERCEL_REGION ?? null,
      instanceStartedAt: startedAt,
      mcpServer: { name: SERVER_INFO.name, version: SERVER_INFO.version },
      tools: { count: counts.public, registryTotal: counts.registry, countSource: 'anonymous MCP tools/list' },
    },
    { headers: { 'cache-control': 'no-store', 'access-control-allow-origin': '*' } },
  );
}
