/**
 * Broker transaction cards (Phase 1: Quote + Pay + Receipt).
 *
 * Spec: BROKER-CARDS-SPEC-2026-12-14.md. Cards are server-authored:
 * every number comes from a Polypad tool result or a server lookup,
 * never from model text. Broker fee ships OFF (env bps, default 0)
 * and the fee line always renders. Nothing here executes anything:
 * approval only records the user's tap and returns the honest next
 * step (signing), because hosted web chat has no transaction-signing
 * flow yet. No card state ever claims "done" without a real tx hash.
 */

export type BrokerCardType = "quote" | "pay" | "receipt";
export type BrokerCardState =
  | "pending_approval"
  | "approved"
  | "done"
  | "failed"
  | "cancelled"
  | "expired";

export interface BrokerCard {
  card_id: string;
  type: BrokerCardType;
  state: BrokerCardState;
  version: 1;
  created_at: string;
  expires_at: string | null;
  hero: string;
  fields: Record<string, string>;
  counterparty: {
    display_name: string;
    verified: boolean | null;
    credit_score: number | null;
  } | null;
  fees: {
    network_estimate_usd: string | null;
    broker_fee_bps: number;
    broker_fee_usd: string;
  };
  trust: {
    safety_verdict: "pass" | "caution" | "block" | "unknown";
    safety_reason: string;
    checked_at: string;
  };
  execution: {
    approved_at: string | null;
    tx_hash: string | null;
    note: string | null;
  };
}

/** Broker fee in bps for a card type. Default 0 (OFF) — Jon decision gate. */
export function brokerFeeBps(
  type: BrokerCardType,
  env: Record<string, string | undefined> = process.env,
): number {
  const specific = env[`POLYAGENT_BROKER_FEE_BPS_${type.toUpperCase()}`];
  const raw = specific ?? env.POLYAGENT_BROKER_FEE_BPS ?? "0";
  const bps = Number(raw);
  if (!Number.isFinite(bps) || bps < 0 || bps > 1000) return 0;
  return Math.floor(bps);
}

