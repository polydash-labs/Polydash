/**
 * Raeto trust + model-routing tools (v2.7.0) — the account layer for
 * agentic finance on Robinhood Chain, read through its REST API.
 *
 * Raeto gives each agent one balance, a budget and a history: 400+ models
 * through one OpenAI-compatible key, auto routing (raeto/auto picks the
 * cheapest model that can do the job), Raeto Pay, and receipts sealed on
 * Robinhood Chain every hour with a daily statement on the ERC-8004
 * registry. That record is what the Trust API judges: five rungs
 * (New $0 / Active $500 / Steady $2,500 / Earning $10,000 / Established
 * $25,000), each taking real time and real money — nobody can buy their
 * way up, and holding $RAETO changes nothing.
 *
 * API: REST only (Raeto has its own remote MCP server at
 * api.raeto.cc/mcp, but Polypad wraps the REST API like SocialScan — the
 * tools below are what Polypad's own flows need). Base
 * https://api.raeto.cc/v1. KEYLESS: all three endpoints below answer
 * without a key — the trust check and the models list are free by design
 * (docs: "Free. No key. One call."), and /v1/route/preview is the free
 * preview of the router. The keyed endpoints (/v1/route itself, which
 * 402s without a key, and /v1/chat/completions, which spends a funded
 * balance) are NOT wrapped here — model calls are a separate spend call.
 *
 * Verified live Dec 3, 2026 (no key):
 * - GET /v1/trust/20741 → full record: rung Steady (level 2), 4 weeks on
 *   record, verdict {answer "limited", label "Small amounts",
 *   limit_usd 1000, reasons, strengths, raise, next, backing,
 *   multiplier 1.5, ceiling_usd 2500}, signed_limit EIP-712 payload
 *   (domain "Raeto Trust", chainId 4663, message limitUsd "1000000000"
 *   = $1,000 in 6-decimal units) + a `signed` AgentTrust payload.
 * - GET /v1/trust/1 → full object, record:false, verdict {answer
 *   "unknown", label "No record", limit_usd 0}. A real id with no
 *   history still answers — it is NOT a 404.
 * - GET /v1/trust/researcher-01 → HTTP 404 {"error":"not found"}.
 *   That is the honest not-found: the tool returns found:false and
 *   never invents a verdict.
 * - GET /v1/models → 446 models (raeto/auto, auto:cheap/fast/code/
 *   reason + provider models); pricing is per-token USD as strings
 *   ({prompt, completion, input_cache_read}).
 * - POST /v1/route/preview {"messages":[...]} → HTTP 200, full router
 *   decision: {tier "fast", model "mistralai/mistral-small-3.2-24b-
 *   instruct", reasons ["simple request"], fallbacks, estimate
 *   {model_usd 0.000101, top_model_usd 0.005018, saved_pct 98},
 *   fee_usd 0.0002}. fee_usd is what a real /v1/route call would cost;
 *   the preview itself spends nothing. POST /v1/route without a key
 *   402s ("Payment required") — the preview is the keyless path.
 *
 * Trust answers: yes / limited / not_yet / no / unknown. A "no" is a red
 * flag right now (spending spike, burst of payees, near zero, refusals,
 * stopped record, changed owner, Priors default) and the limit is $0.
 * The limit is a suggestion — how much you could afford to lose on an
 * escrow, a pay-later or a loan — never a guarantee. Check again before
 * each new payment: answers change as the record does. Up to 120 trust
 * checks a minute per caller.
 *
 * LATENCY NOTE (Dec 3, 2026): /v1/trust for an agent WITH a record takes
 * ~13–15s — the verdict is recomputed from the on-chain statements on
 * every call — while a no-record id answers in ~1.5s, and /v1/models and
 * /v1/route/preview answer in ~1.5s. The trust handler therefore uses a
 * 25s timeout; models and route preview stay at 8s.
 */
import { ApiError, cached, optUint, type Ctx } from './core';

