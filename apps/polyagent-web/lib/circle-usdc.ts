/**
 * Pay USDC broker card (Circle / Arc, Dec 14, 2026).
 *
 * "Pay 0.10 USDC to 0x…" / "Send 5 USDC to @pilot" builds a broker
 * card like every other transaction: amount, network, cap check,
 * Polyagent fee line, one-tap Approve, receipt with explorer link.
 *
 * Execution is deliberately narrow today: ONLY a testnet demo mode,
 * gated by server env (POLYAGENT_CIRCLE_DEMO_MODE=testnet plus a
 * Circle TEST_API_KEY, entity secret, and developer-controlled
 * wallet id). Approve then executes server-side from that demo
 * wallet — test USDC, no real money, labeled honestly on the card.
 * A LIVE key is refused outright; mainnet stays off until Jon turns
 * it on with production env and a real funding model (whose wallet
 * pays is a product/legal decision, not a default).
 *
 * Caps are fail-closed, mirroring the Circle grant demo: per-payment
 * cap, daily cap (from the account's stored cards), and expiry are
 * checked when the card is built AND again at approve, before any
 * transfer is submitted. Any doubt refuses — nothing is sent.
 */

import type { BrokerCard } from "./broker-cards.ts";
import { computeBrokerFee } from "./broker-fees.ts";

export const ARC_TESTNET = {
  blockchain: "ARC-TESTNET",
  label: "Arc testnet",
  explorerTx: "https://testnet.arcscan.app/tx/",
} as const;

/** Env names Jon sets in Vercel to switch the demo on (values never in code). */
export const CIRCLE_ENV_NAMES = [
  "POLYAGENT_CIRCLE_DEMO_MODE", // must be exactly "testnet"
  "CIRCLE_API_KEY", // TEST_API_KEY:… from console.circle.com (testnet)
  "CIRCLE_ENTITY_SECRET", // registered entity secret for that key
  "CIRCLE_WALLET_ID", // developer-controlled wallet on Arc testnet
  "POLYAGENT_CIRCLE_PER_PAYMENT_CAP_USDC", // optional, default 1
  "POLYAGENT_CIRCLE_DAILY_CAP_USDC", // optional, default 5
  "POLYAGENT_CIRCLE_CAP_EXPIRES_AT", // optional ISO date
] as const;

export interface UsdcPayIntent {
  amountUsdc: string;
  /** 0x address, @handle, or agent name — resolved server-side. */
  recipient: string;
  note: string | null;
}

/**
 * Parse USDC pay asks. Must mention USDC (plain "Pay Pilot $25" is
 * the USDG pay card, never this one):
 * "Pay 0.10 USDC to 0xabc…", "Send 5 USDC to @pilot for the logo",
 * "Pay Pilot Agent 2 USDC".
 */
export function parseUsdcPayIntent(text: string): UsdcPayIntent | null {
  const trimmed = text.trim();
  const amountFirst = trimmed.match(
    /^(?:pay|send)\s+\$?([0-9]+(?:\.[0-9]{1,6})?)\s*usdc\s+to\s+(@?[A-Za-z0-9][A-Za-z0-9 ._-]{0,60}?|0x[0-9a-fA-F]{40})(?:\s+for\s+(.+))?$/i,
  );
  const recipientFirst = trimmed.match(
    /^pay\s+(@?[A-Za-z0-9][A-Za-z0-9 ._-]{0,40}?|0x[0-9a-fA-F]{40})\s+\$?([0-9]+(?:\.[0-9]{1,6})?)\s*usdc(?:\s+for\s+(.+))?$/i,
  );
  const amountRaw = amountFirst?.[1] ?? recipientFirst?.[2];
  const recipient = (amountFirst?.[2] ?? recipientFirst?.[1])?.trim();
  const note = (amountFirst?.[3] ?? recipientFirst?.[3])?.trim() || null;
  if (!amountRaw || !recipient) return null;
  const amount = Number(amountRaw);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 25_000) return null;
  return { amountUsdc: amount.toFixed(2), recipient, note };
}

export interface CircleCaps {
  perPaymentUsdc: number;
  dailyUsdc: number;
  expiresAt: string | null;
}

