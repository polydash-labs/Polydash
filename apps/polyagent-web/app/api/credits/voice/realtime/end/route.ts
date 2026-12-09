import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, readJson, requireSession } from "@/lib/credits/http";
import { endRealtimeSession } from "@/lib/credits/realtime";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * Hands-free realtime voice: POST /api/credits/voice/realtime/end.
 * Settles a voice session minted by .../realtime/session: bills ceiled
 * wall-clock minutes of the session, capped at the reserved block, and
 * releases the rest of the reserve. Body: { requestId, startedAtMs?,
 * inputTokens?, outputTokens?, cancelled? }. Token counts are recorded
 * in the usage log only — billing never trusts a client-sent number.
 * Safe to retry: a second end is a 409 with the settled cost.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = await readJson(request);
    const result = await endRealtimeSession(store, process.env, session.userId, body);
    return cors(json(result.body, result.status));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
