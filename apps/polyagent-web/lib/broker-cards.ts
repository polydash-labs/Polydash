/**
 * Broker transaction cards (Phase 1: Quote + Pay + Receipt;
 * Phase 2: handles/contacts, real credit score, quote safety).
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
    /** @handle derived from the registered name (Phase 2). */
    handle?: string | null;
    /** Registered agent id, when resolved from the directory. */
    agent_id?: number | null;
    /** Registered wallet — Details only, never the primary label. */
    wallet?: string | null;
    verified: boolean | null;
    credit_score: number | null;
    /** Plain band for the score (New/Building/…/Elite), when scored. */
    credit_score_band?: string | null;
  } | null;
  /** Plain-language warnings shown above Approve (lookalike, first pay…). */
  warnings?: string[];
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
export interface QuoteSafetyInput {
  verdict: "pass" | "caution" | "block" | "unknown";
  reason: string;
  checkedToken: string | null;
  protections: string | null;
}

export function buildQuoteCard(
  resultText: string,
  now: number = Date.now(),
  env: Record<string, string | undefined> = process.env,
  safety?: QuoteSafetyInput | null,
): BrokerCard | null {
  const payload = parseJsonObject(resultText);
  if (!payload) return null;
  const routes = Array.isArray(payload.routes) ? payload.routes : [];
  const usable = routes.filter(
    (route): route is Record<string, unknown> =>
      !!route && typeof route === "object" && str((route as Record<string, unknown>).amountOutDisplay) !== undefined,
  );
  // The quote names its best route — show that one, not the first.
  const bestName = str(payload.best);
  const best =
    usable.find((route) => str(route.aggregator)?.toLowerCase() === bestName?.toLowerCase()) ??
    usable[0];
  const amountIn = str(payload.amountInDisplay);
  if (!best || !amountIn) return null;
  const amountOut = str(payload.bestAmountOutDisplay) ?? str(best.amountOutDisplay)!;
  const aggregator = str(best.aggregator);
  const gasNum = Number(str(best.gasUsd));
  const gas = Number.isFinite(gasNum) ? gasNum : null;
  const minReceived =
    str(payload.bestMinAmountOutDisplay) ??
    str(best.minAmountOutDisplay) ??
    str(best.amountOutMinDisplay);
  const bps = brokerFeeBps("quote", env);
  const fields: Record<string, string> = {
    amount_in: amountIn,
    amount_out_estimate: amountOut,
  };
  const tokenIn = payload.tokenIn as { symbol?: unknown; address?: unknown } | undefined;
  const tokenOut = payload.tokenOut as { symbol?: unknown; address?: unknown } | undefined;
  if (str(tokenIn?.symbol)) fields.token_in = str(tokenIn?.symbol)!;
  if (str(tokenOut?.symbol)) fields.token_out = str(tokenOut?.symbol)!;
  if (aggregator) fields.route_provider = aggregator;
  if (minReceived) fields.min_received = minReceived;
  if (safety?.checkedToken) fields.safety_token = safety.checkedToken;
  if (safety?.protections) fields.protections = safety.protections;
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
    trust: safety
      ? {
          safety_verdict: safety.verdict,
          safety_reason: safety.reason,
          checked_at: new Date(now).toISOString(),
        }
      : {
          safety_verdict: "unknown",
          safety_reason:
            "Couldn't run the safety check for this token — try again in a minute. Nothing was sent.",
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
  trust: {
    verified: boolean | null;
    creditScore: number | null;
    creditScoreBand?: string | null;
    displayName?: string;
    handle?: string | null;
    agentId?: number | null;
    wallet?: string | null;
    /** Plain warnings: lookalike name, first payment, unchecked trust. */
    warnings?: string[];
  },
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
      handle: trust.handle ?? null,
      agent_id: trust.agentId ?? null,
      wallet: trust.wallet ?? null,
      verified: trust.verified,
      credit_score: trust.creditScore,
      credit_score_band: trust.creditScoreBand ?? null,
    },
    warnings: trust.warnings ?? [],
    fees: {
      network_estimate_usd: null,
      broker_fee_bps: bps,
      broker_fee_usd: brokerFeeUsd(Number(intent.amountUsd), bps),
    },
    trust: {
      safety_verdict: trust.verified ? "pass" : "unknown",
      safety_reason: trust.verified
        ? "Verified agent on Polypad."
        : trust.verified === false
          ? "Not Verified — double-check the name. Payments can't be undone."
          : "Couldn't check Verified status — double-check the name. Payments can't be undone.",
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
  opts: { cautionConfirmed?: boolean } = {},
): {
  ok: true;
  card: BrokerCard;
} | {
  ok: false;
  error: string;
  card: BrokerCard;
  needsCautionConfirm?: boolean;
} {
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
  // Fail closed (§5): a quote whose safety check could not run is
  // never approvable. Pay cards carry their own warnings instead —
  // an unknown recipient is a caution the user confirms, below.
  if (card.type === "quote" && card.trust.safety_verdict === "unknown") {
    return {
      ok: false,
      error: "The safety check didn't run for this quote, so it can't be approved. Ask again for a fresh quote — nothing was sent.",
      card,
    };
  }
  if (card.trust.safety_verdict === "caution" && !opts.cautionConfirmed) {
    return {
      ok: false,
      error: "This one needs an extra check: read the caution, then tap \u201cI understand — continue\u201d.",
      card,
      needsCautionConfirm: true,
    };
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
  if (card.warnings !== undefined && !Array.isArray(card.warnings)) return null;
  return card;
}