export function readCircleCaps(
  env: Record<string, string | undefined> = process.env,
): CircleCaps {
  const positive = (raw: string | undefined, fallback: number) => {
    const n = Number(raw);
    return raw != null && raw.trim() !== "" && Number.isFinite(n) && n > 0 ? n : fallback;
  };
  const expiresAt = env.POLYAGENT_CIRCLE_CAP_EXPIRES_AT?.trim() || null;
  return {
    perPaymentUsdc: positive(env.POLYAGENT_CIRCLE_PER_PAYMENT_CAP_USDC, 1),
    dailyUsdc: positive(env.POLYAGENT_CIRCLE_DAILY_CAP_USDC, 5),
    expiresAt: expiresAt && !Number.isNaN(Date.parse(expiresAt)) ? expiresAt : null,
  };
}

/** Plain-words cap refusal, or null when the payment fits. Fail-closed. */
export function capRefusal(
  caps: CircleCaps,
  amountUsdc: number,
  spentTodayUsdc: number,
  now: number = Date.now(),
): string | null {
  if (!Number.isFinite(amountUsdc) || amountUsdc <= 0) return "Amount must be more than 0 USDC.";
  if (caps.expiresAt && now >= Date.parse(caps.expiresAt)) {
    return "This spending grant has expired. Nothing was sent.";
  }
  if (amountUsdc > caps.perPaymentUsdc) {
    return `${amountUsdc.toFixed(2)} USDC is over the per-payment cap of ${caps.perPaymentUsdc.toFixed(2)} USDC. Nothing was sent.`;
  }
  if (spentTodayUsdc + amountUsdc > caps.dailyUsdc) {
    return `That would pass today's cap of ${caps.dailyUsdc.toFixed(2)} USDC (${spentTodayUsdc.toFixed(2)} already sent). Nothing was sent.`;
  }
  return null;
}

/** USDC already sent today (UTC) across the account's stored cards. */
export function spentTodayFromCards(cards: BrokerCard[], now: number = Date.now()): number {
  const today = new Date(now).toISOString().slice(0, 10);
  let total = 0;
  for (const card of cards) {
    if (card.type !== "usdc_pay" && card.type !== "receipt") continue;
    // Submitted transfers count, and so does an "executing" card:
    // approve writes that state as an atomic reservation (under the
    // per-user broker-card lock) BEFORE the transfer is submitted, so
    // two same-second approvals cannot both read the same spent-so-far
    // and slip past the daily cap together.
    if (!card.fields.circle_tx_id && card.state !== "executing") continue;
    if (card.created_at.slice(0, 10) !== today) continue;
    const amount = Number(card.fields.amount_usdc);
    if (Number.isFinite(amount) && amount > 0) total += amount;
  }
  return Math.round(total * 100) / 100;
}

export type CircleDemoGate =
  | { on: true; walletId: string }
  | { on: false; reason: string };

/**
 * The demo gate. Everything must line up or execution stays off:
 * explicit testnet mode, a TEST key (LIVE refused), entity secret,
 * and a wallet id. The card still builds when off — it just cannot
 * be approved into a transfer, and says so plainly.
 */
export function circleDemoGate(
  env: Record<string, string | undefined> = process.env,
): CircleDemoGate {
  if (env.POLYAGENT_CIRCLE_DEMO_MODE?.trim() !== "testnet") {
    return { on: false, reason: "USDC payments are in testnet demo mode and not switched on yet." };
  }
  const apiKey = env.CIRCLE_API_KEY?.trim() ?? "";
  if (!apiKey) return { on: false, reason: "Circle testnet key is not set on the server yet." };
  if (!apiKey.startsWith("TEST_API_KEY:")) {
    return { on: false, reason: "Refusing to run: only a Circle TEST key may power this demo." };
  }
  if (!env.CIRCLE_ENTITY_SECRET?.trim()) {
    return { on: false, reason: "Circle entity secret is not set on the server yet." };
  }
  const walletId = env.CIRCLE_WALLET_ID?.trim() ?? "";
  if (!walletId) return { on: false, reason: "Circle demo wallet is not set on the server yet." };
  return { on: true, walletId };
}

