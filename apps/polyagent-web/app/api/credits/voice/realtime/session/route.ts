import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, readJson, requireSession } from "@/lib/credits/http";
import { mintRealtimeSession } from "@/lib/credits/realtime";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * Hands-free realtime voice: POST /api/credits/voice/realtime/session.
 * Mints an OpenAI ephemeral client secret for one voice session and
 * reserves one block (POLYAGENT_CREDITS_REALTIME_MAX_MINUTES, default
 * 5) at POLYAGENT_CREDITS_REALTIME_USD_PER_MINUTE. Flag-gated:
 * POLYAGENT_CREDITS_REALTIME_ENABLED must be exactly "on" (default
 * off) and the per-minute price must be set, or this 503s naming the
 * var before OpenAI is ever called. The browser connects to OpenAI
 * directly over WebRTC with the ephemeral key; the server key never
 * leaves the server. Body: { model?, voice? }.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = await readJson(request);
    const result = await mintRealtimeSession(store, process.env, session.userId, body);
    return cors(json(result.body, result.status));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
