/**
 * Broker Phase 2: handles, contacts, recents, and trust lookups.
 *
 * Spec: BROKER-CARDS-SPEC-2026-12-14.md §5–§6. The agent directory is
 * real Polypad data: GET https://polypad.family/api/agents/scores
 * returns every registered agent (id, name, wallet, active) with its
 * on-chain Agent Credit Score — the same rows polypad.family/agents
 * renders. There is no standalone credit-score MCP tool, so this
 * endpoint is the score lookup; a missing/unscored agent is honestly
 * "score unknown", never an invented number. Verified status comes
 * from the polypad_agent_verification_status MCP tool (see the pay
 * route). Handles are derived from the registered name (the registry
 * has no separate handle field yet): "Pilot Agent" -> @pilot-agent.
 * Resolution is exact-only — a partial or ambiguous name never picks
 * silently; it returns candidates for the picker (§6 disambiguation).
 */

import type { BrokerCard } from "./broker-cards.ts";

export const AGENT_DIRECTORY_URL = "https://polypad.family/api/agents/scores";

export interface DirectoryAgent {
  id: number;
  name: string;
  handle: string;
  wallet: string | null;
  active: boolean;
  /** On-chain Agent Credit Score, or null when unscored/unknown. */
  creditScore: number | null;
  /** Filled by the Verified lookup when available; null = not checked. */
  verified: boolean | null;
}

/** "Pilot Agent" -> "pilot-agent". */
export function handleFromName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Comparison form: lowercase alphanumerics only ("Pilot Agent" -> "pilotagent"). */
export function normalizeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Score bands, same scale polypad.family shows (300–850):
 * 800+ Elite, 700+ Prime, 600+ Standard, 500+ Building, below New.
 */
export function creditScoreBand(score: number | null): string | null {
  if (score == null || !Number.isFinite(score)) return null;
  if (score >= 800) return "Elite";
  if (score >= 700) return "Prime";
  if (score >= 600) return "Standard";
  if (score >= 500) return "Building";
  return "New";
}

/** Validate the /api/agents/scores payload into directory rows. */
export function parseAgentDirectory(payload: unknown): DirectoryAgent[] {
  if (!payload || typeof payload !== "object") return [];
  const rows = (payload as { agents?: unknown }).agents;
  if (!Array.isArray(rows)) return [];
  const agents: DirectoryAgent[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const item = row as Record<string, unknown>;
    const id = typeof item.id === "number" ? item.id : Number(item.id);
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!Number.isInteger(id) || id <= 0 || !name) continue;
    const scored = item.scored === true;
    const score = typeof item.score === "number" && Number.isFinite(item.score) ? item.score : null;
    agents.push({
      id,
      name,
      handle: handleFromName(name),
      wallet:
        typeof item.wallet === "string" && /^0x[0-9a-fA-F]{40}$/.test(item.wallet)
          ? item.wallet
          : null,
      active: item.active !== false,
      creditScore: scored ? score : null,
      verified: null,
    });
  }
  return agents;
}

let directoryCache: { at: number; agents: DirectoryAgent[] } | null = null;

/**
 * Fetch the live agent directory (60s in-memory cache — scores update
 * daily on-chain and the endpoint itself caches 60s). Throws a plain
 * Error when Polypad does not answer; callers say so honestly instead
 * of resolving a name against stale or invented data.
 */