function newCardId(now: number): string {
  return `card_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

const USDC_PAY_TTL_MS = 10 * 60_000;

export interface UsdcRecipient {
  displayName: string;
  address: string | null;
  handle: string | null;
  agentId: number | null;
  verified: boolean | null;
  creditScore: number | null;
}

/**
 * The Pay USDC card. Amount/recipient are user-stated and resolved
 * server-side; cap + demo-gate verdicts are frozen onto the card and
 * re-checked at approve. A blocked card (over cap, no address) can
 * never be approved.
 */
export function buildUsdcPayCard(
  intent: UsdcPayIntent,
  recipient: UsdcRecipient,
  opts: {
    caps: CircleCaps;
    spentTodayUsdc: number;
    gate: CircleDemoGate;
    now?: number;
    env?: Record<string, string | undefined>;
  },
): BrokerCard {
  const now = opts.now ?? Date.now();
  const env = opts.env ?? process.env;
  const amount = Number(intent.amountUsdc);
  const fee = computeBrokerFee("usdc_pay", amount, env);
  const refusal = capRefusal(opts.caps, amount, opts.spentTodayUsdc, now);
  const warnings: string[] = [];
  if (refusal) warnings.push(refusal);
  if (!recipient.address) {
    warnings.push("No wallet address found for that recipient — payments need an exact address.");
  }
  if (!opts.gate.on) warnings.push(opts.gate.reason);
  const blocked = refusal != null || !recipient.address;
  const fields: Record<string, string> = {
    amount_usdc: intent.amountUsdc,
    token: "USDC",
    network: ARC_TESTNET.label,
    blockchain: ARC_TESTNET.blockchain,
    mode: "testnet demo",
    per_payment_cap_usdc: opts.caps.perPaymentUsdc.toFixed(2),
    daily_cap_usdc: opts.caps.dailyUsdc.toFixed(2),
    spent_today_usdc: opts.spentTodayUsdc.toFixed(2),
    total_usd: (amount + Number(fee.feeUsd)).toFixed(2),
  };
  if (recipient.address) fields.recipient_address = recipient.address;
  if (intent.note) fields.note = intent.note;
  return {
    card_id: newCardId(now),
    type: "usdc_pay",
    state: "pending_approval",
    version: 1,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + USDC_PAY_TTL_MS).toISOString(),
    hero: `Pay ${recipient.displayName} ${intent.amountUsdc} USDC`,
    fields,
    counterparty: {
      display_name: recipient.displayName,
      handle: recipient.handle,
      agent_id: recipient.agentId,
      wallet: recipient.address,
      verified: recipient.verified,
      credit_score: recipient.creditScore,
      credit_score_band: null,
    },
    warnings,
    fees: {
      network_estimate_usd: null,
      broker_fee_bps: fee.bps,
      broker_fee_usd: fee.feeUsd,
      broker_fee_note: fee.note,
      broker_fee_recipient: fee.recipient,
    },
    trust: {
      safety_verdict: blocked ? "block" : "caution",
      safety_reason: blocked
        ? (refusal ?? "No exact recipient address — nothing was sent.")
        : `Testnet demo: test USDC on ${ARC_TESTNET.label}, sent from Polyagent's Circle demo wallet under your caps. No real money moves. Double-check the address — payments can't be undone.`,
      checked_at: new Date(now).toISOString(),
    },
    execution: { approved_at: null, tx_hash: null, note: null },
  };
}

/** Receipt card from a real Circle transfer that reached COMPLETE. */
export function buildUsdcReceiptCard(
  source: BrokerCard,
  txHash: string,
  circleTxId: string,
  now: number = Date.now(),
): BrokerCard | null {
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) return null;
  return {
    ...source,
    card_id: newCardId(now),
    type: "receipt",
    state: "done",
    expires_at: null,
    hero: `Sent ${source.fields.amount_usdc} USDC to ${source.counterparty?.display_name ?? "recipient"}`,
    fields: {
      ...source.fields,
      circle_tx_id: circleTxId,
      explorer_url: `${ARC_TESTNET.explorerTx}${txHash}`,
    },
    warnings: [],
    trust: {
      safety_verdict: "pass",
      safety_reason: `Confirmed on ${ARC_TESTNET.label} (testnet demo — no real money).`,
      checked_at: new Date(now).toISOString(),
    },
    execution: {
      ...source.execution,
      tx_hash: txHash,
      note: `Confirmed on ${ARC_TESTNET.label}.`,
    },
  };
}
