import { handleGoogleTool } from "@/lib/google-tools";

export const runtime = "nodejs";

/**
 * POST /api/google/tools — one read-only Gmail/Drive/Calendar call with the
 * caller's own Google access token (Authorization: Bearer, used for this
 * one call only, never stored). See lib/google-tools.ts.
 *
 * This is the execution path for hosted web chat (/chat): the page
 * offers the Google tool defs on a turn only while the user holds a
 * Google connection in that tab, and routes each model-requested
 * Google call here. Flag-gated: POLYAGENT_HOSTED_GOOGLE_ENABLED must
 * be "1" or the route refuses with 503 (see handleGoogleTool).
 */
export function POST(request: Request) {
  return handleGoogleTool(request, fetch, process.env);
}
