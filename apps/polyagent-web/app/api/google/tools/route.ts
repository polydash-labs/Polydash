import { handleGoogleTool } from "@/lib/google-tools";

export const runtime = "nodejs";

/**
 * POST /api/google/tools — one read-only Gmail/Drive call with the
 * caller's own Google access token (Authorization: Bearer, used for this
 * one call only, never stored). See lib/google-tools.ts.
 *
 * NOTE: hosted chat (/chat) now executes read-only Polypad tools (see
 * POST /api/polypad/tools and the tool-round loop in
 * app/chat/chat-client.tsx) — the general web-chat tool-execution path
 * exists. Gmail/Drive are not offered on hosted turns yet; wiring them
 * in means sending their defs on the turn and routing their calls here
 * the way Polypad calls are routed.
 */
export function POST(request: Request) {
  return handleGoogleTool(request);
}
