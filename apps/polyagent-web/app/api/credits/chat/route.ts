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
 * OpenAI response's usage object. Search turns (`search: "web"`)
 * add OpenAI's server-side search tools, metered from the
 * reported usage details; unpriced search 503s with a plain-language
 * "not set up yet" message. No image or voice. BYO mode is untouched —
 * apps with their own OpenAI key never call this.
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
      search: body.search,
      maxOutputTokens: typeof body.maxOutputTokens === "number" ? body.maxOutputTokens : undefined,
      requestId: typeof body.requestId === "string" ? body.requestId : undefined,
      reasoning: body.reasoning,
    });
    return cors(json(result.body, result.status));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
