import { cors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { buildFundCard, parseFundIntent } from "@/lib/broker-cards";
import { json, readJson, requireSession } from "@/lib/credits/http";
import { executePolypadTool } from "@/lib/polypad-tools";

export const runtime = "nodejs";

/**
 * POST /api/cards/fund — build a server-authored Polyfund share card
 * from "Buy 1 share of the Polyfund" (Phase 3), or re-quote a new
 * quantity from the card's stepper ({ quantity }). Every number is
 * live from polypad_get_fund (PDGFUND — the Polydash Growth Fund):
 * share price, shares sold, raise end, value per share. An ended,
 * sold-out, or closed raise returns an already-expired card with the
 * plain reason. The card is stored server-side before it can be
 * approved or signed; nothing is bought here.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = (await readJson(request)) as { text?: unknown; quantity?: unknown } | null;
    const intent = typeof body?.text === "string" ? parseFundIntent(body.text) : null;
    const stepperQuantity =
      typeof body?.quantity === "number" && Number.isInteger(body.quantity) ? body.quantity : null;
    const quantity = stepperQuantity ?? intent?.quantity ?? null;
    if (quantity == null || quantity < 1 || quantity > 200) {
      return cors(json({ error: "Say it like: Buy 1 share of the Polyfund" }, 400));
    }

    let text: string;
    try {
      ({ text } = await executePolypadTool("polypad_get_fund", { fund: "PDGFUND" }));
    } catch {
      return cors(
        json(
          { error: "Couldn't load the Polyfund right now. Try again in a minute — nothing was sent." },
          502,
        ),
      );
    }
    const card = buildFundCard(text, quantity);
    if (!card) {
      return cors(
        json(
          { error: "Couldn't read the Polyfund's live numbers, so no card was made. Nothing was sent." },
          502,
        ),
      );
    }
    await store.putBrokerCard(session.userId, card, Date.now());
    return cors(json({ ok: true, card }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
