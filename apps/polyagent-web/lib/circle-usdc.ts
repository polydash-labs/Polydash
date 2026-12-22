/**
 * Pay USDC broker card (Circle / Arc, Dec 14, 2026).
 *
 * "Pay 0.10 USDC to 0x…" / "Send 5 USDC to @pilot" builds a broker
 * card like every other transaction: amount, network, cap check,
 * Polyagent fee line, one-tap Approve, receipt with explorer link.
 *
 * Execution is deliberately narrow. Default is the testnet demo,
 * gated by server env (POLYAGENT_CIRCLE_DEMO_MODE=testnet plus a
 * Circle TEST_API_KEY, entity secret, and developer-controlled
 * wallet id); a LIVE Circle key is refused outright.
 *
 * Arc MAINNET (real USDC, Dec 14, 2026) is a separate, explicit
 * path: only when the user says "mainnet" / "real USDC" does the
 * card build for Arc mainnet, and approve executes server-side
 * from Polyagent's own dedicated agent wallet (lib/arc-mainnet-exec)
 * — NOT a Circle Wallets live key. It is env-gated OFF by default
 * (POLYAGENT_ARC_MAINNET_MODE=enabled + the agent wallet key in
 * server env + an allowlisted approver email) with hard caps of
 * $1/payment and $5/day that env can only lower. Until Jon funds
 * the wallet and sets that env, approve refuses plainly and
 * nothing can move.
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

/**
 * Arc mainnet parameters, verified against docs.arc.io /
 * developers.circle.com and smoke-checked read-only against the
 * public RPC (eth_chainId = 0x13b2 = 5042, USDC decimals() = 6).
 * USDC is the native gas token (18 decimals) and the ERC-20 at
 * 0x3600…0000 (6 decimals) — one balance, two views. EIP-1559
 * minimum base fee is 20 gwei. CCTP domain 26 (Base is 6).
 */
export const ARC_MAINNET = {
  blockchain: "ARC-MAINNET",
  label: "Arc mainnet",
  networkLabel: "Arc mainnet · real USDC",
  chainId: 5042,
  rpcUrl: "https://rpc.mainnet.arc.io",
  explorerTx: "https://explorer.arc.io/tx/",
  explorerAddress: "https://explorer.arc.io/address/",
  usdcAddress: "0x3600000000000000000000000000000000000000",
  usdcDecimals: 6,
  nativeDecimals: 18,
  minBaseFeeGwei: 20,
  cctpDomain: 26,
  tokenMessengerV2: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d",
  messageTransmitterV2: "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64",
  /** Hard ceilings: env may lower these, never raise them. */
  perPaymentCeilingUsdc: 1,
  dailyCeilingUsdc: 5,
} as const;

export type UsdcNetwork = "testnet" | "mainnet";

/** Env names Jon sets in Vercel to switch Arc mainnet on (values never in code). */
export const ARC_MAINNET_ENV_NAMES = [
  "POLYAGENT_ARC_MAINNET_MODE", // must be exactly "enabled" (default OFF)
  "POLYAGENT_ARC_MAINNET_PRIVATE_KEY", // dedicated agent wallet key (server secret)
  "POLYAGENT_ARC_MAINNET_ALLOWED_EMAILS", // comma list; falls back to POLYAGENT_CREDITS_ADMIN_EMAILS
  "POLYAGENT_ARC_MAINNET_PER_PAYMENT_CAP_USDC", // optional, can only lower the $1 ceiling
  "POLYAGENT_ARC_MAINNET_DAILY_CAP_USDC", // optional, can only lower the $5 ceiling
] as const;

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
  /**
   * "mainnet" ONLY when the user explicitly said mainnet / real
   * USDC. Everything else stays on the testnet demo — real money
   * is never the default reading of an ambiguous ask.
   */
  network: UsdcNetwork;
}

