import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, readJson, requireSession } from "@/lib/credits/http";
import { runHostedSpeak } from "@/lib/credits/voice-image";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * Hosted text-to-speech: POST /api/credits/voice/speak.
 * Body: { text, voiceId?, speed? }. Reserve-then-settle against the
 * Poly credit balance at POLYAGENT_CREDITS_TTS_USD_PER_MILLION_CHARS
 * (default 0 = read-aloud off, 503 naming the var). Returns the audio
 * as base64; it is never stored server-side. BYO mode is untouched.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = await readJson(request);
    const result = await runHostedSpeak(store, process.env, session.userId, body);
    return cors(json(result.body, result.status));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
