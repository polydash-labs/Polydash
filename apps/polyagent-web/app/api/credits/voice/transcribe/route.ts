import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, readJson, requireSession } from "@/lib/credits/http";
import { runHostedTranscribe } from "@/lib/credits/voice-image";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * Hosted speech-to-text: POST /api/credits/voice/transcribe.
 * Body: { audioBase64, mimeType, durationSeconds }. Reserve-then-settle
 * against the Poly credit balance at POLYAGENT_CREDITS_STT_USD_PER_MINUTE
 * (default 0 = voice input off, 503 naming the var). Billing uses the
 * audio's own length, measured server-side from the uploaded bytes —
 * the reported duration is verified before anything is reserved and a
 * mismatch fails closed with a 400. The audio is forwarded to OpenAI
 * for this one call only and never stored. BYO mode is untouched —
 * apps with their own OpenAI key never call this.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = await readJson(request);
    const result = await runHostedTranscribe(store, process.env, session.userId, body);
    return cors(json(result.body, result.status));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
