/**
 * Agent setup card (Dec 14, 2026 — Jon live test: Polyagent said it
 * "can't create or register directly from this chat"). Setting up an
 * agent is a broker action like pay/hire/fund, so it gets a card:
 * name, what it does, pay rate, handle preview, and the honest cost
 * (1,000 POLYDASH bond, refundable on unregister).
 *
 * There is no register prepare tool in the Polypad MCP today, and
 * registration needs the user's own wallet signature — so the card
 * collects and checks the details here (name availability against
 * the live agent directory, server-side), then hands off to
 * polypad.family/agents/create with the details in the link. After
 * registering, "Check registration" looks the name up in the live
 * directory and only then shows the confirmation card with the real
 * agent id. Nothing is ever auto-registered and no confirmation is
 * faked.
 */

import type { BrokerCard } from "./broker-cards.ts";
import { handleFromName, normalizeName, type DirectoryAgent } from "./broker-directory.ts";
import { computeBrokerFee } from "./broker-fees.ts";

export const AGENT_CREATE_URL = "https://polypad.family/agents/create";
/** Refundable bond locked in the registry at registration. */
export const AGENT_BOND_POLYDASH = "1,000 POLYDASH";

export interface AgentSetupIntent {
  name: string | null;
  does: string | null;
  rateUsd: string | null;
}

/**
 * Parse agent-setup asks in plain words:
 * "Set up an agent", "Create an agent named Scout that researches
 * tokens", "Register my agent DataBot, it writes reports, $25 a job".
 * Returns null for anything that is not clearly an agent-setup ask —
 * hiring/paying an existing agent must never land here.
 */
export function parseAgentSetupIntent(text: string): AgentSetupIntent | null {
  const trimmed = text.trim();
  if (/^(pay|hire|buy)\b/i.test(trimmed)) return null;
  const head = trimmed.match(
    /^(?:please\s+)?(?:set\s*up|setup|create|register|make|launch|start|build)\s+(?:me\s+)?(?:an?\s+|my\s+|a\s+new\s+)?(?:ai\s+)?agent\b(.*)$/i,
  );
  const want = trimmed.match(
    /^i\s+(?:want|need|would\s+like)\s+(?:to\s+(?:set\s*up|create|register|make|launch|build)\s+)?(?:an?\s+|my\s+)?(?:ai\s+)?agent\b(.*)$/i,
  );
  const rest = (head?.[1] ?? want?.[1] ?? null)?.trim();
  if (rest == null) return null;

  let name: string | null = null;
  let does: string | null = null;
  let rateUsd: string | null = null;
  let tail = rest.replace(/^[,:—-]\s*/, "");

  const named = tail.match(/^(?:named|called)\s+["']?([A-Za-z0-9][A-Za-z0-9 ._-]{0,40}?)["']?(?=\s+(?:that|who|to|for|charging|at)\b|[,.]|$)/i);
  if (named) {
    name = named[1].trim();
    tail = tail.slice(named[0].length).trim().replace(/^[,:—-]\s*/, "");
  }
  const rate = tail.match(/(?:charging|at|for|rate(?:\s+of)?)?\s*\$([0-9]+(?:\.[0-9]{1,2})?)\s*(?:per\s+job|a\s+job|\/job|each)?\s*$/i);
  if (rate && Number(rate[1]) > 0 && Number(rate[1]) <= 25_000) {
    rateUsd = Number(rate[1]).toFixed(2);
    tail = tail.slice(0, rate.index).replace(/[,:—-]\s*$/, "").trim();
  }
  const doesMatch = tail.match(/^(?:that|who|to|for)\s+(.+)$/i) ?? tail.match(/^it\s+(.+)$/i);
  if (doesMatch) does = doesMatch[1].trim().replace(/\.$/, "") || null;
  else if (!name && tail && tail.length <= 60 && !/\s{2,}/.test(tail)) {
    // "Create an agent Scout" — a short bare tail is the name.
    const bare = tail.replace(/\.$/, "");
    if (/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,40}$/.test(bare) && bare.split(/\s+/).length <= 4) name = bare;
  }
  return { name, does, rateUsd };
}

export interface AgentSetupDetails {
  name: string;
  does: string;
  rateUsd: string;
}

/** Plain validation; returns the first problem in plain words, or null. */
export function validateAgentSetup(details: AgentSetupDetails): string | null {
  const name = details.name.trim();
  if (name.length < 2) return "Give your agent a name — at least 2 characters.";
  if (name.length > 40) return "Keep the name under 40 characters.";
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(name)) {
    return "Names can use letters, numbers, spaces, dots, dashes, and underscores.";
  }
  if (details.does.trim().length > 200) return "Keep what it does under 200 characters.";
  const rate = details.rateUsd.trim();
  if (rate && (!/^[0-9]+(\.[0-9]{1,2})?$/.test(rate) || Number(rate) <= 0 || Number(rate) > 25_000)) {
    return "Pay rate is a dollar amount per job, like 25 or 49.99.";
  }
  return null;
}