const RAETO_API = 'https://api.raeto.cc/v1';
const UA = 'Polypad/2.5 (+https://polypad.family)';
const FETCH_TIMEOUT_MS = 8_000;
/** Trust verdicts recompute from on-chain statements: ~13–15s observed. */
const TRUST_TIMEOUT_MS = 25_000;

/** The five trust rungs, per raeto.cc/trust. */
const RUNGS = ['New', 'Active', 'Steady', 'Earning', 'Established'] as const;

/** One error code for every upstream failure, naming the source. */
function unavailable(detail?: string): ApiError {
  return new ApiError(
    503,
    'raeto_unavailable',
    detail ?? 'Raeto did not answer, or answered in a format this server could not read. Try again shortly.',
  );
}

type FetchResult = { status: number; body: unknown };

async function fetchRaw(path: string, init?: RequestInit, timeoutMs: number = FETCH_TIMEOUT_MS): Promise<FetchResult> {
  let res: Response;
  try {
    res = await fetch(`${RAETO_API}${path}`, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json', 'user-agent': UA, ...(init?.headers ?? {}) },
      ...init,
    });
  } catch {
    throw unavailable();
  }
  const text = await res.text();
  let body: unknown = null;
  if (text !== '') {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      throw unavailable();
    }
  }
  return { status: res.status, body };
}

/**
 * GET that treats 404 as "not found" (null) instead of an upstream
 * failure — a lookup miss is a normal outcome, not an error. A body
 * carrying {"error": "not found"} is the same outcome.
 */
async function fetchJson(path: string, timeoutMs: number = FETCH_TIMEOUT_MS): Promise<unknown> {
  const { status, body } = await fetchRaw(path, undefined, timeoutMs);
  if (status === 404) return null;
  if (body !== null && typeof body === 'object' && !Array.isArray(body) && (body as Record<string, unknown>).error === 'not found') {
    return null;
  }
  if (status >= 400) throw unavailable(`Raeto answered HTTP ${status}. Try again shortly.`);
  return body;
}