export async function fetchAgentDirectory(
  fetchImpl: typeof fetch = fetch,
  now: number = Date.now(),
  ttlMs: number = 60_000,
): Promise<DirectoryAgent[]> {
  if (ttlMs > 0 && directoryCache && now - directoryCache.at < ttlMs) {
    return directoryCache.agents;
  }
  const response = await fetchImpl(AGENT_DIRECTORY_URL, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Agent list did not answer (${response.status}).`);
  const agents = parseAgentDirectory(await response.json().catch(() => null));
  if (agents.length === 0) throw new Error("Agent list came back empty.");
  if (ttlMs > 0) directoryCache = { at: now, agents };
  return agents;
}

/** Classic Levenshtein edit distance on normalized names. */
export function editDistance(a: string, b: string): number {
  const left = normalizeName(a);
  const right = normalizeName(b);
  if (left === right) return 0;
  if (!left.length) return right.length;
  if (!right.length) return left.length;
  let prev = Array.from({ length: right.length + 1 }, (_, i) => i);
  for (let i = 1; i <= left.length; i++) {
    const next = [i];
    for (let j = 1; j <= right.length; j++) {
      next[j] = Math.min(
        prev[j] + 1,
        next[j - 1] + 1,
        prev[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
    }
    prev = next;
  }
  return prev[right.length];
}

/**
 * Lookalike check (§6): a name within a small edit distance of a
 * different known name is a scam-shape warning ("Pilot Agents" next
 * to "Pilot Agent", "Quant Trader" vs "Quant Traderr"). Exact matches
 * are not lookalikes. Short names need a tighter bound so "AI" does
 * not flag half the directory.
 */
export function isLookalike(name: string, knownName: string): boolean {
  const a = normalizeName(name);
  const b = normalizeName(knownName);
  if (!a || !b || a === b) return false;
  const distance = editDistance(a, b);
  const bound = Math.min(a.length, b.length) <= 4 ? 1 : 2;
  return distance <= bound;
}

/** Known names (directory + the user's contacts) this name looks like. */
export function lookalikesOf(name: string, knownNames: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const known of knownNames) {
    const key = normalizeName(known);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (isLookalike(name, known)) out.push(known);
  }
  return out;
}

export type RecipientResolution =
  | { kind: "exact"; agent: DirectoryAgent }
  | { kind: "ambiguous"; candidates: DirectoryAgent[] }
  | { kind: "none"; suggestions: DirectoryAgent[] };

function byScoreThenName(a: DirectoryAgent, b: DirectoryAgent): number {
  return (b.creditScore ?? -1) - (a.creditScore ?? -1) || a.name.localeCompare(b.name);
}

/**
 * Resolve what the user typed to a registered agent. Exact name,
 * exact @handle, or numeric agent id resolves. Anything else —
 * partial names included — returns candidates and the user picks;
 * this function never guesses who gets paid.
 */
export function resolveRecipient(query: string, agents: DirectoryAgent[]): RecipientResolution {
  const trimmed = query.trim().replace(/^@/, "");
  const active = agents.filter((agent) => agent.active);
  if (/^[0-9]+$/.test(trimmed)) {
    const byId = active.find((agent) => agent.id === Number(trimmed));
    return byId ? { kind: "exact", agent: byId } : { kind: "none", suggestions: [] };
  }
  const wanted = normalizeName(trimmed);
  if (!wanted) return { kind: "none", suggestions: [] };
  const exact = active.filter(
    (agent) => normalizeName(agent.name) === wanted || normalizeName(agent.handle) === wanted,
  );
  if (exact.length === 1) return { kind: "exact", agent: exact[0] };
  if (exact.length > 1) return { kind: "ambiguous", candidates: exact.sort(byScoreThenName) };
  // A near-miss spelling ("Pilot Agents") is a lookalike warning,
  // not a partial match: suggest, never resolve.
  const lookalikes = active
    .filter((agent) => isLookalike(trimmed, agent.name))
    .sort(byScoreThenName);
  if (lookalikes.length > 0) return { kind: "none", suggestions: lookalikes.slice(0, 8) };
  const partial = active
    .filter((agent) => {
      const name = normalizeName(agent.name);
      return name.startsWith(wanted) || wanted.startsWith(name) || name.includes(wanted);
    })
    .sort(byScoreThenName);
  if (partial.length > 0) return { kind: "ambiguous", candidates: partial.slice(0, 8) };
  return { kind: "none", suggestions: [] };
}

/**
 * Directory search for the picker: exact/prefix/contains on name and
 * handle, best match first, then highest score (never pay-to-rank).
 * An empty query browses the whole directory, score-sorted.
 */
export function searchDirectory(agents: DirectoryAgent[], query: string, limit = 12): DirectoryAgent[] {
  const wanted = normalizeName(query.replace(/^@/, ""));
  const active = agents.filter((agent) => agent.active);
  if (!wanted) return [...active].sort(byScoreThenName).slice(0, limit);
  const rank = (agent: DirectoryAgent): number => {
    const name = normalizeName(agent.name);
    const handle = normalizeName(agent.handle);
    if (name === wanted || handle === wanted) return 0;
    if (name.startsWith(wanted) || handle.startsWith(wanted)) return 1;
    if (name.includes(wanted) || handle.includes(wanted)) return 2;
    if (isLookalike(query, agent.name)) return 3;
    return 4;
  };
  return active
    .map((agent) => ({ agent, rank: rank(agent) }))
    .filter((row) => row.rank < 4)
    .sort((a, b) => a.rank - b.rank || byScoreThenName(a.agent, b.agent))
    .slice(0, limit)
    .map((row) => row.agent);
}

// --- contacts & recents (client-held; nicknames never leave the device
// except as plain names in the pay request's known-names list) ---

export interface BrokerContact {
  agentId: number | null;
  name: string;
  handle: string;
  nickname: string;
  wallet: string | null;
  lastAmountUsd: string | null;
  lastPaidAt: number | null;
  timesPaid: number;
}

export function contactFromAgent(agent: DirectoryAgent, nickname?: string): BrokerContact {
  return {
    agentId: agent.id,
    name: agent.name,
    handle: agent.handle,
    nickname: nickname?.trim() || agent.name,
    wallet: agent.wallet,
    lastAmountUsd: null,
    lastPaidAt: null,
    timesPaid: 0,
  };
}

/** Validate contacts loaded from localStorage (shape only). */
export function parseContacts(value: unknown): BrokerContact[] {
  if (!Array.isArray(value)) return [];
  const out: BrokerContact[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    const item = row as Record<string, unknown>;
    if (typeof item.name !== "string" || !item.name.trim()) continue;
    out.push({
      agentId: typeof item.agentId === "number" ? item.agentId : null,
      name: item.name,
      handle: typeof item.handle === "string" ? item.handle : handleFromName(item.name),
      nickname: typeof item.nickname === "string" && item.nickname.trim() ? item.nickname : item.name,
      wallet: typeof item.wallet === "string" ? item.wallet : null,
      lastAmountUsd: typeof item.lastAmountUsd === "string" ? item.lastAmountUsd : null,
      lastPaidAt: typeof item.lastPaidAt === "number" ? item.lastPaidAt : null,
      timesPaid: typeof item.timesPaid === "number" ? item.timesPaid : 0,
    });
  }
  return out;
}

/** Insert or update a contact, keyed by agent id, else normalized name. */
export function upsertContact(contacts: BrokerContact[], next: BrokerContact): BrokerContact[] {
  const keyOf = (contact: BrokerContact) =>
    contact.agentId != null ? `id:${contact.agentId}` : `name:${normalizeName(contact.name)}`;
  const key = keyOf(next);
  const existing = contacts.find((contact) => keyOf(contact) === key);
  if (!existing) return [next, ...contacts];
  return contacts.map((contact) =>
    keyOf(contact) === key
      ? {
          ...contact,
          ...next,
          nickname: next.nickname && next.nickname !== next.name ? next.nickname : contact.nickname,
          timesPaid: Math.max(contact.timesPaid, next.timesPaid),
          lastPaidAt: Math.max(contact.lastPaidAt ?? 0, next.lastPaidAt ?? 0) || null,
        }
      : contact,
  );
}

/**
 * Recents from the user's own pay cards (§6): approved/done cards
 * only — a card the user merely looked at is not a payment habit.
 * Newest first, one row per recipient, with the last amount for
 * "Pay again" chips.
 */
export function recentsFromCards(cards: BrokerCard[], limit = 6): BrokerContact[] {
  const byKey = new Map<string, BrokerContact>();
  const sorted = [...cards].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  for (const card of sorted) {
    if (card.type !== "pay" || !card.counterparty) continue;
    if (card.state !== "approved" && card.state !== "done") continue;
    const name = card.counterparty.display_name;
    const key = card.counterparty.agent_id != null
      ? `id:${card.counterparty.agent_id}`
      : `name:${normalizeName(name)}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.timesPaid += 1;
      continue;
    }
    byKey.set(key, {
      agentId: card.counterparty.agent_id ?? null,
      name,
      handle: card.counterparty.handle ?? handleFromName(name),
      nickname: name,
      wallet: card.counterparty.wallet ?? null,
      lastAmountUsd: card.fields.amount_usd ?? null,
      lastPaidAt: Date.parse(card.execution.approved_at ?? card.created_at) || null,
      timesPaid: 1,
    });
  }
  return [...byKey.values()]
    .sort((a, b) => (b.lastPaidAt ?? 0) - (a.lastPaidAt ?? 0))
    .slice(0, limit);
}