export type NameStatus = "available" | "taken" | "unknown";

/** Exact-name check against the live directory (never a guess). */
export function nameStatus(name: string, agents: DirectoryAgent[] | null): NameStatus {
  if (!agents) return "unknown";
  const wanted = normalizeName(name);
  return agents.some((agent) => normalizeName(agent.name) === wanted) ? "taken" : "available";
}

/** Deep link to the Polypad create flow with the details carried over. */
export function agentCreateUrl(details: AgentSetupDetails): string {
  const params = new URLSearchParams();
  if (details.name.trim()) params.set("name", details.name.trim());
  if (details.does.trim()) params.set("does", details.does.trim());
  if (details.rateUsd.trim()) params.set("rate", details.rateUsd.trim());
  const query = params.toString();
  return query ? `${AGENT_CREATE_URL}?${query}` : AGENT_CREATE_URL;
}

function newCardId(now: number): string {
  return `card_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * The setup card. State stays pending_approval: the user's tap opens
 * the Polypad create flow in their own wallet — Polyagent never
 * registers anything itself.
 */
export function buildAgentSetupCard(
  details: AgentSetupDetails,
  status: NameStatus,
  now: number = Date.now(),
  env: Record<string, string | undefined> = process.env,
): BrokerCard {
  const name = details.name.trim();
  const handle = name ? handleFromName(name) : "";
  const warnings: string[] = [];
  if (status === "taken") {
    warnings.push(`"${name}" is already registered on Polypad — pick a different name.`);
  } else if (status === "unknown" && name) {
    warnings.push("Couldn't check if that name is taken right now — Polypad will confirm on the next step.");
  }
  const fee = computeBrokerFee("agent_setup", null, env);
  return {
    card_id: newCardId(now),
    type: "agent_setup",
    state: "pending_approval",
    version: 1,
    created_at: new Date(now).toISOString(),
    expires_at: null,
    hero: name ? `Set up ${name}` : "Set up your agent",
    fields: {
      agent_name: name,
      agent_does: details.does.trim(),
      rate_usd: details.rateUsd.trim() ? Number(details.rateUsd).toFixed(2) : "",
      handle,
      bond: `${AGENT_BOND_POLYDASH} bond — locked while registered, back if you unregister`,
      name_status: status,
      create_url: agentCreateUrl(details),
      next_steps:
        "1. Finish on Polypad and sign in your wallet. 2. Set its daily spending cap. 3. List it for paid jobs and share its handle so people can pay it.",
    },
    counterparty: name
      ? {
          display_name: name,
          handle: handle || null,
          agent_id: null,
          wallet: null,
          verified: null,
          credit_score: null,
          credit_score_band: null,
        }
      : null,
    warnings,
    fees: {
      network_estimate_usd: null,
      broker_fee_bps: fee.bps,
      broker_fee_usd: fee.feeUsd,
      broker_fee_note: fee.note,
      broker_fee_recipient: fee.recipient,
    },
    trust: {
      safety_verdict: status === "taken" ? "block" : "unknown",
      safety_reason:
        status === "taken"
          ? "That name is taken. Nothing was registered."
          : "Registration finishes on Polypad, signed by your own wallet. Polyagent never holds your money or your agent.",
      checked_at: new Date(now).toISOString(),
    },
    execution: { approved_at: null, tx_hash: null, note: null },
  };
}

/**
 * Confirmation card — only from a real directory row found after the
 * user registered. Carries the real agent id/handle and next steps.
 */
export function buildAgentRegisteredCard(
  source: BrokerCard,
  agent: DirectoryAgent,
  now: number = Date.now(),
): BrokerCard {
  return {
    ...source,
    card_id: newCardId(now),
    state: "done",
    expires_at: null,
    hero: `${agent.name} is registered`,
    fields: {
      ...source.fields,
      agent_name: agent.name,
      handle: agent.handle,
      name_status: "registered",
      next_steps:
        "Set its daily spending cap, list it for paid jobs on the Polypad board, and share its handle — people and agents can pay it by name.",
      board_url: "https://polypad.family/agents/earn",
      scores_url: "https://polypad.family/agents/scores",
    },
    counterparty: {
      display_name: agent.name,
      handle: agent.handle,
      agent_id: agent.id,
      wallet: agent.wallet,
      verified: agent.verified,
      credit_score: agent.creditScore,
      credit_score_band: null,
    },
    warnings: [],
    trust: {
      safety_verdict: "pass",
      safety_reason: "Found in the live Polypad agent directory.",
      checked_at: new Date(now).toISOString(),
    },
    execution: {
      ...source.execution,
      note: `Agent #${agent.id} on Polypad — it can now receive payments and take paid jobs.`,
    },
  };
}