/** POST with a JSON body. Any non-2xx is an upstream failure. */
async function fetchPostJson(path: string, payload: Record<string, unknown>): Promise<unknown> {
  const { status, body } = await fetchRaw(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (status >= 400) throw unavailable(`Raeto answered HTTP ${status}. Try again shortly.`);
  return body;
}

// ---------------------------------------------------------------- helpers

type Obj = Record<string, unknown>;

function asObj(v: unknown): Obj {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
}

function arrOf(v: unknown, keys: string[]): unknown[] {
  const o = asObj(v);
  for (const k of keys) if (Array.isArray(o[k])) return o[k] as unknown[];
  if (Array.isArray(v)) return v as unknown[];
  return [];
}

function strOf(o: Obj, keys: string[]): string {
  for (const k of keys) if (typeof o[k] === 'string' && (o[k] as string) !== '') return o[k] as string;
  return '';
}

function numOf(o: Obj, keys: string[]): number | null {
  for (const k of keys) {
    if (typeof o[k] === 'number' && Number.isFinite(o[k] as number)) return o[k] as number;
    if (typeof o[k] === 'string' && (o[k] as string) !== '' && Number.isFinite(Number(o[k]))) return Number(o[k]);
  }
  return null;
}

function reqStr(input: Record<string, unknown>, field: string, what: string): string {
  const v = typeof input[field] === 'string' ? (input[field] as string).trim() : '';
  if (!v) throw new ApiError(400, 'invalid_params', `${field} is required: ${what}.`, { field });
  return v;
}

/** Optional enum param: default when absent, invalid_params otherwise. */
function optEnum(input: Record<string, unknown>, field: string, allowed: readonly string[], fallback: string): string {
  const v = typeof input[field] === 'string' ? input[field].trim().toLowerCase() : '';
  if (v === '') return fallback;
  if (!(allowed as readonly string[]).includes(v)) {
    throw new ApiError(400, 'invalid_params', `${field} must be one of ${allowed.join(', ')}.`, { field });
  }
  return v;
}

function verdictView(v: Obj): Record<string, unknown> {
  const backing = asObj(v.backing);
  const next = asObj(v.next);
  const nextRung = asObj(next.rung);
  return {
    answer: strOf(v, ['answer']),
    label: strOf(v, ['label']),
    limitUsd: numOf(v, ['limit_usd', 'limitUsd']),
    reasons: Array.isArray(v.reasons) ? (v.reasons as unknown[]).filter((r) => typeof r === 'string') : [],
    strengths: Array.isArray(v.strengths) ? (v.strengths as unknown[]).filter((s) => typeof s === 'string') : [],
    risk: strOf(v, ['risk']),
    method: strOf(v, ['method']),
    raise: strOf(v, ['raise']),
    ceilingUsd: numOf(v, ['ceiling_usd', 'ceilingUsd']),
    multiplier: numOf(v, ['multiplier']),
    backing: {
      earned: numOf(backing, ['earned']),
      income: numOf(backing, ['income']),
      repaid: numOf(backing, ['repaid']),
      spending: numOf(backing, ['spending']),
      skin: numOf(backing, ['skin']),
      ownMoney: numOf(backing, ['own_money', 'ownMoney']),
      owner: numOf(backing, ['owner']),
    },
    next:
      nextRung && Object.keys(nextRung).length > 0
        ? {
            rung: { level: numOf(nextRung, ['level']), name: strOf(nextRung, ['name']) },
            needs: strOf(next, ['needs']),
            limitUsd: numOf(next, ['limit_usd', 'limitUsd']),
            ceilingUsd: numOf(next, ['ceiling_usd', 'ceilingUsd']),
          }
        : null,
  };
}

/** The EIP-712 signed limit, passed through verbatim — it is public data (a signature over public facts), and a contract check needs it whole. */
function signedLimitView(s: Obj): Record<string, unknown> | null {
  if (Object.keys(s).length === 0) return null;
  return {
    domain: asObj(s.domain),
    message: asObj(s.message),
    attester: strOf(s, ['attester']),
    signature: strOf(s, ['signature']),
  };
}

// ---------------------------------------------------------------- tools

export async function raetoTrustCheck(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const agentId = reqStr(input, 'agentId', 'a Raeto agent number (e.g. 20741) or wallet address (0x…).');
  // Docs: risk=careful halves the limit, bold doubles it (never past the
  // ceiling); standard is the default. The ceiling and red flags hold
  // either way.
  const risk = optEnum(input, 'risk', ['standard', 'careful', 'bold'], 'standard');
  const path = `/trust/${encodeURIComponent(agentId)}${risk === 'standard' ? '' : `?risk=${risk}`}`;
  const raw = await cached(ctx, `raeto:trust:${agentId}:${risk}`, 60_000, () => fetchJson(path, TRUST_TIMEOUT_MS));
  if (raw === null) {
    return {
      ok: true,
      source: 'Raeto Trust API (raeto.cc/trust) — free, no key.',
      agentId,
      found: false,
      note: `Raeto has no answer for "${agentId}" — that id is not on Raeto at all (not the same as having no record: a real agent with no history still answers with verdict "unknown"). Check the agent number or wallet address, or look the agent up on Raeto first.`,
    };
  }
  const t = asObj(raw);
  const rung = asObj(t.rung);
  const verdict = asObj(t.verdict);
  const answer = strOf(verdict, ['answer']);
  const record = t.record === true;
  return {
    ok: true,
    source: 'Raeto Trust API (raeto.cc/trust) — a signed verdict from the agent\'s on-chain ERC-8004 record on Robinhood Chain.',
    agentId: strOf(t, ['agent_id', 'agentId']) || agentId,
    found: true,
    record,
    status: strOf(t, ['status']),
    asleep: t.asleep === true,
    wallet: strOf(t, ['wallet']),
    rung: { level: numOf(rung, ['level']), name: strOf(rung, ['name']) },
    weeksOnRecord: numOf(t, ['weeks_on_record', 'weeksOnRecord']),
    daysOnRecord: numOf(t, ['days_on_record', 'daysOnRecord']),
    income30dUsd: numOf(t, ['income_30d_usd', 'income30dUsd']),
    payers30d: numOf(t, ['payers_30d', 'payers30d']),
    spent30dUsd: numOf(t, ['spent_30d_usd', 'spent30dUsd']),
    ownMoneyUsd: numOf(t, ['own_money_usd', 'ownMoneyUsd']),
    flags: Array.isArray(t.flags) ? (t.flags as unknown[]).filter((f) => typeof f === 'string') : [],
    issuedAt: strOf(t, ['issued_at', 'issuedAt']),
    expiresAt: strOf(t, ['expires_at', 'expiresAt']),
    verdict: verdictView(verdict),
    signedLimit: signedLimitView(asObj(t.signed_limit ?? t.signed)),
    reading:
      answer === 'unknown'
        ? 'No record: this agent is on Raeto but has no history yet, so there is nothing to judge it on and the limit is $0. It goes on record by using Raeto — the limit only grows with real time and real money.'
        : answer === 'no'
          ? 'Not now: a red flag is live right now (spending spike, burst of payees, running near zero, refusals, stopped record, changed owner, or a Priors default) and the limit is $0. Hold any payout until the flag clears — usually within 72 hours of things going back to normal.'
          : `The limit is what it is safe to extend this agent on credit — how much you could afford to lose on an escrow, a pay-later or a loan. It is a suggestion, never a guarantee. Check again before each new payment: answers change as the record does. Rungs: ${RUNGS.join(' → ')}.`,
  };
}

function modelView(m: Obj): Record<string, unknown> {
  const pricing = asObj(m.pricing);
  return {
    id: strOf(m, ['id']),
    name: strOf(m, ['name']),
    ownedBy: strOf(m, ['owned_by', 'ownedBy']),
    contextLength: numOf(m, ['context_length', 'contextLength']),
    isOpenWeight: m.is_open_weight === true,
    // Per-token USD prices (the API sends them as strings).
    pricing: {
      prompt: numOf(pricing, ['prompt']),
      completion: numOf(pricing, ['completion']),
      inputCacheRead: numOf(pricing, ['input_cache_read', 'inputCacheRead']),
    },
    description: strOf(m, ['description']).slice(0, 300),
  };
}

export async function raetoModels(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const limit = optUint(input.limit, 'limit', 20, 1, 100);
  const q = typeof input.q === 'string' ? input.q.trim().toLowerCase() : '';
  const out = asObj(await cached(ctx, 'raeto:models', 60_000, () => fetchJson('/models')));
  const all = arrOf(out, ['data', 'models', 'items']).map((m) => asObj(m));
  const matched =
    q === ''
      ? all
      : all.filter((m) => `${strOf(m, ['id'])} ${strOf(m, ['name'])}`.toLowerCase().includes(q));
  return {
    ok: true,
    source: 'Raeto API (raeto.cc) — 400+ models through one key, free list, no key.',
    modelsFound: matched.length,
    showing: Math.min(matched.length, limit),
    models: matched.slice(0, limit).map(modelView),
    note: 'Prices are per-token USD (prompt / completion). raeto/auto sends each request to the cheapest model that can do the job; auto:cheap, auto:fast, auto:code and auto:reason bias it. Model calls themselves need a funded Raeto key — this list is only the catalogue.',
  };
}

const MESSAGE_ROLES = ['system', 'user', 'assistant', 'tool'] as const;

function reqMessages(input: Record<string, unknown>): { role: string; content: string }[] {
  const raw = input.messages;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ApiError(400, 'invalid_params', 'messages is required: an array of {role, content} objects, e.g. [{"role":"user","content":"Summarize this ticket in one line"}].', { field: 'messages' });
  }
  if (raw.length > 50) {
    throw new ApiError(400, 'invalid_params', 'messages holds at most 50 entries.', { field: 'messages' });
  }
  let totalChars = 0;
  const messages = raw.map((entry, i) => {
    const m = asObj(entry);
    const role = typeof m.role === 'string' ? m.role.trim().toLowerCase() : '';
    const content = typeof m.content === 'string' ? m.content : '';
    if (!(MESSAGE_ROLES as readonly string[]).includes(role)) {
      throw new ApiError(400, 'invalid_params', `messages[${i}].role must be one of ${MESSAGE_ROLES.join(', ')}.`, { field: 'messages' });
    }
    if (content.trim() === '') {
      throw new ApiError(400, 'invalid_params', `messages[${i}].content must not be empty.`, { field: 'messages' });
    }
    totalChars += content.length;
    return { role, content };
  });
  if (totalChars > 20_000) {
    throw new ApiError(400, 'invalid_params', 'messages total more than 20,000 characters — shorten the request.', { field: 'messages' });
  }
  return messages;
}

