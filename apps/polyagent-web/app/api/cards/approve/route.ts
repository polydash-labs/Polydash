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
 * executes a transaction — approval only unlocks preparing unsigned
 * transactions for the user's wallet (POST /api/cards/sign).
 *
 * Phase 3: cards are stored server-side under the account, and the
 * stored copy wins — a client-edited card (different amount or
 * recipient) is ignored. Legacy client-held cards from before
 * server storage still approve/cancel here, but cannot be signed
 * until re-asked as a fresh stored card.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = (await readJson(request)) as { card?: unknown; action?: unknown; cautionConfirmed?: unknown } | null;
    const clientCard = parseBrokerCard(body?.card);
    if (!clientCard) return cors(json({ error: "That card could not be read." }, 400));
    const stored = await store.getBrokerCard(session.userId, clientCard.card_id);
    const card = stored ?? clientCard;
    if (body?.action === "cancel") {
      const cancelled = cancelCard(card);
      if (stored) await store.putBrokerCard(session.userId, cancelled, Date.now());
      return cors(json({ ok: true, card: cancelled }));
    }
    const result = approveCard(card, Date.now(), {
      cautionConfirmed: body?.cautionConfirmed === true,
    });
    if (stored) await store.putBrokerCard(session.userId, result.card, Date.now());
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
