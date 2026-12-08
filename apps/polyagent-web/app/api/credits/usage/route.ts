import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, requireSession } from "@/lib/credits/http";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * GET /api/credits/usage — the signed-in user's own hosted API calls:
 * every settled chat, search (inside the chat row), voice, image, and
 * Polypad tool call, with model, tokens, and cost in cents. `?limit=`
 * clamps 1..100, default 50. Only the caller's own rows are returned —
 * there is no cross-user query here.
 *
 * A failed or cancelled call costs $0 and is not a usage row (the
 * ledger already shows its reserve and release), so the list is
 * exactly the calls the user was charged for, plus the free tool
 * calls that ran inside their turns.
 */
export async function GET(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const url = new URL(request.url);
    const rawLimit = Number(url.searchParams.get("limit"));
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.floor(rawLimit))) : 50;
    const [calls, totals] = await Promise.all([
      store.listHostedCalls(session.userId, limit),
      store.hostedUsageTotals(session.userId),
    ]);
    return cors(json({ ok: true, calls, totals }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
