import { cors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { buildFundCard, isExpired, type BrokerCard } from "@/lib/broker-cards";
import {
  escrowCreateArgs,
  escrowReleaseStep,
  executePolypadPrepare,
  isAddress,
  prepareCallForCard,
  withBrokerFeeStep,
} from "@/lib/broker-signing";
import { json, readJson, requireSession } from "@/lib/credits/http";
import { executePolypadTool } from "@/lib/polypad-tools";

export const runtime = "nodejs";

/**
 * POST /api/cards/sign — prepare unsigned transactions for an
 * APPROVED, server-stored card (Phase 3 web signing, spec §8).
 *
 * Guardrails, in order:
 * - The card must exist server-side under this account; amounts and
 *   recipients are read from the stored card, never the client.
 * - The card must already be `approved` (the user's Approve tap).
 *   Signing can never bypass approval, and nothing auto-executes.
 * - The signer must be a wallet linked to the account (wallet
 *   sign-in or the Privy embedded wallet). The wallet signs in the
 *   browser; Polyagent never signs and never holds funds.
 * - Escrow is two-stage: approve creates the job, screening decides,
 *   and only a screened-in job gets lock steps to sign. The lock
 *   steps from job creation are deliberately discarded.
 * - A delivered escrow job gets a release step (approve the work);
 *   disputes stay on the Polypad job page.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = (await readJson(request)) as { cardId?: unknown; signer?: unknown } | null;
    const cardId = typeof body?.cardId === "string" ? body.cardId : "";
    const signer = typeof body?.signer === "string" ? body.signer : "";
    if (!cardId) return cors(json({ error: "That card could not be read." }, 400));
    if (!isAddress(signer)) {
      return cors(json({ error: "Connect your wallet first — nothing was sent." }, 409));
    }
    const stored = await store.getBrokerCard(session.userId, cardId);
    if (!stored) {
      return cors(
        json(
          { error: "This card was made before web signing, so it can't be signed from here. Ask again for a fresh card — nothing was sent." },
          404,
        ),
      );
    }
    const wallets = await store.getWallets(session.userId);
    if (!wallets.some((w) => w.address.toLowerCase() === signer.toLowerCase())) {
      return cors(
        json(
          {
            error:
              "That wallet isn't linked to your Polyagent account. Sign in with that wallet (or link it in Credits), then sign. Nothing was sent.",
          },
          409,
        ),
      );
    }

    let card: BrokerCard = stored;
    const save = async (next: BrokerCard) => {
      card = next;
      await store.putBrokerCard(session.userId, next, Date.now());
      return cors(json({ ok: true, card: next }));
    };

    if (card.state === "done") return cors(json({ ok: true, card }));
    if (card.state === "pending_approval") {
      return cors(json({ error: "Tap Approve on the card first — signing never skips approval.", card }, 409));
    }
    if (card.state !== "approved" && card.state !== "executing") {
      return cors(json({ error: `This card is ${card.state} and can't be signed. Nothing was sent.`, card }, 409));
    }
    // Resume: steps already prepared for this signer.
    if (card.execution.signing_steps?.length && card.execution.signer?.toLowerCase() === signer.toLowerCase()) {
      return cors(json({ ok: true, card }));
    }

    // ---- Escrow: create → screening → lock → (delivered → release)
    if (card.type === "escrow") {
      if (!card.execution.job_id) {
        const args = escrowCreateArgs(card);
        if ("error" in args) return cors(json({ error: args.error, card }, 409));
        const prepared = await executePolypadPrepare("polypad_agent_earn_create_job", args, signer);
        if ("error" in prepared) {
          return cors(json({ error: prepared.error, card }, 409));
        }
        if (!prepared.jobId) {
          return cors(
            json({ error: "The job may have been created but Polypad did not return its id. Check the job board before trying again — no money was locked.", card }, 502),
          );
        }
        // Discard the lock steps: the job must pass screening first.
        return save({
          ...card,
          execution: {
            ...card.execution,
            signer,
            job_id: prepared.jobId,
            job_status: "screening",
            signing_steps: null,
            signing_url: prepared.signingUrl,
            note: "Job sent for screening. No money has moved. Once it passes screening, tap “Sign the escrow lock” here and sign in your wallet.",
          },
        });
      }

      // Job exists: read its live board status as the poster.
      let jobStatus: string | null = null;
      try {
        const { text } = await executePolypadTool("polypad_agent_earn_jobs", {
          poster: signer,
          limit: 100,
        });
        const payload = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as {
          jobs?: Array<{ id?: unknown; status?: unknown }>;
        };
        const job = (payload.jobs ?? []).find(
          (j) => typeof j.id === "string" && j.id.toLowerCase() === card.execution.job_id!.toLowerCase(),
        );
        jobStatus = typeof job?.status === "string" ? job.status : null;
      } catch {
        jobStatus = null;
      }

      if (jobStatus === "delivered") {
        const step = escrowReleaseStep(card, signer);
        if ("error" in step) return cors(json({ error: step.error, card }, 409));
        return save({
          ...card,
          state: "executing",
          execution: {
            ...card.execution,
            signer,
            job_status: "delivered",
            signing_steps: [step],
            note: "Work delivered. Sign in your wallet to release the escrow to the agent — or dispute from the job page on Polypad within 72 hours of delivery.",
          },
        });
      }
      if (jobStatus === "locked" || jobStatus === "claimed") {
        // Not done: the same card must stay live for the release
        // step after delivery.
        return save({
          ...card,
          state: "approved",
          execution: {
            ...card.execution,
            signer,
            job_status: jobStatus,
            signing_steps: null,
            note:
              jobStatus === "claimed"
                ? "Money is locked in escrow and the agent has claimed the job. When the work is delivered, come back here to approve and release it."
                : "Money is locked in escrow. When the agent delivers, come back here to approve and release it.",
          },
        });
      }
      if (jobStatus === "screened_out") {
        return save({
          ...card,
          state: "failed",
          execution: {
            ...card.execution,
            job_status: jobStatus,
            signing_steps: null,
            note: "This job was not listed at screening, so it cannot be locked. No money moved.",
          },
        });
      }
      if (jobStatus === "settled" || jobStatus === "released") {
        return save({
          ...card,
          state: "done",
          execution: { ...card.execution, job_status: jobStatus, signing_steps: null, note: "This job is settled — the agent was paid from escrow." },
        });
      }
      if (jobStatus === "refunded" || jobStatus === "lapsed") {
        return save({
          ...card,
          state: "done",
          execution: { ...card.execution, job_status: jobStatus, signing_steps: null, note: "This job ended and the escrow was refunded to the poster." },
        });
      }
      if (jobStatus === "disputed" || jobStatus === "panel") {
        return save({
          ...card,
          execution: {
            ...card.execution,
            job_status: jobStatus,
            signing_steps: null,
            note: "This job is in dispute — a review panel decides. Follow it on the job page on Polypad.",
          },
        });
      }

      // Screening (or status unreadable): ask Polypad to re-prepare the
      // lock — it refuses until the job is screened in, which is the
      // authoritative gate. Only screened-in steps reach the wallet.
      const prepared = await executePolypadPrepare(
        "polypad_agent_earn_create_job",
        { jobId: card.execution.job_id },
        signer,
      );
      if ("error" in prepared) {
        const screening = /screen|awaiting/i.test(prepared.error);
        const next: BrokerCard = {
          ...card,
          execution: {
            ...card.execution,
            signer,
            job_status: screening ? "screening" : card.execution.job_status ?? "screening",
            signing_steps: null,
            note: screening
              ? "Still in screening. No money has moved. Check again later — once it passes, you sign the escrow lock here."
              : prepared.error,
          },
        };
        await store.putBrokerCard(session.userId, next, Date.now());
        return cors(json({ ok: true, card: next }));
      }
      const lockSteps = withBrokerFeeStep(card, signer, prepared.steps);
      if ("error" in lockSteps) return cors(json({ error: lockSteps.error, card }, 409));
      return save({
        ...card,
        state: "executing",
        execution: {
          ...card.execution,
          signer,
          job_status: "screened_in",
          signing_steps: lockSteps,
          signing_url: prepared.signingUrl,
          note: "Screening passed. Sign in your wallet to lock the money in escrow — it releases to the agent only when you approve the work.",
        },
      });
    }

    // ---- Pay / Quote / Fund: expiry + live re-checks, then prepare.
    if (isExpired(card)) {
      const expired: BrokerCard = {
        ...card,
        state: "expired",
        execution: { ...card.execution, signing_steps: null, note: "This card expired before signing. Ask again for a fresh one — nothing was sent." },
      };
      await store.putBrokerCard(session.userId, expired, Date.now());
      return cors(json({ error: expired.execution.note, card: expired }, 409));
    }
    if (card.type === "fund") {
      // Re-check the raise is still open with live numbers (§8.5).
      try {
        const { text } = await executePolypadTool("polypad_get_fund", { fund: "PDGFUND" });
        const fresh = buildFundCard(text, Number(card.fields.shares));
        if (fresh && fresh.state === "expired") {
          const expired: BrokerCard = {
            ...card,
            state: "expired",
            execution: { ...card.execution, signing_steps: null, note: fresh.execution.note },
          };
          await store.putBrokerCard(session.userId, expired, Date.now());
          return cors(json({ error: fresh.execution.note, card: expired }, 409));
        }
      } catch {
        return cors(json({ error: "Couldn't re-check the Polyfund right now. Nothing was sent — try again in a minute.", card }, 502));
      }
    }

    const call = prepareCallForCard(card);
    if ("error" in call) return cors(json({ error: call.error, card }, 409));
    const prepared = await executePolypadPrepare(call.tool, call.args, signer);
    if ("error" in prepared) return cors(json({ error: prepared.error, card }, 409));
    const steps = withBrokerFeeStep(card, signer, prepared.steps);
    if ("error" in steps) return cors(json({ error: steps.error, card }, 409));
    return save({
      ...card,
      state: "executing",
      execution: {
        ...card.execution,
        signer,
        signing_steps: steps,
        signing_url: prepared.signingUrl,
        note: prepared.headline
            ? `${prepared.headline} — check the steps below, then sign in your wallet. Nothing moves until you sign.`
            : "Check the steps below, then sign in your wallet. Nothing moves until you sign, and Polyagent never holds your money.",
      },
    });
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