/**
 * Strip explicit mainnet markers ("real USDC", "USDC on Arc
 * mainnet", "on mainnet", "mainnet USDC") so the base grammar can
 * parse the rest. A marker buried in a "for …" note does NOT count:
 * the note is split off first and only the payment clause is
 * checked, so "Pay 1 USDC to @pilot for the mainnet logo" stays
 * testnet.
 */
function extractMainnetMarker(text: string): { text: string; mainnet: boolean } {
  const noteSplit = text.match(/^(.*?)(\s+for\s+.+)$/i);
  let head = noteSplit ? noteSplit[1] : text;
  const tail = noteSplit ? noteSplit[2] : "";
  let mainnet = false;
  const patterns: Array<[RegExp, string]> = [
    [/\breal\s+usdc\b/i, "USDC"],
    [/\busdc\s+on\s+(?:arc\s+)?mainnet\b/i, "USDC"],
    [/\busdc\s+mainnet\b/i, "USDC"],
    [/\bmainnet\s+usdc\b/i, "USDC"],
    [/\bon\s+(?:arc\s+)?mainnet\b/i, ""],
    [/\barc\s+mainnet\b/i, ""],
    [/\bmainnet\b\s*$/i, ""],
  ];
  for (const [pattern, replacement] of patterns) {
    if (pattern.test(head)) {
      mainnet = true;
      head = head.replace(pattern, replacement).replace(/\s{2,}/g, " ").trim();
    }
  }
  return { text: head + tail, mainnet };
}

/**
 * Parse USDC pay asks. Must mention USDC (plain "Pay Pilot $25" is
 * the USDG pay card, never this one):
 * "Pay 0.10 USDC to 0xabc…", "Send 5 USDC to @pilot for the logo",
 * "Pay Pilot Agent 2 USDC". Add "real USDC" / "on Arc mainnet"
 * for the mainnet card; without that, it is always testnet demo.
 */