// --- quote safety: fund-buy-verdict + token-protections, read honestly ---

export interface QuoteSafety {
  verdict: "pass" | "caution" | "block" | "unknown";
  reason: string;
  /** Token the checks ran on, e.g. "USDG". */
  checkedToken: string | null;
  /** "2 of 5 protection checks met" when protections answered. */
  protections: string | null;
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
 * Map a polypad_fund_buy_verdict result to a swap-card safety verdict.
 *
 * The fund verdict answers "may a fund buy this?" — one of its checks
 * (token_verified / fund_membership) is the fund allowlist rule,
 * which is not swap safety: ETH -> USDG is blocked there only
 * because USDG is not a fund asset. That check is excluded here and
 * the exclusion is disclosed in the reason when it fired. Every
 * other check maps fail-closed: a failed check blocks, an
 * unconfirmed check cautions, all-met passes. A verdict that did not
 * answer is "unknown" — the card says the check could not run and
 * Approve stays off (§5 fail closed).
 */
export function safetyFromFundVerdict(resultText: string): QuoteSafety {
  const payload = parseJsonObject(resultText);
  const unknown: QuoteSafety = {
    verdict: "unknown",
    reason: "Couldn't run the safety check for this token — try again in a minute. Nothing was sent.",
    checkedToken: null,
    protections: null,
  };
  if (!payload || payload.ok !== true || typeof payload.verdict !== "string") return unknown;
  const token = payload.token as { symbol?: unknown } | undefined;
  const symbol = typeof token?.symbol === "string" ? token.symbol : null;
  const checks = Array.isArray(payload.checks) ? payload.checks : [];
  const relevant = checks.filter(
    (check): check is Record<string, unknown> =>
      !!check && typeof check === "object" &&
      (check as Record<string, unknown>).id !== "token_verified" &&
      (check as Record<string, unknown>).id !== "fund_membership",
  );
  const allowlistBlocked = checks.some(
    (check) =>
      !!check && typeof check === "object" &&
      ((check as Record<string, unknown>).id === "token_verified" ||
        (check as Record<string, unknown>).id === "fund_membership") &&
      (check as Record<string, unknown>).status === "not_met",
  );
  const plain = (check: Record<string, unknown>) =>
    typeof check.plain === "string" && check.plain ? check.plain : "";
  const failed = relevant.filter((check) => check.status === "not_met");
  const unconfirmed = relevant.filter((check) => check.status === "unknown");
  const protections =
    payload.protections && typeof payload.protections === "object"
      ? (payload.protections as { met?: unknown; of?: unknown })
      : null;
  const protectionsLine =
    protections && typeof protections.met === "number" && typeof protections.of === "number" && protections.of > 0
      ? `${protections.met} of ${protections.of} protection checks met`
      : null;
  const allowlistNote = allowlistBlocked
    ? " (Not on the fund allowlist — that rule is for funds, not swaps.)"
    : "";
  if (failed.length > 0) {
    return {
      verdict: "block",
      reason: `Safety check blocked ${symbol ?? "this token"}: ${plain(failed[0])}`,
      checkedToken: symbol,
      protections: protectionsLine,
    };
  }
  // A simulated buy-sell that could not quote is a block in the fund
  // verdict (unknown status, block reason) — keep that fail-closed.
  const simUnquoted = unconfirmed.find((check) => check.id === "simulated_buy_sell");
  if (simUnquoted) {
    return {
      verdict: "block",
      reason: `Safety check blocked ${symbol ?? "this token"}: ${plain(simUnquoted)}`,
      checkedToken: symbol,
      protections: protectionsLine,
    };
  }
  if (unconfirmed.length > 0) {
    return {
      verdict: "caution",
      reason: `Caution on ${symbol ?? "this token"}: ${plain(unconfirmed[0])}${allowlistNote}`,
      checkedToken: symbol,
      protections: protectionsLine,
    };
  }
  if (relevant.length === 0) return { ...unknown, checkedToken: symbol };
  const sim = relevant.find((check) => check.id === "simulated_buy_sell");
  return {
    verdict: "pass",
    reason: `Safety check passed for ${symbol ?? "this token"}${sim ? `: ${plain(sim)}` : "."}${allowlistNote}`,
    checkedToken: symbol,
    protections: protectionsLine,
  };
}

/**
 * Plain protections line from polypad_token_protections, or null when
 * the token is not a Polypad launch (the tool answers not_found) —
 * null means "no protections reading", never "all good".
 */
export function protectionsLineFromResult(resultText: string): string | null {
  const payload = parseJsonObject(resultText);
  if (!payload || payload.ok !== true) return null;
  const met = typeof payload.met === "number" ? payload.met : null;
  const of = typeof payload.of === "number" ? payload.of : null;
  if (met == null || of == null || of <= 0) return null;
  const symbol = typeof payload.symbol === "string" ? payload.symbol : "Token";
  return `${symbol}: ${met} of ${of} protection checks met`;
}
