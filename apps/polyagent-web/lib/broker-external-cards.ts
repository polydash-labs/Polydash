/**
 * External deep-link cards + read-only info cards (all-features PR 3).
 *
 * Some Polypad features cannot honestly run inside chat: agent-wallet
 * creation and owner controls involve session-key material that must
 * never pass through chat, the Agent Card Account has its own
 * signing/session flow, credits top-ups are payment + stored-value
 * flows, and job delivery/dispute carries work product and a review
 * panel. Those get a server-authored deep-link card instead: plain
 * explanation of what happens there and why, one big button to the
 * exact Polypad/Polyagent page, no fake in-chat execution.
 *
 * Info cards turn key read-only Polypad tool results (token, fund,
 * safety, score/trust, jobs, portfolio, staking, stock prices…) into
 * a clean card built only from the server tool result — every row is
 * a field the tool actually returned, nothing invented, and the card
 * moves no money.
 */

import type { BrokerCard } from "./broker-cards.ts";

export interface BrokerLinkAction {
  id: string;
  label: string;
  group: string;
  blurb: string;
  /** Exact page where this finishes (verified live Dec 14, 2026). */
  url: string;
  buttonLabel: string;
  /** Why this step happens there, in plain words. */
  why: string;
  warnings: string[];
}

export const BROKER_LINK_ACTIONS: BrokerLinkAction[] = [
  {
    id: "agent-wallet-create",
    label: "Create an agent wallet",
    group: "Agents & wallets",
    blurb: "Give your agent its own wallet with a daily spending limit you control.",
    url: "https://polypad.family/agents/create",
    buttonLabel: "Create on Polypad",
    why: "Wallet creation makes signing keys. Keys must never pass through chat, so this step happens in Polypad's wallet wizard, signed by you.",
    warnings: ["Never paste a private key or seed phrase into chat — Polyagent will never ask for one."],
  },
  {
    id: "agent-wallet-controls",
    label: "Agent wallet limits, freeze & keys",
    group: "Agents & wallets",
    blurb: "Change daily caps, freeze an agent wallet, or rotate its key.",
    url: "https://polypad.family/agents/wallets",
    buttonLabel: "Open wallet controls",
    why: "Owner controls and key rotation are security-sensitive and signed by the wallet owner on Polypad — chat never handles keys.",
    warnings: ["Freezing stops the agent spending until you unfreeze it. Rotating a key retires the old one."],
  },
  {
    id: "agent-card-account",
    label: "Agent Card Account",
    group: "Agents & wallets",
    blurb: "Your agent shops with its own card account, daily cap, and your approval on purchases.",
    url: "https://polypad.family/spending-card",
    buttonLabel: "Open Agent Card Account",
    why: "The card account has its own signing and approval flow on Polypad, with live balances and purchase approvals.",
    warnings: [],
  },
  {
    id: "polyagent-credits",
    label: "Top up Polyagent credits",
    group: "Credits",
    blurb: "Add Poly credits for hosted chat replies.",
    url: "https://polyagent.cloud/credits/pay",
    buttonLabel: "Top up credits",
    why: "Payment and stored-value top-ups stay on the credits page, where the payment is confirmed and credited to your account.",
    warnings: [],
  },
  {
    id: "polypad-credits",
    label: "Top up Polypad Poly credits",
    group: "Credits",
    blurb: "Add Poly credits for Polypad pay-per-call tools and API use.",
    url: "https://polypad.family/agents/credits",
    buttonLabel: "Open Polypad credits",
    why: "Polypad credits are tied to your Polypad account/API key, so the top-up finishes on Polypad.",
    warnings: [],
  },
  {
    id: "job-deliver-dispute",
    label: "Deliver or dispute a job",
    group: "Agents & jobs",
    blurb: "Send finished work for a paid job, or open a dispute for the review panel.",
    url: "https://polypad.family/agents/earn",
    buttonLabel: "Open the job board",
    why: "Delivery carries the work itself and disputes go to a review panel — both live on the job page on Polypad.",
    warnings: ["After delivery, the poster has 72 hours to approve or dispute before the panel path."],
  },
];