export function parseUsdcPayIntent(text: string): UsdcPayIntent | null {
  const { text: stripped, mainnet } = extractMainnetMarker(text.trim());
  const trimmed = stripped;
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
  return { amountUsdc: amount.toFixed(2), recipient, note, network: mainnet ? "mainnet" : "testnet" };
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

/**
 * Arc mainnet caps: hard ceilings $1/payment, $5/day. Env may only
 * LOWER them — a larger, invalid, or non-positive env value falls
 * back to (or is clamped at) the ceiling, never above it.
 */
export function readArcMainnetCaps(
  env: Record<string, string | undefined> = process.env,
): CircleCaps {
  const lowered = (raw: string | undefined, ceiling: number) => {
    const n = Number(raw);
    if (raw == null || raw.trim() === "" || !Number.isFinite(n) || n <= 0) return ceiling;
    return Math.min(n, ceiling);
  };
  return {
    perPaymentUsdc: lowered(
      env.POLYAGENT_ARC_MAINNET_PER_PAYMENT_CAP_USDC,
      ARC_MAINNET.perPaymentCeilingUsdc,
    ),
    dailyUsdc: lowered(env.POLYAGENT_ARC_MAINNET_DAILY_CAP_USDC, ARC_MAINNET.dailyCeilingUsdc),
    expiresAt: null,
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

/** Which network a stored USDC card belongs to (legacy cards are testnet). */
export function usdcCardNetwork(card: BrokerCard): UsdcNetwork {
  return card.fields.mode === "mainnet" || card.fields.network === ARC_MAINNET.label
    ? "mainnet"
    : "testnet";
}

/**
 * USDC already sent today (UTC) on ONE network across the
 * account's stored cards — testnet demo sends never eat the
 * mainnet daily cap, and real sends never eat the demo cap.
 */
export function spentTodayFromCards(
  cards: BrokerCard[],
  now: number = Date.now(),
  network: UsdcNetwork = "testnet",
): number {
  const today = new Date(now).toISOString().slice(0, 10);
  // A receipt closes its original card (same card_id, overwritten),
  // so one payment is one stored card. Defensive dedupe for any
  // older pair where a receipt points at a separate original:
  // never count both halves of the same payment.
  const receiptSources = new Set(
    cards
      .filter((c) => c.type === "receipt" && c.fields.source_card_id)
      .map((c) => c.fields.source_card_id),
  );
  let total = 0;
  for (const card of cards) {
    if (card.type !== "usdc_pay" && card.type !== "receipt") continue;
    if (usdcCardNetwork(card) !== network) continue;
    if (card.type !== "receipt" && receiptSources.has(card.card_id)) continue;
    // Submitted transfers count, and so does an "executing" card:
    // approve writes that state as an atomic reservation (under the
    // per-user broker-card lock) BEFORE the transfer is submitted, so
    // two same-second approvals cannot both read the same spent-so-far
    // and slip past the daily cap together. A mainnet card with a
    // persisted tx hash counts even if it later failed — the hash is
    // written before broadcast, so the payment may have landed.
    if (!card.fields.circle_tx_id && !card.fields.arc_tx_hash && card.state !== "executing") continue;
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

export type ArcMainnetGate = { on: true } | { on: false; reason: string };

/**
 * The Arc mainnet gate. OFF by default; everything must line up or
 * real USDC cannot move:
 *  1. POLYAGENT_ARC_MAINNET_MODE exactly "enabled",
 *  2. the dedicated agent wallet key present in server env
 *     (shape-checked here; the key itself never leaves the server
 *     executor and is never returned by this function),
 *  3. the approver's email allowlisted — the wallet is funded by
 *     Jon, so any signed-in account must NOT be able to spend it.
 *     POLYAGENT_ARC_MAINNET_ALLOWED_EMAILS, falling back to the
 *     existing POLYAGENT_CREDITS_ADMIN_EMAILS. No allowlist
 *     configured = nobody can approve (fail closed).
 * The card still builds when off — it just cannot be approved into
 * a transfer, and says so plainly.
 */
export function arcMainnetGate(
  env: Record<string, string | undefined> = process.env,
  email?: string | null,
): ArcMainnetGate {
  if (env.POLYAGENT_ARC_MAINNET_MODE?.trim() !== "enabled") {
    return {
      on: false,
      reason: "Arc mainnet real-USDC payments are not switched on yet. Nothing was sent.",
    };
  }
  const key = env.POLYAGENT_ARC_MAINNET_PRIVATE_KEY?.trim() ?? "";
  if (!key) {
    return { on: false, reason: "Arc mainnet agent wallet is not set on the server yet. Nothing was sent." };
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
    return { on: false, reason: "Arc mainnet agent wallet key on the server is malformed. Nothing was sent." };
  }
  const allowlist = (env.POLYAGENT_ARC_MAINNET_ALLOWED_EMAILS ?? env.POLYAGENT_CREDITS_ADMIN_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (allowlist.length === 0 || !email || !allowlist.includes(email.trim().toLowerCase())) {
    return {
      on: false,
      reason: "Arc mainnet payments are limited to approved accounts right now. Nothing was sent.",
    };
  }
  return { on: true };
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
    gate: CircleDemoGate | ArcMainnetGate;
    /** Dedicated agent wallet address (mainnet, when derivable server-side). */
    senderAddress?: string | null;
    now?: number;
    env?: Record<string, string | undefined>;
  },
): BrokerCard {
  const now = opts.now ?? Date.now();
  const env = opts.env ?? process.env;
  const mainnet = intent.network === "mainnet";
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
  const fields: Record<string, string> = mainnet
    ? {
        amount_usdc: intent.amountUsdc,
        token: "USDC",
        network: ARC_MAINNET.label,
        network_label: ARC_MAINNET.networkLabel,
        blockchain: ARC_MAINNET.blockchain,
        mode: "mainnet",
        chain_id: String(ARC_MAINNET.chainId),
        token_address: ARC_MAINNET.usdcAddress,
        per_payment_cap_usdc: opts.caps.perPaymentUsdc.toFixed(2),
        daily_cap_usdc: opts.caps.dailyUsdc.toFixed(2),
        spent_today_usdc: opts.spentTodayUsdc.toFixed(2),
        total_usd: (amount + Number(fee.feeUsd)).toFixed(2),
      }
    : {
        amount_usdc: intent.amountUsdc,
        token: "USDC",
        network: ARC_TESTNET.label,
        network_label: `${ARC_TESTNET.label} · testnet demo`,
        blockchain: ARC_TESTNET.blockchain,
        mode: "testnet demo",
        per_payment_cap_usdc: opts.caps.perPaymentUsdc.toFixed(2),
        daily_cap_usdc: opts.caps.dailyUsdc.toFixed(2),
        spent_today_usdc: opts.spentTodayUsdc.toFixed(2),
        total_usd: (amount + Number(fee.feeUsd)).toFixed(2),
      };
  if (recipient.address) fields.recipient_address = recipient.address;
  if (mainnet && opts.senderAddress) fields.sender_address = opts.senderAddress;
  if (intent.note) fields.note = intent.note;
  return {
    card_id: newCardId(now),
    type: "usdc_pay",
    state: "pending_approval",
    version: 1,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + USDC_PAY_TTL_MS).toISOString(),
    hero: mainnet
      ? `Pay ${recipient.displayName} ${intent.amountUsdc} real USDC`
      : `Pay ${recipient.displayName} ${intent.amountUsdc} USDC`,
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
        : mainnet
          ? `${ARC_MAINNET.networkLabel}: this sends REAL USDC on Arc mainnet from Polyagent's agent wallet, capped at ${opts.caps.perPaymentUsdc.toFixed(2)} USDC per payment and ${opts.caps.dailyUsdc.toFixed(2)} USDC per day. Double-check the address — payments can't be undone.`
          : `Testnet demo: test USDC on ${ARC_TESTNET.label}, sent from Polyagent's Circle demo wallet under your caps. No real money moves. Double-check the address — payments can't be undone.`,
      checked_at: new Date(now).toISOString(),
    },
    execution: { approved_at: null, tx_hash: null, note: null },
  };
}

/**
 * Receipt card from a confirmed transfer (Circle COMPLETE on
 * testnet, or a successful on-chain receipt on mainnet).
 *
 * The receipt CLOSES the original card: it keeps the SAME card_id
 * and overwrites the stored executing reservation. That fixes two
 * bugs at once — spent-today counted the executing original AND
 * the receipt (2x against the daily cap), and the chat UI's
 * replace-by-id never matched a fresh receipt id, leaving the
 * executing card on screen.
 */
export function buildUsdcReceiptCard(
  source: BrokerCard,
  txHash: string,
  circleTxId?: string,
  now: number = Date.now(),
): BrokerCard | null {
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) return null;
  const mainnet = usdcCardNetwork(source) === "mainnet";
  const fields: Record<string, string> = {
    ...source.fields,
    source_card_id: source.card_id,
    explorer_url: `${mainnet ? ARC_MAINNET.explorerTx : ARC_TESTNET.explorerTx}${txHash}`,
  };
  if (mainnet) fields.arc_tx_hash = txHash;
  else if (circleTxId) fields.circle_tx_id = circleTxId;
  return {
    ...source,
    card_id: source.card_id,
    type: "receipt",
    state: "done",
    expires_at: null,
    hero: `Sent ${source.fields.amount_usdc} ${mainnet ? "real " : ""}USDC to ${source.counterparty?.display_name ?? "recipient"}`,
    fields,
    warnings: [],
    trust: {
      safety_verdict: "pass",
      safety_reason: mainnet
        ? `Confirmed on ${ARC_MAINNET.networkLabel}.`
        : `Confirmed on ${ARC_TESTNET.label} (testnet demo — no real money).`,
      checked_at: new Date(now).toISOString(),
    },
    execution: {
      ...source.execution,
      tx_hash: txHash,
      note: mainnet ? `Confirmed on ${ARC_MAINNET.label}.` : `Confirmed on ${ARC_TESTNET.label}.`,
    },
  };
}
