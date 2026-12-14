/**
 * Broker fee infrastructure (Phase 4, spec §7) — complete but OFF.
 *
 * Production default is $0.00 on every card. Nothing here turns fees
 * on: rates, cap, and free threshold come from server env vars that
 * default to 0 bps, and a nonzero rate without a valid fee recipient
 * fails closed to $0.00 (a fee that cannot be collected is never
 * shown as owed). Turning fees on is Jon's final tap: set the env
 * vars in PROPOSED_BROKER_FEE_ENV (or his adjusted values) plus a
 * recipient address, then redeploy. Cards quoted before the change
 * keep their quoted fee; only new cards see the new rate.
 *
 * When a fee does apply it is collected as one extra, plainly
 * described USDG transfer step at signing time (lib/broker-signing.ts),
 * signed by the user's own wallet like every other step. Polyagent
 * never holds the money. A card whose USD value is not known
 * server-side (e.g. a fund share priced in ETH, a swap with no USDG
 * side) is never charged a guessed fee — it stays $0.00.
 */

export type BrokerFeeCardType = "quote" | "pay" | "escrow" | "fund" | "receipt" | "agent_setup" | "usdc_pay";

/** Proposed production values for Jon's final tap. NOT applied. */
export const PROPOSED_BROKER_FEE_ENV: Record<string, string> = {
  POLYAGENT_BROKER_FEE_BPS_QUOTE: "50", // 0.50% of swap value (spec §7.2: 25–50)
  POLYAGENT_BROKER_FEE_BPS_PAY: "0", // person-to-person stays free
  POLYAGENT_BROKER_FEE_BPS_ESCROW: "250", // 2.5% of job value, on top (agent's share unchanged)
  POLYAGENT_BROKER_FEE_BPS_FUND: "0", // no double-charge on fund entry
  POLYAGENT_BROKER_FEE_CAP_USD: "25", // per-transaction cap
  POLYAGENT_BROKER_FEE_FREE_UNDER_USD: "10", // no fee under $10
  // POLYAGENT_BROKER_FEE_RECIPIENT: "<disclosed Polyagent/Polydash address — Jon to set>"
};

export const DEFAULT_FEE_CAP_USD = 25;
export const DEFAULT_FEE_FREE_UNDER_USD = 10;
/** Hard ceiling: a config typo can never price a fee above 10%. */
export const MAX_FEE_BPS = 1000;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export interface BrokerFeeConfig {
  bpsByType: Record<BrokerFeeCardType, number>;
  capUsd: number;
  freeUnderUsd: number;
  /** Disclosed fee recipient, or null when unset/invalid (fees stay $0). */
  recipient: string | null;
}

function parseBps(raw: string | undefined): number {
  if (raw == null || raw.trim() === "") return 0;
  const bps = Number(raw);
  if (!Number.isFinite(bps) || bps < 0 || bps > MAX_FEE_BPS) return 0;
  return Math.floor(bps);
}

function parseUsd(raw: string | undefined, fallback: number): number {
  if (raw == null || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return fallback;
  return value;
}

export function readBrokerFeeConfig(
  env: Record<string, string | undefined> = process.env,
): BrokerFeeConfig {
  const globalBps = env.POLYAGENT_BROKER_FEE_BPS;
  const bpsFor = (type: BrokerFeeCardType) =>
    parseBps(env[`POLYAGENT_BROKER_FEE_BPS_${type.toUpperCase()}`] ?? globalBps);
  const recipient = env.POLYAGENT_BROKER_FEE_RECIPIENT?.trim() ?? "";
  return {
    bpsByType: {
      quote: bpsFor("quote"),
      pay: bpsFor("pay"),
      escrow: bpsFor("escrow"),
      fund: bpsFor("fund"),
      receipt: 0, // receipts are free, always (§7.2)
      agent_setup: 0, // setting up an agent is free — growth, not a toll
      usdc_pay: bpsFor("usdc_pay"), // POLYAGENT_BROKER_FEE_BPS_USDC_PAY, default 0
    },
    capUsd: parseUsd(env.POLYAGENT_BROKER_FEE_CAP_USD, DEFAULT_FEE_CAP_USD),
    freeUnderUsd: parseUsd(env.POLYAGENT_BROKER_FEE_FREE_UNDER_USD, DEFAULT_FEE_FREE_UNDER_USD),
    recipient: ADDRESS.test(recipient) ? recipient : null,
  };
}

/** Configured bps for a card type. Default 0 (OFF) — Jon decision gate. */
export function brokerFeeBps(
  type: BrokerFeeCardType,
  env: Record<string, string | undefined> = process.env,
): number {
  return readBrokerFeeConfig(env).bpsByType[type];
}

export interface BrokerFee {
  /** Configured rate for this card type (0 = off). */
  bps: number;
  /** Fee owed, decimal string. "0.00" whenever off/waived/uncollectable. */
  feeUsd: string;
  /** True when the raw fee exceeded the per-transaction cap. */
  capped: boolean;
  /** True when a nonzero rate was waived by the under-threshold rule. */
  waivedUnderThreshold: boolean;
  /** Recipient frozen onto the card when a fee is owed, else null. */
  recipient: string | null;
  /** Plain-language note for the card, or null when the line needs none. */
  note: string | null;
}

const ZERO_FEE = (bps: number): BrokerFee => ({
  bps,
  feeUsd: "0.00",
  capped: false,
  waivedUnderThreshold: false,
  recipient: null,
  note: null,
});

/**
 * Fee math for one card, frozen at quote time. Order of rules:
 * off → unknown amount → no recipient (fail closed) → under the
 * free threshold → bps of amount → per-transaction cap → cents.
 */
export function computeBrokerFee(
  type: BrokerFeeCardType,
  amountUsd: number | null,
  env: Record<string, string | undefined> = process.env,
): BrokerFee {
  const config = readBrokerFeeConfig(env);
  const bps = config.bpsByType[type];
  if (bps === 0) return ZERO_FEE(0);
  // No known USD value → never guess a fee.
  if (amountUsd == null || !Number.isFinite(amountUsd) || amountUsd <= 0) return ZERO_FEE(bps);
  // Fail closed: a fee with nowhere disclosed to go is not charged.
  if (!config.recipient) return ZERO_FEE(bps);
  if (amountUsd < config.freeUnderUsd) {
    return {
      ...ZERO_FEE(bps),
      waivedUnderThreshold: true,
      note: `No Polyagent fee under $${config.freeUnderUsd.toFixed(0)}.`,
    };
  }
  const raw = (amountUsd * bps) / 10_000;
  const capped = raw > config.capUsd;
  const fee = Math.round(Math.min(raw, config.capUsd) * 100) / 100;
  if (fee <= 0) return ZERO_FEE(bps);
  return {
    bps,
    feeUsd: fee.toFixed(2),
    capped,
    waivedUnderThreshold: false,
    recipient: config.recipient,
    note: capped
      ? `Capped at $${config.capUsd.toFixed(2)} — this is how Polyagent earns. No other hidden fees.`
      : "This is how Polyagent earns. No other hidden fees.",
  };
}

/** Fee in dollars as a decimal string ("0.00" when off). */
export function brokerFeeUsd(
  type: BrokerFeeCardType,
  amountUsd: number | null,
  env: Record<string, string | undefined> = process.env,
): string {
  return computeBrokerFee(type, amountUsd, env).feeUsd;
}
