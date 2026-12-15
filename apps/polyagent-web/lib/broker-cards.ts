/**
 * Broker transaction cards (Phase 1: Quote + Pay + Receipt;
 * Phase 2: handles/contacts, real credit score, quote safety;
 * Phase 3: Escrow + Fund cards and the web signing flow;
 * Phase 4: fee infrastructure complete but OFF — see lib/broker-fees.ts).
 *
 * Spec: BROKER-CARDS-SPEC-2026-12-14.md. Cards are server-authored:
 * every number comes from a Polypad tool result or a server lookup,
 * never from model text. Broker fee ships OFF (env bps, default 0)
 * and the fee line always renders. Nothing here executes anything:
 * approval records the user's tap, the server then prepares unsigned
 * transactions from the stored card (lib/broker-signing.ts), and only
 * the user's own wallet signature can move money — never auto-execute,
 * never custodial. No card state ever claims "done" without a real,
 * server-verified tx hash.
 */

import { brokerFeeBps, computeBrokerFee, type BrokerFee } from "./broker-fees.ts";
import type { BrokerActionPayload } from "./broker-action-catalog.ts";

export { brokerFeeBps };

export type BrokerCardType = "quote" | "pay" | "escrow" | "fund" | "receipt" | "agent_setup" | "action" | "usdc_pay" | "link" | "info";
export type BrokerCardState =
  | "pending_approval"
  | "approved"
  | "executing"
  | "done"
  | "failed"
  | "cancelled"
  | "expired"
  /** Deep-link / info cards: nothing to approve or sign. */
  | "info";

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
  /**
   * Generic action cards only: the catalog tool + server-validated
   * arguments + display rows, frozen at card build. Signing reads
   * this stored payload only (lib/broker-action-catalog.ts).
   */
  action?: BrokerActionPayload | null;
  /** Deep-link / info cards: plain display rows (PR 3). */
  detail_rows?: Array<{ label: string; value: string }> | null;
  fees: {
    network_estimate_usd: string | null;
    broker_fee_bps: number;
    broker_fee_usd: string;
    /** Plain note when a fee applies or is waived/capped (Phase 4). */
    broker_fee_note?: string | null;
    /** Disclosed fee recipient, frozen at quote time when a fee is owed. */
    broker_fee_recipient?: string | null;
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
    /** Wallet that will sign (a wallet linked to the account). */
    signer?: string | null;
    /**
     * Unsigned transactions the server prepared from this stored card
     * after approval. The wallet signs them one by one; Polyagent
     * never signs and never holds the money.
     */
    signing_steps?: SigningStep[] | null;
    /** Escrow job id (0x…64 hex), once the job exists on Polypad. */
    job_id?: string | null;
    /** Escrow sub-state: screening / screened_in / locked / delivered / released… */
    job_status?: string | null;
    /** Polypad signing page for the same action (fallback path). */
    signing_url?: string | null;
  };
}

/** One unsigned transaction, prepared server-side for the user's wallet. */
export interface SigningStep {
  kind: string;
  description: string;
  chain_id: number;
  from: string;
  to: string;
  data: string;
  /** Native value in wei, decimal string. */
  value: string;
}

/** Card fees block from the Phase 4 fee engine (OFF by default). */
function cardFees(networkEstimateUsd: string | null, fee: BrokerFee): BrokerCard["fees"] {
  return {
    network_estimate_usd: networkEstimateUsd,
    broker_fee_bps: fee.bps,
    broker_fee_usd: fee.feeUsd,
    broker_fee_note: fee.note,
    broker_fee_recipient: fee.recipient,
  };
}

