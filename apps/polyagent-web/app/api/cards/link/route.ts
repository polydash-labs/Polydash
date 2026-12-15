import { cors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { buildLinkCard } from "@/lib/broker-external-cards";
import { json, readJson, requireSession } from "@/lib/credits/http";

export const runtime = "nodejs";

/**
 * POST /api/cards/link — build a server-authored deep-link card for
 * features that finish outside chat (agent-wallet creation/controls,
 * Agent Card Account, credits top-ups, job deliver/dispute).
 *
 * The body is { id, jobId? } where id must be in the link catalog;
 * URLs come from the catalog only, never the client. The card is
 * stored under the account and carries no approval or signing state —
 * it explains why the step happens on Polypad/Polyagent and links
 * straight there. Nothing is executed here.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = (await readJson(request)) as { id?: unknown; jobId?: unknown } | null;
    const built = buildLinkCard(body?.id, { jobId: body?.jobId });
    if (!built.ok) return cors(json({ error: built.error }, 400));
    await store.putBrokerCard(session.userId, built.card, Date.now());
    return cors(json({ ok: true, card: built.card }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
