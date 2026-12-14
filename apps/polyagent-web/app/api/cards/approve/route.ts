import { cors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { approveCard, cancelCard, parseBrokerCard } from "@/lib/broker-cards";
import { json, readJson, requireSession } from "@/lib/credits/http";

export const runtime = "nodejs";

/**
 * POST /api/cards/approve — record the user's Approve/Cancel tap with
 * server-side re-checks (state, expiry, safety block, caution
 * confirmation, unchecked-quote fail-closed). Idempotent:
 * approving an approved card returns it unchanged. This never
 * executes a transaction — web signing is not wired yet, and the
 * returned card says so plainly. Cards are client-held in Phase 1
 * (persisted in chat history), so this validates shape/state only;
 * no funds can move from this route.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = (await readJson(request)) as { card?: unknown; action?: unknown; cautionConfirmed?: unknown } | null;
    const card = parseBrokerCard(body?.card);
    if (!card) return cors(json({ error: "That card could not be read." }, 400));
    if (body?.action === "cancel") return cors(json({ ok: true, card: cancelCard(card) }));
    const result = approveCard(card, Date.now(), {
      cautionConfirmed: body?.cautionConfirmed === true,
    });
    if (!result.ok) {
      return cors(
        json(
          { error: result.error, card: result.card, needsCautionConfirm: result.needsCautionConfirm === true },
          409,
        ),
      );
    }
    return cors(json({ ok: true, card: result.card }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
