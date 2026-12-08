import { handleGoogleTool } from "@/lib/google-tools";

export const runtime = "nodejs";

/**
 * POST /api/google/tools — one read-only Gmail/Drive call with the
 * caller's own Google access token (Authorization: Bearer, used for this
 * one call only, never stored). See lib/google-tools.ts.
 *
 * NEXT STEP, not wired yet: hosted chat (/chat) has no tool execution at
 * all, so these tools are not offered on hosted turns. Wiring them in
 * means building web-chat tool execution generally (the client runs the
 * tool and sends results back, the way the desktop hosted path does) —
 * it is not a Gmail/Drive-only change.
 */
export function POST(request: Request) {
  return handleGoogleTool(request);
}