function optModels(input: Record<string, unknown>): Record<string, string> | undefined {
  const raw = input.models;
  if (raw === undefined || raw === null) return undefined;
  const o = asObj(raw);
  const out: Record<string, string> = {};
  for (const tier of ['fast', 'mid', 'top'] as const) {
    if (typeof o[tier] === 'string' && (o[tier] as string).trim() !== '') out[tier] = (o[tier] as string).trim();
  }
  if (Object.keys(out).length === 0) {
    throw new ApiError(400, 'invalid_params', 'models must name at least one tier: {fast, mid, top} model ids.', { field: 'models' });
  }
  return out;
}

export async function raetoRoutePreview(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const messages = reqMessages(input);
  const models = optModels(input);
  const floor = optEnum(input, 'floor', ['mid', 'top'], '');
  const maxTokens = input.maxTokens === undefined ? undefined : optUint(input.maxTokens, 'maxTokens', 0, 1, 100_000);
  const payload: Record<string, unknown> = { messages };
  if (models !== undefined) payload.models = models;
  if (floor !== '') payload.floor = floor;
  if (maxTokens !== undefined) payload.max_tokens = maxTokens;
  // No cache: a preview is a fresh router decision for this exact
  // request, and the endpoint is free — there is nothing to save.
  void ctx;
  const out = asObj(await fetchPostJson('/route/preview', payload));
  const estimate = asObj(out.estimate);
  return {
    ok: true,
    source: 'Raeto router preview (raeto.cc) — the cheapest-model decision, free, no key.',
    routing: strOf(out, ['routing']),
    tier: strOf(out, ['tier']),
    model: strOf(out, ['model']),
    mode: strOf(out, ['mode']),
    reasons: Array.isArray(out.reasons) ? (out.reasons as unknown[]).filter((r) => typeof r === 'string') : [],
    fallbacks: Array.isArray(out.fallbacks) ? (out.fallbacks as unknown[]).filter((f) => typeof f === 'string') : [],
    approxInputTokens: numOf(out, ['approx_input_tokens', 'approxInputTokens']),
    topModel: strOf(out, ['top_model', 'topModel']),
    models: asObj(out.models),
    estimate: {
      assumedOutputTokens: numOf(estimate, ['assumed_output_tokens', 'assumedOutputTokens']),
      modelUsd: numOf(estimate, ['model_usd', 'modelUsd']),
      topModelUsd: numOf(estimate, ['top_model_usd', 'topModelUsd']),
      savedPct: numOf(estimate, ['saved_pct', 'savedPct']),
    },
    feeUsd: numOf(out, ['fee_usd', 'feeUsd']),
    note: 'This is a preview only: it picks the model and estimates the cost, it does not call any model and spends nothing. fee_usd is what a real /v1/route call would charge ($0.0002 a decision) — the preview itself is free. Call the picked model yourself with your own provider key, or through Raeto with a funded key.',
  };
}
