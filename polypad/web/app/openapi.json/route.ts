import { buildOpenApi } from '@/lib/agents-api/v2/discovery';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /openapi.json — OpenAPI 3.1 for the public HTTP API, generated from the live route registry. */
export function GET() {
  return Response.json(buildOpenApi(), {
    headers: { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300, s-maxage=300' },
  });
}
