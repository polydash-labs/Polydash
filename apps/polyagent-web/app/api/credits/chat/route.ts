import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, readJson, requireSession } from "@/lib/credits/http";
import { runHostedChat } from "@/lib/credits/hosted";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * Hosted model proxy: POST /api/credits/chat.
 * Reserve-then-settle against the Poly credit balance; meters from the
 * xAI response's usage object. No X search, image, voice, or web search.
 * BYO mode is untouched — apps with their own xAI key never call this.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = await readJson(request);
    const result = await runHostedChat(store, process.env, session.userId, {
      input: body.input,
      model: typeof body.model === "string" ? body.model : undefined,
      maxOutputTokens: typeof body.maxOutputTokens === "number" ? body.maxOutputTokens : undefined,
      requestId: typeof body.requestId === "string" ? body.requestId : undefined,
    });
    return cors(json(result.body, result.status));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