export function brokerFeeUsd(amountUsd: number | null, bps: number): string {
  if (amountUsd == null || !Number.isFinite(amountUsd) || bps === 0) return "0.00";
  return ((amountUsd * bps) / 10_000).toFixed(2);
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1)) as unknown;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function newCardId(now: number): string {
  return `card_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

const QUOTE_TTL_MS = 60_000;
const PAY_TTL_MS = 10 * 60_000;

/**
 * Quote card from a polypad_quote_swap tool result. Returns null when
 * the result carries no usable route — never fabricates numbers.
 */
export function buildQuoteCard(
  resultText: string,
  now: number = Date.now(),
  env: Record<string, string | undefined> = process.env,
): BrokerCard | null {
  const payload = parseJsonObject(resultText);
  if (!payload) return null;
  const routes = Array.isArray(payload.routes) ? payload.routes : [];
  const best = routes.find(
    (route): route is Record<string, unknown> =>
      !!route && typeof route === "object" && str((route as Record<string, unknown>).amountOutDisplay) !== undefined,
  );
  const amountIn = str(payload.amountInDisplay);
  if (!best || !amountIn) return null;
  const amountOut = str(best.amountOutDisplay)!;
  const aggregator = str(best.aggregator);
  const gasNum = Number(str(best.gasUsd));
  const gas = Number.isFinite(gasNum) ? gasNum : null;
  const minReceived = str(best.minAmountOutDisplay) ?? str(best.amountOutMinDisplay);
  const bps = brokerFeeBps("quote", env);
  const fields: Record<string, string> = {
    amount_in: amountIn,
    amount_out_estimate: amountOut,
  };
  if (aggregator) fields.route_provider = aggregator;
  if (minReceived) fields.min_received = minReceived;
  return {
    card_id: newCardId(now),
    type: "quote",
    state: "pending_approval",
    version: 1,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + QUOTE_TTL_MS).toISOString(),
    hero: `Swap ${amountIn} → ~${amountOut}`,
    fields,
    counterparty: null,
    fees: {
      network_estimate_usd: gas != null ? gas.toFixed(2) : null,
      broker_fee_bps: bps,
      broker_fee_usd: brokerFeeUsd(null, bps),
    },
    trust: {
      safety_verdict: "unknown",
      safety_reason: "Safety check not run for this quote yet — ask me to check the token before you trade.",
      checked_at: new Date(now).toISOString(),
    },
    execution: { approved_at: null, tx_hash: null, note: null },
  };
}

/** Parse "Pay Pilot Agent $25" / "pay @pilot 25 USDG for logo" intents. */
export function parsePayIntent(
  text: string,
): { recipientName: string; amountUsd: string; note: string | null } | null {
  const match = text
    .trim()
    .match(/^pay\s+@?([A-Za-z0-9][A-Za-z0-9 ._-]{0,40}?)\s+\$?([0-9]+(?:\.[0-9]{1,2})?)\s*(?:usdg|usd|dollars?)?(?:\s+for\s+(.+))?$/i);
  if (!match) return null;
  const amount = Number(match[2]);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 25_000) return null;
  return {
    recipientName: match[1].trim(),
    amountUsd: amount.toFixed(2),
    note: match[3]?.trim() || null,
  };
}

/**
 * Pay card. Amount/note are user-stated; counterparty trust fields come
 * from the server verification lookup (null = honestly unknown).
 */
export function buildPayCard(
  intent: { recipientName: string; amountUsd: string; note: string | null },
  trust: { verified: boolean | null; creditScore: number | null; displayName?: string },
  now: number = Date.now(),
  env: Record<string, string | undefined> = process.env,
): BrokerCard {
  const bps = brokerFeeBps("pay", env);
  const name = trust.displayName ?? intent.recipientName;
  const fields: Record<string, string> = {
    amount_usd: intent.amountUsd,
    token: "USDG",
  };
  if (intent.note) fields.note = intent.note;
  return {
    card_id: newCardId(now),
    type: "pay",
    state: "pending_approval",
    version: 1,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + PAY_TTL_MS).toISOString(),
    hero: `Pay ${name} $${intent.amountUsd}`,
    fields,
    counterparty: {
      display_name: name,
      verified: trust.verified,
      credit_score: trust.creditScore,
    },
    fees: {
      network_estimate_usd: null,
      broker_fee_bps: bps,
      broker_fee_usd: brokerFeeUsd(Number(intent.amountUsd), bps),
    },
    trust: {
      safety_verdict: trust.verified ? "pass" : "unknown",
      safety_reason: trust.verified
        ? "Verified agent on Polypad."
        : "Not Verified — double-check the name. Payments can't be undone.",
      checked_at: new Date(now).toISOString(),
    },
    execution: { approved_at: null, tx_hash: null, note: null },
  };
}

/** Receipt card — only ever built from a real confirmed tx hash. */
export function buildReceiptCard(
  source: BrokerCard,
  txHash: string,
  now: number = Date.now(),
): BrokerCard | null {
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) return null;
  return {
    ...source,
    card_id: newCardId(now),
    type: "receipt",
    state: "done",
    expires_at: null,
    execution: { ...source.execution, tx_hash: txHash, note: "Confirmed on-chain." },
  };
}

export function isExpired(card: BrokerCard, now: number = Date.now()): boolean {
  return card.expires_at != null && now > Date.parse(card.expires_at);
}

/**
 * Approve transition (server-side re-check). Idempotent: approving an
 * already-approved card returns it unchanged. Expired, cancelled,
 * done, or safety-blocked cards can never be approved. Approval does
 * NOT execute — web signing is not wired yet, and the note says so.
 */
export function approveCard(
  card: BrokerCard,
  now: number = Date.now(),
): { ok: true; card: BrokerCard } | { ok: false; error: string; card: BrokerCard } {
  if (card.state === "approved") return { ok: true, card };
  if (card.state !== "pending_approval") {
    return { ok: false, error: `This card is ${card.state} and can't be approved.`, card };
  }
  if (isExpired(card, now)) {
    return {
      ok: false,
      error: "This quote expired. Ask again for a fresh one — nothing was sent.",
      card: { ...card, state: "expired" },
    };
  }
  if (card.trust.safety_verdict === "block") {
    return { ok: false, error: "Safety check blocked this. Nothing was sent.", card };
  }
  return {
    ok: true,
    card: {
      ...card,
      state: "approved",
      execution: {
        approved_at: new Date(now).toISOString(),
        tx_hash: null,
        note: "Approved. Signing in web chat isn't live yet — nothing has moved. Finish in the Polyagent desktop app with your wallet.",
      },
    },
  };
}

export function cancelCard(card: BrokerCard): BrokerCard {
  if (card.state !== "pending_approval") return card;
  return { ...card, state: "cancelled" };
}

/** Validate an untrusted card payload from the client (shape only). */
export function parseBrokerCard(value: unknown): BrokerCard | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const card = value as BrokerCard;
  if (typeof card.card_id !== "string" || !card.card_id) return null;
  if (!["quote", "pay", "receipt"].includes(card.type)) return null;
  if (typeof card.hero !== "string" || !card.fields || typeof card.fields !== "object") return null;
  if (!card.fees || typeof card.fees.broker_fee_usd !== "string") return null;
  if (!card.trust || typeof card.trust.safety_verdict !== "string") return null;
  if (!card.execution || typeof card.execution !== "object") return null;
  return card;
}
