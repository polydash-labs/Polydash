import { cors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { buildActionCard } from "@/lib/broker-action-catalog";
import { json, readJson, requireSession } from "@/lib/credits/http";

export const runtime = "nodejs";

/**
 * POST /api/cards/action — build a server-authored generic action
 * card from the in-chat transaction form (all-features PR 1).
 *
 * The body is { tool, args } where tool must be in the broker action
 * catalog and args are validated/sanitized server-side against that
 * action's typed fields (unknown tools and unknown fields — including
 * server-only arguments like `from` or `confirmLarge` — are refused;
 * a stock-token trade without the non-US attestation fails closed).
 * The validated tool + arguments are stored on the card under the
 * account; signing later reads the stored card only.
 *
 * Nothing is prepared, sent, or executed here. The card is
 * pending_approval: the user still taps Approve (caution actions
 * need the extra confirmation), then signs in their own wallet via
 * POST /api/cards/sign. Never auto-execute.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = (await readJson(request)) as { tool?: unknown; args?: unknown } | null;
    const built = buildActionCard(body?.tool, body?.args);
    if (!built.ok) return cors(json({ error: built.error }, 400));
    await store.putBrokerCard(session.userId, built.card, Date.now());
    return cors(json({ ok: true, card: built.card }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
