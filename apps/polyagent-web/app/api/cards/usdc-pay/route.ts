import { cors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { approveCard, parseBrokerCard } from "@/lib/broker-cards";
import { fetchAgentDirectory, resolveRecipient } from "@/lib/broker-directory";
import {
  buildUsdcPayCard,
  buildUsdcReceiptCard,
  capRefusal,
  circleDemoGate,
  parseUsdcPayIntent,
  readCircleCaps,
  spentTodayFromCards,
  type UsdcRecipient,
} from "@/lib/circle-usdc";
import { executeUsdcTransfer } from "@/lib/circle-exec";
import { json, readJson, requireSession } from "@/lib/credits/http";

export const runtime = "nodejs";
export const maxDuration = 180;

/**
 * POST /api/cards/usdc-pay — Pay USDC card (Circle / Arc testnet).
 *
 * { text } builds a server-authored card: recipient resolved exactly
 * (0x address as typed, or @handle/name against the live Polypad
 * directory — never a guess), cap check + demo-gate verdict frozen
 * onto the card. { action: "approve", card } re-checks the STORED
 * card (caps, expiry, gate) and only then executes the testnet
 * transfer from Polyagent's Circle developer-controlled demo wallet.
 * Test USDC only: a LIVE key is refused by the gate, and without the
 * env gate nothing can execute. Receipt only from a COMPLETE
 * transfer with a real hash + Arc explorer link.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = (await readJson(request)) as {
      text?: unknown;
      action?: unknown;
      card?: unknown;
      cautionConfirmed?: unknown;
    } | null;
    const caps = readCircleCaps();
    const gate = circleDemoGate();

    if (body?.action === "approve") {
      const clientCard = parseBrokerCard(body.card);
      if (!clientCard || clientCard.type !== "usdc_pay") {
        return cors(json({ error: "That USDC card couldn't be read. Ask again — nothing was sent." }, 400));
      }
      const stored = await store.getBrokerCard(session.userId, clientCard.card_id);
      if (!stored) {
        return cors(json({ error: "Ask for a fresh USDC card — nothing was sent." }, 409));
      }
      if (stored.state === "done") return cors(json({ ok: true, card: stored }));
      if (stored.fields.circle_tx_id) {
        return cors(
          json({ error: "That transfer was already submitted — check the card again in a minute.", card: stored }, 409),
        );
      }
      const approved = approveCard(stored, Date.now(), {
        cautionConfirmed: body.cautionConfirmed === true,
      });
      if (!approved.ok) {
        await store.putBrokerCard(session.userId, approved.card, Date.now());
        return cors(
          json(
            { error: approved.error, card: approved.card, needsCautionConfirm: approved.needsCautionConfirm === true },
            409,
          ),
        );
      }
      if (!gate.on) return cors(json({ error: gate.reason, card: stored }, 409));
      const destination = stored.fields.recipient_address ?? "";
      // Atomic cap reservation: re-check caps and write the
      // "executing" reservation inside the per-user lock, so two
      // same-second approvals cannot both read the same
      // spent-so-far and together pass the daily cap. The second
      // approval sees the first reservation counted in spentToday.
      const reservation = await store.withBrokerCardLock(session.userId, async () => {
        const fresh = await store.getBrokerCard(session.userId, stored.card_id);
        if (!fresh || fresh.state === "done" || fresh.state === "executing" || fresh.fields.circle_tx_id) {
          return { ok: false as const, error: "That transfer was already submitted — check the card again in a minute.", card: fresh ?? stored };
        }
        const cards = await store.listBrokerCards(session.userId);
        const refusal = capRefusal(
          caps,
          Number(stored.fields.amount_usdc),
          spentTodayFromCards(cards.filter((c) => c.card_id !== stored.card_id)),
        );
        if (refusal) return { ok: false as const, error: refusal, card: stored };
        const executing = {
          ...approved.card,
          state: "executing" as const,
          execution: { ...approved.card.execution, note: "Sending test USDC on Arc testnet…" },
        };
        await store.putBrokerCard(session.userId, executing, Date.now());
        return { ok: true as const, card: executing };
      });
      if (!reservation.ok) return cors(json({ error: reservation.error, card: reservation.card }, 409));
      const executing = reservation.card;
      const result = await executeUsdcTransfer({
        amountUsdc: stored.fields.amount_usdc,
        destinationAddress: destination,
        cardId: stored.card_id,
      });
      if (!result.ok) {
        const failed = {
          ...executing,
          state: "failed" as const,
          fields: result.circleTxId
            ? { ...executing.fields, circle_tx_id: result.circleTxId }
            : executing.fields,
          execution: { ...executing.execution, note: result.error },
        };
        await store.putBrokerCard(session.userId, failed, Date.now());
        return cors(json({ error: result.error, card: failed }, 502));
      }
      const receipt = buildUsdcReceiptCard(executing, result.txHash, result.circleTxId);
      if (!receipt) return cors(json({ error: "Transfer confirmed but receipt couldn't be built.", card: executing }, 502));
      await store.putBrokerCard(session.userId, receipt, Date.now());
      return cors(json({ ok: true, card: receipt }));
    }

    const intent = typeof body?.text === "string" ? parseUsdcPayIntent(body.text) : null;
    if (!intent) {
      return cors(json({ error: "Say it like: Pay 0.10 USDC to 0x… or Send 1 USDC to @pilot" }, 400));
    }
    let recipient: UsdcRecipient;
    if (/^0x[0-9a-fA-F]{40}$/.test(intent.recipient)) {
      recipient = {
        displayName: `${intent.recipient.slice(0, 6)}…${intent.recipient.slice(-4)}`,
        address: intent.recipient,
        handle: null,
        agentId: null,
        verified: null,
        creditScore: null,
      };
    } else {
      const agents = await fetchAgentDirectory().catch(() => null);
      if (!agents) {
        return cors(json({ error: "Couldn't load the agent list right now. Try again in a minute — nothing was sent." }, 502));
      }
      const resolution = resolveRecipient(intent.recipient, agents);
      if (resolution.kind !== "exact") {
        const names =
          resolution.kind === "ambiguous"
            ? resolution.candidates.map((a) => `@${a.handle}`).join(", ")
            : resolution.suggestions.map((a) => `@${a.handle}`).join(", ");
        return cors(
          json(
            {
              error: names
                ? `I won't guess who gets paid. Did you mean ${names}? Use the exact @handle or a 0x address.`
                : "No agent with that exact name or @handle. Use an exact @handle or a 0x address.",
            },
            400,
          ),
        );
      }
      const agent = resolution.agent;
      recipient = {
        displayName: agent.name,
        address: agent.wallet,
        handle: agent.handle,
        agentId: agent.id,
        verified: agent.verified,
        creditScore: agent.creditScore,
      };
    }
    const cards = await store.listBrokerCards(session.userId);
    const card = buildUsdcPayCard(intent, recipient, {
      caps,
      spentTodayUsdc: spentTodayFromCards(cards),
      gate,
    });
    await store.putBrokerCard(session.userId, card, Date.now());
    return cors(json({ ok: true, card }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