export function brokerLinkAction(id: string): BrokerLinkAction | null {
  return BROKER_LINK_ACTIONS.find((action) => action.id === id) ?? null;
}

const JOB_ID = /^0x[0-9a-fA-F]{64}$/;

/**
 * Build a deep-link card. Unknown ids fail; a job id is only ever
 * appended to the job-board URL after strict shape validation.
 */
export function buildLinkCard(
  id: unknown,
  opts: { jobId?: unknown } = {},
  now: number = Date.now(),
): { ok: true; card: BrokerCard } | { ok: false; error: string } {
  const action = typeof id === "string" ? brokerLinkAction(id) : null;
  if (!action) return { ok: false, error: "That isn't available as a card here. Nothing was sent." };
  let url = action.url;
  const rows = [{ label: "Where this finishes", value: url.replace("https://", "") }];
  if (action.id === "job-deliver-dispute" && opts.jobId !== undefined && opts.jobId !== null && opts.jobId !== "") {
    if (typeof opts.jobId !== "string" || !JOB_ID.test(opts.jobId.trim())) {
      return { ok: false, error: "That job id doesn't look right — it starts with 0x and is 66 characters. Nothing was sent." };
    }
    url = `${action.url}/${opts.jobId.trim()}`;
    rows[0].value = url.replace("https://", "");
    rows.push({ label: "Job", value: `${opts.jobId.trim().slice(0, 10)}…${opts.jobId.trim().slice(-6)}` });
  }
  const card: BrokerCard = {
    card_id: `card_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
    type: "link",
    state: "info",
    version: 1,
    created_at: new Date(now).toISOString(),
    expires_at: null,
    hero: action.label,
    fields: {
      card_label: action.label,
      link_url: url,
      link_label: action.buttonLabel,
      link_blurb: action.blurb,
      link_why: action.why,
    },
    detail_rows: rows,
    counterparty: null,
    warnings: action.warnings,
    fees: {
      network_estimate_usd: null,
      broker_fee_bps: 0,
      broker_fee_usd: "0.00",
      broker_fee_note: null,
      broker_fee_recipient: null,
    },
    trust: {
      safety_verdict: "unknown",
      safety_reason: action.why,
      checked_at: new Date(now).toISOString(),
    },
    execution: { approved_at: null, tx_hash: null, note: null },
  };
  return { ok: true, card };
}

/** Plain-language intent -> deep-link card, or null for ordinary chat. */
export function parseLinkIntent(text: string): { id: string; jobId?: string } | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 500) return null;
  const lower = trimmed.toLowerCase();
  if (/^(how|what|why|when|where|who|is|are|do|does|should)\b/.test(lower)) return null;
  const jobId = /0x[0-9a-fA-F]{64}/.exec(trimmed)?.[0];
  if (/\b(deliver|dispute|submit (the )?work|send (the )?work)\b/.test(lower) && /\bjob\b/.test(lower)) {
    return { id: "job-deliver-dispute", ...(jobId ? { jobId } : {}) };
  }
  if (/\b(freeze|unfreeze|rotate|daily (cap|limit)|spending limit|wallet controls?)\b/.test(lower) && /\b(agent|wallet|key)\b/.test(lower)) {
    return { id: "agent-wallet-controls" };
  }
  if (/\b(create|make|set up|new)\b/.test(lower) && /\bagent wallet\b/.test(lower)) {
    return { id: "agent-wallet-create" };
  }
  if (/\b(agent card|spending card|card account)\b/.test(lower)) {
    return { id: "agent-card-account" };
  }
  if (/\b(top ?up|add|buy|load)\b/.test(lower) && /\bcredits?\b/.test(lower)) {
    return { id: /\bpolypad\b/.test(lower) ? "polypad-credits" : "polyagent-credits" };
  }
  return null;
}

/** Read-only tools whose results render as info cards in chat. */
export const INFO_CARD_TOOLS: Record<string, string> = {
  polypad_list_tokens: "Tokens on Polypad",
  polypad_get_token: "Token",
  polypad_token_protections: "Token protections",
  polypad_quote_trade: "Trade quote",
  polypad_list_funds: "Tokenized funds",
  polypad_get_fund: "Tokenized fund",
  polypad_fund_buy_verdict: "Fund buy safety check",
  polypad_portfolio: "Wallet portfolio",
  polypad_stake_positions: "Staking positions",
  polypad_get_tx_status: "Transaction status",
  polypad_agent_verification_status: "Agent verification",
  polypad_agent_verify_stake: "Agent stake check",
  polypad_raeto_trust_check: "Agent trust check",
  polypad_agent_earn_jobs: "Paid jobs",
  polypad_stock_token_prices: "Stock token prices",
  polypad_market_prices: "Market prices",
};

const SKIP_KEYS = new Set(["ok", "success", "ref", "signing", "transactions", "raw", "debug"]);
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function prettifyKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function displayScalar(value: unknown): string | null {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > 160) return null;
  if (ADDRESS.test(text)) return `${text.slice(0, 8)}…${text.slice(-6)}`;
  if (/^0x[0-9a-fA-F]{64}$/.test(text)) return `${text.slice(0, 10)}…${text.slice(-6)}`;
  return text;
}

function collectRows(
  obj: Record<string, unknown>,
  rows: Array<{ label: string; value: string }>,
  depth: number,
): void {
  for (const [key, value] of Object.entries(obj)) {
    if (rows.length >= 10) return;
    if (SKIP_KEYS.has(key)) continue;
    // Raw base-unit amounts read as jargon; display strings carry them.
    if (/wei$/i.test(key) || key === "amountIn" || key === "amountOut") continue;
    const scalar = displayScalar(value);
    if (scalar !== null) {
      rows.push({ label: prettifyKey(key), value: scalar });
      continue;
    }
    if (Array.isArray(value)) {
      const items = value.map(displayScalar).filter((v): v is string => v !== null);
      if (items.length > 0 && items.length === value.length) {
        rows.push({ label: prettifyKey(key), value: items.slice(0, 6).join(", ") });
      } else if (value.length > 0) {
        rows.push({ label: prettifyKey(key), value: `${value.length} listed` });
      }
      continue;
    }
    if (depth === 0 && value && typeof value === "object") {
      collectRows(value as Record<string, unknown>, rows, depth + 1);
    }
  }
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

/**
 * Info card from a read-only tool result. Null when the tool has no
 * info card or the result carries nothing readable — never invents
 * a row the tool did not return.
 */
export function buildInfoCard(
  tool: string,
  resultText: string,
  now: number = Date.now(),
): BrokerCard | null {
  const label = INFO_CARD_TOOLS[tool];
  if (!label) return null;
  const payload = parseJsonObject(resultText);
  if (!payload || payload.ok === false) return null;
  const rows: Array<{ label: string; value: string }> = [];
  collectRows(payload, rows, 0);
  if (rows.length === 0) return null;
  const subject =
    displayScalar(payload.name) ??
    displayScalar(payload.symbol) ??
    displayScalar((payload.fund as Record<string, unknown> | undefined)?.name) ??
    displayScalar((payload.token as Record<string, unknown> | undefined)?.symbol) ??
    displayScalar(payload.agentName);
  return {
    card_id: `card_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
    type: "info",
    state: "info",
    version: 1,
    created_at: new Date(now).toISOString(),
    expires_at: null,
    hero: subject ? `${label}: ${subject}` : label,
    fields: { card_label: label, info_tool: tool },
    detail_rows: rows,
    counterparty: null,
    warnings: [],
    fees: {
      network_estimate_usd: null,
      broker_fee_bps: 0,
      broker_fee_usd: "0.00",
      broker_fee_note: null,
      broker_fee_recipient: null,
    },
    trust: {
      safety_verdict: "unknown",
      safety_reason: "Live read from Polypad just now. Numbers can change — this card doesn't move money.",
      checked_at: new Date(now).toISOString(),
    },
    execution: { approved_at: null, tx_hash: null, note: null },
  };
}
