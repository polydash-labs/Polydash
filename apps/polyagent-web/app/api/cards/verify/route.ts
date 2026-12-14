import { cors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import type { BrokerCard } from "@/lib/broker-cards";
import { verifySignedSteps } from "@/lib/broker-signing";
import { rpcUrl4663 } from "@/lib/credits/constants";
import { json, readJson, requireSession } from "@/lib/credits/http";

export const runtime = "nodejs";

const DONE_NOTES: Record<string, string> = {
  pay: "Paid — confirmed on-chain. This card is your receipt.",
  quote: "Swap confirmed on-chain. This card is your receipt.",
  fund: "Shares bought — confirmed on-chain. This card is your receipt.",
};

/**
 * POST /api/cards/verify — the client reports the tx hashes it just
 * signed; the server verifies each one on-chain against the stored
 * card's prepared steps (receipt success, sender = signer wallet,
 * target + value = prepared step) before the card may say "done".
 * A hash that does not match, or a failed transaction, never becomes
 * a receipt. Idempotent: verifying a done card returns it unchanged.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = (await readJson(request)) as { cardId?: unknown; txHashes?: unknown } | null;
    const cardId = typeof body?.cardId === "string" ? body.cardId : "";
    const txHashes = Array.isArray(body?.txHashes)
      ? body.txHashes.filter((h): h is string => typeof h === "string")
      : [];
    if (!cardId) return cors(json({ error: "That card could not be read." }, 400));
    const card = await store.getBrokerCard(session.userId, cardId);
    if (!card) return cors(json({ error: "This card can't be verified from here. Nothing was marked done." }, 404));
    if (card.state === "done" && card.execution.tx_hash) {
      return cors(json({ ok: true, card }));
    }
    const steps = card.execution.signing_steps ?? [];
    if (steps.length === 0) {
      return cors(json({ error: "There is nothing prepared to verify on this card yet.", card }, 409));
    }

    const verdict = await verifySignedSteps(steps, txHashes, rpcUrl4663(process.env));
    if (!verdict.ok) {
      if (verdict.pending) {
        return cors(json({ ok: false, pending: true, error: verdict.error, card }, 202));
      }
      const failedOnChain = /failed on-chain/.test(verdict.error);
      const next: BrokerCard = failedOnChain
        ? {
            ...card,
            state: "failed",
            execution: { ...card.execution, signing_steps: null, note: verdict.error },
          }
        : card;
      if (failedOnChain) await store.putBrokerCard(session.userId, next, Date.now());
      return cors(json({ error: verdict.error, card: next }, 409));
    }

    const isEscrowRelease = card.type === "escrow" && steps.some((s) => s.kind === "release");
    const isEscrowLock = card.type === "escrow" && !isEscrowRelease;
    const done: BrokerCard = {
      ...card,
      // An escrow lock is not the end of the job: the card stays
      // approved (money locked, work pending) so the release step can
      // be prepared from the same card after delivery. The lock tx
      // hash is the receipt for the lock.
      state: isEscrowLock ? "approved" : "done",
      expires_at: isEscrowLock ? card.expires_at : null,
      execution: {
        ...card.execution,
        tx_hash: txHashes[txHashes.length - 1],
        signing_steps: null,
        job_status: isEscrowLock ? "locked" : isEscrowRelease ? "released" : card.execution.job_status ?? null,
        note: isEscrowLock
          ? "Money locked in escrow — confirmed on-chain. When the agent delivers, come back here to approve and release it."
          : isEscrowRelease
            ? "Released — the agent was paid from escrow, confirmed on-chain. This card is your receipt."
            : DONE_NOTES[card.type] ?? "Confirmed on-chain. This card is your receipt.",
      },
    };
    await store.putBrokerCard(session.userId, done, Date.now());
    return cors(json({ ok: true, card: done }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