/** USD value of a swap when one side is USDG (display string), else null. */
function quoteAmountUsd(
  amountIn: string,
  amountOut: string,
  tokenInSymbol: string | undefined,
  tokenOutSymbol: string | undefined,
): number | null {
  const parse = (display: string) => {
    const n = Number(display.replace(/[^0-9.]/g, ""));
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  if (tokenInSymbol?.toUpperCase() === "USDG") return parse(amountIn);
  if (tokenOutSymbol?.toUpperCase() === "USDG") return parse(amountOut);
  return null;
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
  const fields: Record<string, string> = {
    amount_in: amountIn,
    amount_out_estimate: amountOut,
  };
  const tokenIn = payload.tokenIn as { symbol?: unknown; address?: unknown } | undefined;
  const tokenOut = payload.tokenOut as { symbol?: unknown; address?: unknown } | undefined;
  if (str(tokenIn?.symbol)) fields.token_in = str(tokenIn?.symbol)!;
  if (str(tokenOut?.symbol)) fields.token_out = str(tokenOut?.symbol)!;
  // Raw refs so the server can prepare this exact swap after approval
  // (Phase 3 signing) — display strings alone cannot rebuild a trade.
  const zero = "0x0000000000000000000000000000000000000000";
  const ref = (t: { symbol?: unknown; address?: unknown } | undefined) =>
    str(t?.address) && str(t?.address)!.toLowerCase() !== zero ? str(t?.address)! : str(t?.symbol);
  if (ref(tokenIn)) fields.token_in_ref = ref(tokenIn)!;
  if (ref(tokenOut)) fields.token_out_ref = ref(tokenOut)!;
  const amountInRaw = typeof payload.amountIn === "string" ? payload.amountIn : null;
  if (amountInRaw && /^[0-9]+$/.test(amountInRaw)) fields.amount_in_raw = amountInRaw;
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
    fees: cardFees(
      gas != null ? gas.toFixed(2) : null,
      computeBrokerFee(
        "quote",
        quoteAmountUsd(amountIn, amountOut, str(tokenIn?.symbol), str(tokenOut?.symbol)),
        env,
      ),
    ),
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
  const name = trust.displayName ?? intent.recipientName;
  const fee = computeBrokerFee("pay", Number(intent.amountUsd), env);
  const fields: Record<string, string> = {
    amount_usd: intent.amountUsd,
    token: "USDG",
    total_usd: (Number(intent.amountUsd) + Number(fee.feeUsd)).toFixed(2),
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
    fees: cardFees(null, fee),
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


/** Escrow pilot bounds (polypad_agent_earn_create_job): $10 minimum,
 * $100 interim cap while the escrow contract waits on review. */
export const ESCROW_MIN_USD = 10;
export const ESCROW_MAX_USD = 100;
/** Polypad escrow fee: 2.5% of the price, taken from the agent's share
 * at release. This is Polypad's escrow fee, not the Polyagent broker
 * fee (which stays $0.00 until Jon turns it on). */
export const ESCROW_FEE_BPS = 250;

export interface EscrowIntent {
  recipientName: string;
  amountUsd: string;
  task: string;
}

/**
 * Parse "Hire Pilot Agent $50 to write 5 product descriptions" /
 * "Hire Pilot Agent for $50 to research BOW". The task text is the
 * job brief — at least a few words, so screening has something real
 * to judge. Amount outside $10–$100 does not parse (the route says
 * why in plain words).
 */
export function parseEscrowIntent(text: string): EscrowIntent | null {
  const match = text
    .trim()
    .match(/^hire\s+@?([A-Za-z0-9][A-Za-z0-9 ._-]{0,40}?)\s+(?:for\s+)?\$([0-9]+(?:\.[0-9]{1,2})?)\s*(?:usdg|usd|dollars?)?\s+to\s+(.+)$/i);
  if (!match) return null;
  const amount = Number(match[2]);
  const task = match[3].trim();
  if (!Number.isFinite(amount) || amount < ESCROW_MIN_USD || amount > ESCROW_MAX_USD) return null;
  if (task.length < 10) return null;
  return { recipientName: match[1].trim(), amountUsd: amount.toFixed(2), task };
}

/**
 * Escrow card (hire an agent, spec §4.3). Money is held safely in
 * escrow and releases to the agent when the user approves the work
 * (72-hour decision window after delivery, then dispute/panel). The
 * split is explicit: user locks the full price, agent receives the
 * price minus Polypad's 2.5% escrow fee, Polyagent fee $0.00.
 */
export function buildEscrowCard(
  intent: EscrowIntent,
  trust: {
    verified: boolean | null;
    creditScore: number | null;
    creditScoreBand?: string | null;
    displayName?: string;
    handle?: string | null;
    agentId?: number | null;
    wallet?: string | null;
    warnings?: string[];
  },
  now: number = Date.now(),
  env: Record<string, string | undefined> = process.env,
): BrokerCard {
  const name = trust.displayName ?? intent.recipientName;
  const price = Number(intent.amountUsd);
  const escrowFee = Math.round(price * (ESCROW_FEE_BPS / 10_000) * 100) / 100;
  const agentReceives = Math.round((price - escrowFee) * 100) / 100;
  const fee = computeBrokerFee("escrow", price, env);
  const deadline = new Date(now + 7 * 24 * 60 * 60_000);
  return {
    card_id: newCardId(now),
    type: "escrow",
    state: "pending_approval",
    version: 1,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + PAY_TTL_MS).toISOString(),
    hero: `Hire ${name} for $${intent.amountUsd}`,
    fields: {
      amount_usd: intent.amountUsd,
      token: "USDG",
      task: intent.task,
      escrow_fee_usd: escrowFee.toFixed(2),
      total_usd: (price + Number(fee.feeUsd)).toFixed(2),
      agent_receives_usd: agentReceives.toFixed(2),
      deadline: deadline.toISOString().slice(0, 10),
      release_rule:
        "Your money is held safely in escrow. It releases to the agent when you approve the work. After delivery you have 72 hours to approve or dispute.",
      dispute_path: "Disputes go to a review panel from the job page on Polypad.",
      board_url: "https://polypad.family/agents/earn",
    },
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
    fees: cardFees(null, fee),
    trust: {
      safety_verdict: trust.verified ? "pass" : "unknown",
      safety_reason: trust.verified
        ? "Verified agent on Polypad. Your money stays in escrow until you approve the work."
        : trust.verified === false
          ? "Not Verified — double-check the name. Your money stays in escrow until you approve the work."
          : "Couldn't check Verified status — double-check the name. Your money stays in escrow until you approve the work.",
      checked_at: new Date(now).toISOString(),
    },
    execution: { approved_at: null, tx_hash: null, note: null },
  };
}

export interface FundIntent {
  quantity: number;
}

/** Parse "Buy 1 share of the Polyfund" / "Join the Polyfund" / "Buy 2 Polyfund shares". */
export function parseFundIntent(text: string): FundIntent | null {
  const trimmed = text.trim();
  const match =
    trimmed.match(/^buy\s+([0-9]{1,3})\s+shares?\s+of\s+(?:the\s+)?polyfund$/i) ??
    trimmed.match(/^buy\s+([0-9]{1,3})\s+polyfund\s+shares?$/i);
  if (match) {
    const quantity = Number(match[1]);
    return quantity >= 1 && quantity <= 200 ? { quantity } : null;
  }
  if (/^(join|buy into)\s+(?:the\s+)?polyfund$/i.test(trimmed)) return { quantity: 1 };
  if (/^buy\s+(?:a|one)\s+share\s+of\s+(?:the\s+)?polyfund$/i.test(trimmed)) return { quantity: 1 };
  return null;
}

function formatEthWei(wei: bigint): string {
  const whole = wei / 1_000_000_000_000_000_000n;
  const frac = (wei % 1_000_000_000_000_000_000n).toString().padStart(18, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/**
 * Fund card (Polyfund share, spec §4.4) from a live polypad_get_fund
 * result. Every number is the tool's — share price, shares sold,
 * raise end, value per share (NAV in plain words). Returns null when
 * the result is unusable; an ended/sold-out/not-open raise returns a
 * card already expired with the plain reason, never an approvable one.
 */
export function buildFundCard(
  resultText: string,
  quantity: number,
  now: number = Date.now(),
  env: Record<string, string | undefined> = process.env,
): BrokerCard | null {
  const payload = parseJsonObject(resultText);
  const fund = (payload?.fund ?? null) as Record<string, unknown> | null;
  if (!fund || typeof fund !== "object") return null;
  const name = str(fund.name);
  const symbol = str(fund.symbol);
  const address = str(fund.fund);
  const priceDisplay = str(fund.mintPriceDisplay);
  const priceWeiRaw = str(fund.mintPriceWei);
  if (!name || !address || !/^0x[0-9a-fA-F]{40}$/.test(address) || !priceDisplay) return null;
  if (!priceWeiRaw || !/^[0-9]+$/.test(priceWeiRaw)) return null;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 200) return null;
  const shares = fund.shares as { minted?: unknown; maxSupply?: unknown } | undefined;
  const raise = fund.raise as { deadline?: unknown; raisedDisplay?: unknown; capDisplay?: unknown } | undefined;
  const minted = typeof shares?.minted === "number" ? shares.minted : null;
  const maxSupply = typeof shares?.maxSupply === "number" ? shares.maxSupply : null;
  const deadline = str(raise?.deadline);
  const nav = str(fund.netValuePerShareDisplay);
  const status = str(fund.status) ?? "unknown";
  const publicMintOpen = fund.publicMintOpen === true;
  const assets = Array.isArray(fund.assets)
    ? fund.assets.filter((a): a is string => typeof a === "string")
    : [];
  const totalWei = BigInt(priceWeiRaw) * BigInt(quantity);

  const ended = deadline != null && now > Date.parse(deadline);
  const soldOut = minted != null && maxSupply != null && minted >= maxSupply;
  const closedReason = soldOut
    ? "Sold out — every share is taken. Nothing was sent."
    : ended
      ? "This raise has ended. Nothing was sent."
      : !publicMintOpen
        ? "This fund is not open for new buyers right now. Nothing was sent."
        : null;

  const fields: Record<string, string> = {
    fund_name: name,
    fund_address: address,
    share_price: priceDisplay,
    shares: String(quantity),
    total_eth: `${formatEthWei(totalWei)} ETH`,
    status,
    risk_line: "This is not a savings account. Value can go down. No returns are promised.",
  };
  if (symbol) fields.symbol = symbol;
  if (minted != null && maxSupply != null) fields.shares_sold = `${minted} of ${maxSupply} shares sold`;
  if (deadline) fields.raise_ends_at = deadline;
  if (nav) fields.value_per_share = nav;
  if (assets.length > 0) fields.what_it_holds = `Holds ${assets.join(", ").toUpperCase()} — see the fund page for the plan.`;
  if (str(fund.page)) fields.page_url = str(fund.page)!;
  if (str(raise?.raisedDisplay) && str(raise?.capDisplay)) {
    fields.raised = `${str(raise?.raisedDisplay)} raised of ${str(raise?.capDisplay)}`;
  }

  return {
    card_id: newCardId(now),
    type: "fund",
    state: closedReason ? "expired" : "pending_approval",
    version: 1,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + PAY_TTL_MS).toISOString(),
    hero: `Buy ${quantity} share${quantity === 1 ? "" : "s"} of ${name} — ${fields.total_eth}`,
    fields,
    counterparty: null,
    warnings: closedReason ? [closedReason] : [],
    // Share price is in ETH with no server USD value on this card, so
    // the fee engine stays $0.00 rather than guessing (Phase 4).
    fees: cardFees(null, computeBrokerFee("fund", null, env)),
    trust: {
      safety_verdict: "caution",
      safety_reason:
        "This is not a savings account. Value can go down. No returns are promised. Fund contracts are not audited.",
      checked_at: new Date(now).toISOString(),
    },
    execution: { approved_at: null, tx_hash: null, note: closedReason },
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
 * NOT execute — it only unlocks server-side preparation of unsigned
 * transactions for the user's own wallet signature.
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
        note: "Approved — nothing has moved yet. Sign in your wallet to finish; Polyagent never holds your money.",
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
  if (!["quote", "pay", "escrow", "fund", "receipt", "agent_setup", "action", "usdc_pay", "link", "info"].includes(card.type)) return null;
  if (typeof card.hero !== "string" || !card.fields || typeof card.fields !== "object") return null;
  if (!card.fees || typeof card.fees.broker_fee_usd !== "string") return null;
  if (!card.trust || typeof card.trust.safety_verdict !== "string") return null;
  if (!card.execution || typeof card.execution !== "object") return null;
  if (card.warnings !== undefined && !Array.isArray(card.warnings)) return null;
  if (card.detail_rows !== undefined && card.detail_rows !== null) {
    if (!Array.isArray(card.detail_rows)) return null;
    for (const row of card.detail_rows) {
      if (!row || typeof row.label !== "string" || typeof row.value !== "string") return null;
    }
  }
  if (card.type === "link") {
    const url = card.fields.link_url ?? "";
    if (!/^https:\/\/(polypad\.family|polyagent\.cloud)\//.test(url)) return null;
  }
  if (card.type === "action") {
    const action = card.action;
    if (!action || typeof action !== "object") return null;
    if (typeof action.tool !== "string" || !action.tool) return null;
    if (typeof action.label !== "string" || !action.label) return null;
    if (!action.args || typeof action.args !== "object" || Array.isArray(action.args)) return null;
    if (!Array.isArray(action.rows)) return null;
    for (const row of action.rows) {
      if (!row || typeof row.label !== "string" || typeof row.value !== "string") return null;
    }
    if (action.attested_non_us !== undefined && typeof action.attested_non_us !== "boolean") return null;
  }
  const steps = card.execution.signing_steps;
  if (steps !== undefined && steps !== null) {
    if (!Array.isArray(steps)) return null;
    for (const step of steps) {
      if (!step || typeof step !== "object") return null;
      const st = step as SigningStep;
      if (!/^0x[0-9a-fA-F]{40}$/.test(st.to ?? "") || !/^0x[0-9a-fA-F]*$/.test(st.data ?? "")) return null;
      if (!/^[0-9]+$/.test(st.value ?? "") || st.chain_id !== 4663) return null;
    }
  }
  return card;
}
