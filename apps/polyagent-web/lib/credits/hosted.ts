/**
 * Hosted OpenAI proxy (docs/polyagent-credits.md, v1).
 *
 * Endpoint: POST /api/credits/chat. The server key
 * POLYAGENT_OPENAI_API_KEY lives only on the server; clients send the
 * Polyagent session token.
 *
 * Reserve-then-settle: reserve the maximum this request may cost first
 * (conditional decrement — if no row updates, OpenAI is never called),
 * call https://api.openai.com/v1/responses, meter from
 * response.completed usage (never from a client-sent number), debit the
 * actual marked-up cost and release the rest. Request id unique: a retry
 * does not double-reserve. On failure before usage is known, release the
 * reserve.
 *
 * Default model: GPT-6.2 Sol (gpt-6.2-sol; OpenAI list $2.00 input /
 * $0.10 cached / $10.00 output per 1M tokens — verified Dec 12, 2026
 * against OpenAI's pricing docs; product decision Dec 12-13, 2026).
 * GPT-6.3 Astra (gpt-6.3-astra, $8.00 / $0.40 / $40.00) is the
 * "Max power" picker option; GPT-6 Luna (gpt-6-luna, $0.10 / $0.01
 * cached / $0.50) is the economy option since Dec 19, 2026 — it
 * replaced gpt-4o-mini ahead of that model's Jan 14, 2027 shutdown,
 * and is OpenAI's named replacement for the retiring GPT-4 family.
 * (gpt-5-mini was the first candidate but shut down Dec 11, 2026.)
 * Per-model rates live in MODEL_PRICING
 * below (code, so metering is correct per model with no env change);
 * the POLYAGENT_CREDITS_*_USD_PER_MILLION env vars remain the fallback
 * for a model added via POLYAGENT_CREDITS_ALLOWED_MODELS that is not
 * in the table. Cached input tokens bill at the model's cached rate;
 * only an unpriced fallback model can bill them at the full input
 * rate, and then the reply says so (cachedInputBilledAtFullRate).
 * NOTE: Sol/Astra are reasoning models — reasoning tokens are billed
 * as output tokens even though they are never visible in the reply.
 *
 * Live search (below): a client may ask for `search: "web"`. The proxy
 * — never the client — adds OpenAI's server-side `web_search` tool to
 * the request. Web search is billed $0.01 per call (OpenAI $10 per 1,000
 * calls) at the configured POLYAGENT_CREDITS_SEARCH_USD_PER_CALL, with
 * the same markup as tokens, and the reserve covers the per-reply call
 * cap so the server never debits more than it reserved. Search is OFF
 * until the price is set (it defaults to 0): a search request with no
 * price configured 503s with a plain-language "not set up yet" message
 * and never calls OpenAI. Search content tokens are inside the usage
 * input tokens, so they are already metered by the token path. X search
 * has NO OpenAI equivalent: search "x" or "both" 503s with a plain
 * message saying so — never a faked result. Voice and image live on
 * their own hosted routes (lib/credits/voice-image.ts): transcription,
 * read-aloud, and image generation, each metered through Poly credits
 * with the same reserve-then-settle and config-gate pattern.
 *
 * Limits: one hosted request per user at a time, a max output-token cap,
 * and a per-minute request cap. (The in-process caps below are per
 * serverless instance; the reserve itself is the durable guard.)
 */

import type { AccountStore } from "../account-store.ts";
import { envInt, envNum } from "./constants.ts";
import { wrapUntrustedToolResult } from "../injection-guard.ts";

export const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";
/**
 * Per-message character cap (Dec 13, 2026 Grok live test: a 50,000-char
 * message was accepted silently). 32,000 chars is roughly 8k tokens —
 * a long paste still fits, one message can't eat the whole context or
 * reserve, and the client warns before send at the same limit. The
 * 200,000-char total-history cap below stays for long conversations.
 */
export const MAX_MESSAGE_CHARS = 32_000;
export const MESSAGE_TOO_LONG_ERROR = `That message is too long — keep one message under ${MAX_MESSAGE_CHARS.toLocaleString("en-US")} characters. Split it into parts and send them one at a time. Nothing was charged.`;
export const LOW_BALANCE_ERROR = "Your Poly credit balance is too low for this reply — nothing was charged. Top up, or claim the free $5 if you haven't yet, then try again.";
export const DEFAULT_MODEL = "gpt-6.2-sol";
/** "Max power" picker option (OpenAI $8.00 / $0.40 cached / $40.00 per 1M). */
export const MAX_POWER_MODEL = "gpt-6.3-astra";
/** Economy option on the hosted allowlist (OpenAI $0.10 / $0.50 per 1M). */
export const ECONOMY_MODEL = "gpt-6-luna";

/**
 * OpenAI list prices per 1M tokens (input / cached input / output),
 * verified Dec 12, 2026. Metering reads this table per model, so a
 * Sol reply, an Astra reply, and a Luna reply each settle at their
 * own rate. gpt-5.2 stays priced (retired from the picker Dec 13,
 * 2026) and gpt-4o-mini stays priced (economy until Dec 19, 2026;
 * shuts down Jan 14, 2027) so an env allowlist that still names
 * either meters correctly until it is updated.
 */
export const MODEL_PRICING: Record<string, { inputUsdPerMillion: number; cachedInputUsdPerMillion: number; outputUsdPerMillion: number }> = {
  "gpt-6.2-sol": { inputUsdPerMillion: 2.0, cachedInputUsdPerMillion: 0.1, outputUsdPerMillion: 10.0 },
  "gpt-6.3-astra": { inputUsdPerMillion: 8.0, cachedInputUsdPerMillion: 0.4, outputUsdPerMillion: 40.0 },
  "gpt-6-luna": { inputUsdPerMillion: 0.1, cachedInputUsdPerMillion: 0.01, outputUsdPerMillion: 0.5 },
  "gpt-4o-mini": { inputUsdPerMillion: 0.15, cachedInputUsdPerMillion: 0.075, outputUsdPerMillion: 0.6 },
  "gpt-5.2": { inputUsdPerMillion: 1.75, cachedInputUsdPerMillion: 0.175, outputUsdPerMillion: 14.0 },
};

/**
 * Models the hosted proxy may serve, from
 * POLYAGENT_CREDITS_ALLOWED_MODELS (comma-separated). Default:
 * GPT-6.2 Sol (default), GPT-6.3 Astra (Max power), GPT-6 Luna
 * (economy). The default model is Sol when it is on the list.
 */
export function allowedModels(env: Env): { models: string[]; default: string } {
  const listed = (env.POLYAGENT_CREDITS_ALLOWED_MODELS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const models = listed.length > 0 ? [...new Set(listed)] : [DEFAULT_MODEL, MAX_POWER_MODEL, ECONOMY_MODEL];
  return { models, default: models.includes(DEFAULT_MODEL) ? DEFAULT_MODEL : models[0] };
}

type Env = Record<string, string | undefined>;

export type ReasoningEffort = "none" | "low" | "medium" | "high";

/**
 * Reasoning effort for one hosted turn (Dec 12, 2026 latency pass).
 * OpenAI's GPT-5.2 guide: effort "none" is the model's own default and
 * the low-latency setting; "medium" is the deeper setting to reach for
 * when a turn should think harder (research mode). Nothing set the
 * effort before, so every turn rode the API default — fast, but one
 * silent API-default change away from slow, and research turns never
 * got the deeper setting. Now the proxy sets it explicitly per mode:
 * interactive chat "none", research "medium" (the client asks; the
 * server validates and caps at "high" — "xhigh" is never served, its
 * token burn is unbounded against a fixed reserve).
 *
 * Model guard, because a wrong effort 400s the whole turn:
 *  - non-reasoning models (the pre-GPT-5 line, e.g. the retired
 *    gpt-4o-mini economy pick) reject `reasoning` — omit the field.
 *    The current economy pick, gpt-6-luna, accepts "none".
 *  - "none" exists only on some models (gpt-5.1, gpt-5.2, gpt-6-sol,
 *    gpt-6-luna, gpt-6.1-terra). The GPT-6.2/6.3 line chosen as
 *    default + Max power (gpt-6.2-sol, gpt-6.3-astra, Dec 12, 2026)
 *    REJECTS "none" with a 400 and defaults to "medium" — so a fast
 *    ("none") request maps to "low", that line's fastest setting.
 *    Without this mapping every ordinary chat turn on the new default
 *    would either 400 or silently ride medium.
 *  - -pro variants floor at "medium" (they reject none/low too).
 *  - "medium"/"high" are accepted across the GPT-5/6 family.
 * Returns undefined when the field must be omitted.
 */
const NONE_EFFORT_MODELS = new Set(["gpt-5.1", "gpt-5.2", "gpt-6-sol", "gpt-6-luna", "gpt-6.1-terra"]);

export function reasoningEffortFor(model: string, requested: unknown): ReasoningEffort | undefined {
  const effort: ReasoningEffort | undefined =
    requested === "none" || requested === "low" || requested === "medium" || requested === "high"
      ? requested
      : undefined;
  if (!effort) return undefined;
  if (!/^gpt-[5-9]/.test(model)) return undefined;
  if (effort === "none") {
    if (NONE_EFFORT_MODELS.has(model)) return "none";
    return model.includes("-pro") ? "medium" : "low";
  }
  if (effort === "low" && model.includes("-pro")) return "medium";
  return effort;
}

export function hostedPricing(env: Env, model?: string): {
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  /** Per-1M price for prompt-cache reads, from MODEL_PRICING for the
   *  picked model. 0 only for a fallback model with no cached rate
   *  configured: cached tokens then bill at the full input rate and
   *  the reply says so (cachedInputBilledAtFullRate). */
  cachedInputUsdPerMillion: number;
  markupBps: number;
  maxOutputTokens: number;
  perMinuteCap: number;
} {
  // Per-model table wins for known models, so reserve and settle are
  // correct for Sol, Astra, and mini with no env change. The env
  // rates are the fallback for an allowlisted model not in the table.
  const table = model ? MODEL_PRICING[model] : undefined;
  return {
    inputUsdPerMillion: table?.inputUsdPerMillion ?? envNum(env, "POLYAGENT_CREDITS_INPUT_USD_PER_MILLION", 0),
    outputUsdPerMillion: table?.outputUsdPerMillion ?? envNum(env, "POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION", 0),
    cachedInputUsdPerMillion: table?.cachedInputUsdPerMillion ?? envNum(env, "POLYAGENT_CREDITS_CACHED_INPUT_USD_PER_MILLION", 0),
    markupBps: envInt(env, "POLYAGENT_CREDITS_MARKUP_BPS", 0),
    maxOutputTokens: envInt(env, "POLYAGENT_CREDITS_MAX_OUTPUT_TOKENS", 4096),
    perMinuteCap: envInt(env, "POLYAGENT_CREDITS_HOSTED_RPM", 10),
  };
}

/**
 * Token usage as OpenAI reports it: input/output counts plus the
 * prompt-cache subset of the input (usage.input_tokens_details
 * .cached_tokens). Null when the counts are missing or malformed.
 * Sol/Astra are reasoning models: reasoning tokens arrive inside
 * output_tokens and are billed as output, even though the reply never
 * shows them.
 */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}

export function parseTokenUsage(usage: unknown): TokenUsage | null {
  if (!usage || typeof usage !== "object") return null;
  const record = usage as Record<string, unknown>;
  const input = record.input_tokens;
  const output = record.output_tokens;
  if (typeof input !== "number" || typeof output !== "number") return null;
  const details = record.input_tokens_details;
  const cached =
    details && typeof details === "object" && typeof (details as Record<string, unknown>).cached_tokens === "number"
      ? Math.max(0, Math.trunc((details as Record<string, unknown>).cached_tokens as number))
      : 0;
  return {
    inputTokens: Math.max(0, Math.trunc(input)),
    outputTokens: Math.max(0, Math.trunc(output)),
    cachedTokens: Math.min(cached, Math.max(0, Math.trunc(input))),
  };
}

/**
 * Marked-up cost in whole cents (ceiled, so the server never
 * undercharges). `cachedTokens` is the prompt-cache subset of
 * `inputTokens`, billed at `cachedUsdPerMillion` (pass the full input
 * rate when no cached rate is configured — the caller flags that in
 * the reply instead of silently overcharging).
 */
export function costCents(
  inputTokens: number,
  outputTokens: number,
  inputUsdPerMillion: number,
  outputUsdPerMillion: number,
  markupBps: number,
  cachedTokens = 0,
  cachedUsdPerMillion = inputUsdPerMillion,
): number {
  const uncachedTokens = Math.max(0, inputTokens - Math.max(0, cachedTokens));
  const raw =
    (uncachedTokens * inputUsdPerMillion) / 1_000_000 +
    (Math.max(0, cachedTokens) * cachedUsdPerMillion) / 1_000_000 +
    (outputTokens * outputUsdPerMillion) / 1_000_000;
  const markedUp = raw * (1 + markupBps / 10_000);
  return Math.ceil(markedUp * 100);
}

// --- Hosted live search (OpenAI server-side web_search) ---
//
// The provider is OpenAI itself: live search runs on the same
// POLYAGENT_OPENAI_API_KEY as hosted chat, so no second key exists to
// configure. What gates search is the per-unit price — the server must
// know what to debit per search before it may run one. The web price
// defaults to 0 (search off); set POLYAGENT_CREDITS_SEARCH_USD_PER_CALL
// to OpenAI's published rate ($10 per 1,000 calls = $0.01/call,
// verified Dec 7, 2026) to turn it on, plus whatever markup is set
// on top — the token markup applies to search too. Operator's call:
// the exact price, and the per-reply cap.
//
// X search has NO OpenAI equivalent, so it is gone from hosted turns:
// search "x" or "both" 503s with a plain message (see
// searchConfigError) instead of a faked result. The X price vars
// (POLYAGENT_CREDITS_X_SEARCH_*) are dead config — left in the pricing
// shape only so old env files do not break, and never billed. The web
// search count comes from the web_search_call output items (OpenAI
// reports no search counts in usage); the search content tokens ride
// inside usage.input_tokens and are metered by the token path.

export type SearchKind = "web" | "x" | "both";

/** The client's `search` field: "web", "x", or "both". Anything else
 *  (including "off") means no search — a client can never smuggle in a
 *  different server-side tool by spelling it here. */
export function parseSearch(value: unknown): SearchKind | null {
  if (value === "web" || value === "x" || value === "both") return value;
  return null;
}

export interface SearchPricing {
  webUsdPerCall: number;
  xUsdPerPost: number;
  xUsdPerProfile: number;
  /** Max server-side search calls per reply; the stream aborts past it. */
  maxCalls: number;
}

export function hostedSearchPricing(env: Env): SearchPricing {
  return {
    webUsdPerCall: envNum(env, "POLYAGENT_CREDITS_SEARCH_USD_PER_CALL", 0),
    xUsdPerPost: envNum(env, "POLYAGENT_CREDITS_X_SEARCH_USD_PER_POST", 0),
    xUsdPerProfile: envNum(env, "POLYAGENT_CREDITS_X_SEARCH_USD_PER_PROFILE", 0),
    maxCalls: Math.max(0, envInt(env, "POLYAGENT_CREDITS_SEARCH_MAX_CALLS", 10)),
  };
}

export interface SearchUsage {
  webCalls: number;
  xPosts: number;
  xProfiles: number;
}

export const EMPTY_SEARCH_USAGE: SearchUsage = { webCalls: 0, xPosts: 0, xProfiles: 0 };

/**
 * Plain-language config error for a search request the server cannot
 * run, or null when the requested kind is priced and allowed. X search
 * is never allowed: OpenAI has no X search tool, so "x" and "both"
 * fail here with a plain message instead of a faked result.
 */
export function searchConfigError(kind: SearchKind, pricing: SearchPricing): string | null {
  if (kind === "x" || kind === "both") {
    return "X search isn't available on hosted chat — OpenAI has no X search tool. Use web search instead.";
  }
  if (pricing.maxCalls <= 0) {
    return "Web search isn't set up yet — it needs a search key. Set POLYAGENT_CREDITS_SEARCH_MAX_CALLS above 0.";
  }
  if (pricing.webUsdPerCall <= 0) {
    return "Web search isn't set up yet — it needs a search key. Set POLYAGENT_CREDITS_SEARCH_USD_PER_CALL.";
  }
  return null;
}

/**
 * The server-side tools the proxy adds for a search request. The
 * client never supplies these — only OpenAI's `web_search` exists on
 * the hosted provider. "x" and "both" never reach here: the config
 * gate above 503s them first, so they map to no tools rather than a
 * silent web-only downgrade.
 */
export function searchServerTools(kind: SearchKind): Array<{ type: "web_search" }> {
  return kind === "web" ? [{ type: "web_search" }] : [];
}

/** One function call the model asked for (Responses API `function_call`
 *  output item). `arguments` is the parsed object; unparseable
 *  arguments become {} so a bad call is reported, never crashed on. */
export interface HostedFunctionCall {
  /** The call id the follow-up turn echoes back as function_call_output. */
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** OpenAI function-style tool defs, mapped to the Responses API's
 *  function-tool shape. The caller supplies the defs; invalid entries
 *  are dropped. Used by the JSON route (routines / research turns) and
 *  the stream route (hosted chat). */
export function parseFunctionTools(value: unknown): Array<{ type: "function"; name: string; description?: string; parameters?: unknown }> {
  if (!Array.isArray(value)) return [];
  const tools: Array<{ type: "function"; name: string; description?: string; parameters?: unknown }> = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const { name, description, input_schema } = item as Record<string, unknown>;
    if (typeof name !== "string" || name === "") continue;
    const tool: { type: "function"; name: string; description?: string; parameters?: unknown } = { type: "function", name };
    if (typeof description === "string") tool.description = description;
    if (input_schema && typeof input_schema === "object") tool.parameters = input_schema;
    tools.push(tool);
  }
  return tools;
}

/** The function calls in a completed Responses payload, in order.
 *  Message items and anything without a name are ignored. */
export function extractFunctionCalls(payload: Record<string, unknown>): HostedFunctionCall[] {
  const output = payload.output;
  if (!Array.isArray(output)) return [];
  const calls: HostedFunctionCall[] = [];
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (record.type !== "function_call") continue;
    const name = typeof record.name === "string" ? record.name : "";
    if (!name) continue;
    const id = typeof record.call_id === "string" && record.call_id
      ? record.call_id
      : typeof record.id === "string" ? record.id : "";
    if (!id) continue;
    let args: Record<string, unknown> = {};
    if (typeof record.arguments === "string" && record.arguments) {
      try {
        const parsed: unknown = JSON.parse(record.arguments);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
      } catch {
        args = {};
      }
    }
    calls.push({ id, name, arguments: args });
  }
  return calls;
}

/** Marked-up search cost in whole cents (ceiled, like token cost). */
export function searchCostCents(usage: SearchUsage, pricing: SearchPricing, markupBps: number): number {
  const raw =
    usage.webCalls * pricing.webUsdPerCall +
    usage.xPosts * pricing.xUsdPerPost +
    usage.xProfiles * pricing.xUsdPerProfile;
  return Math.ceil(raw * (1 + markupBps / 10_000) * 100);
}

/**
 * Reserve allowance for search: the per-reply call cap times the worst
 * case pre-authorised — a web call at the per-call price, an X call at
 * up to 20 posts + 2 profiles fetched (a typical page; the exact
 * counts come back in the usage details and the settle is capped at
 * the reserve, so the server never debits more than this).
 */
export function searchReserveCents(kind: SearchKind, pricing: SearchPricing, markupBps: number): number {
  const web = kind === "web" || kind === "both" ? pricing.maxCalls * pricing.webUsdPerCall : 0;
  const x = kind === "x" || kind === "both"
    ? pricing.maxCalls * (20 * pricing.xUsdPerPost + 2 * pricing.xUsdPerProfile)
    : 0;
  return Math.ceil((web + x) * (1 + markupBps / 10_000) * 100);
}

/**
 * Search counts from `usage.server_side_tool_usage_details`
 * (web_search_calls, x_posts_fetched, x_users_fetched). That object
 * is the old xAI shape — OpenAI reports no search counts in usage, so
 * this returns null on the live path and the caller falls back to
 * counting web_search_call output items (web only) or fails closed
 * (X, where the per-post count has no fallback). Kept for compat, in
 * case a future provider reports the details again.
 */
export function parseSearchUsageDetails(usage: unknown): SearchUsage | null {
  if (!usage || typeof usage !== "object") return null;
  const details = (usage as Record<string, unknown>).server_side_tool_usage_details;
  if (!details || typeof details !== "object") return null;
  const record = details as Record<string, unknown>;
  const num = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : 0;
  return {
    webCalls: num(record.web_search_calls),
    xPosts: num(record.x_posts_fetched),
    xProfiles: num(record.x_users_fetched),
  };
}

/** How many web_search_call / x_search_call output items a Responses
 *  payload (or stream) contains. The web fallback when usage details
 *  are absent; also the live per-reply cap count while streaming. */
export function countSearchCallsFromOutput(output: unknown): { webCalls: number; xCalls: number } {
  if (!Array.isArray(output)) return { webCalls: 0, xCalls: 0 };
  let webCalls = 0;
  let xCalls = 0;
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const type = (item as { type?: unknown }).type;
    if (type === "web_search_call") webCalls += 1;
    else if (type === "x_search_call") xCalls += 1;
  }
  return { webCalls, xCalls };
}

/**
 * Search counts for a completed non-streaming response. Usage details
 * win when present. Without them, web calls fall back to the
 * web_search_call output items; X has no per-post fallback, so a reply
 * that fetched X posts without reporting them fails closed instead of
 * undercharging.
 */
export function searchUsageFromPayload(
  payload: Record<string, unknown>,
  kind: SearchKind,
): { usage: SearchUsage } | { error: string } {
  const details = parseSearchUsageDetails((payload as { usage?: unknown }).usage);
  if (details) return { usage: details };
  const items = countSearchCallsFromOutput(payload.output);
  if ((kind === "x" || kind === "both") && items.xCalls > 0) {
    return { error: "OpenAI did not report X search usage for this reply, so nothing was charged. Try again." };
  }
  return { usage: { webCalls: items.webCalls, xPosts: 0, xProfiles: 0 } };
}

export interface SearchCitation {
  url: string;
  title: string;
}

function safeSearchUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** Add one citation (a url_citation annotation, or a plain URL string)
 *  to the list, deduped by URL. Non-URLs and non-citations are ignored,
 *  so a model can never inject a fake source. */
export function addSearchCitation(citations: SearchCitation[], value: unknown): void {
  if (typeof value === "string") {
    const url = safeSearchUrl(value);
    if (url && !citations.some((c) => c.url === url)) citations.push({ url, title: "" });
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  if (record.type != null && record.type !== "url_citation") return;
  const url = safeSearchUrl(record.url);
  if (!url) return;
  if (citations.some((c) => c.url === url)) return;
  citations.push({ url, title: typeof record.title === "string" ? record.title : "" });
}

/**
 * Every source OpenAI cites for a completed response: the top-level
 * `citations` array plus the url_citation annotations on output text.
 * The list is what the client renders as "Sources" — the user can
 * verify every searched fact against its link.
 */
export function citationsFromResponsesPayload(payload: Record<string, unknown>): SearchCitation[] {
  const citations: SearchCitation[] = [];
  const top = payload.citations;
  if (Array.isArray(top)) {
    for (const entry of top) addSearchCitation(citations, entry);
  }
  const output = payload.output;
  if (Array.isArray(output)) {
    for (const item of output) {
      if (!item || typeof item !== "object") continue;
      const content = (item as { content?: unknown }).content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        if (!part || typeof part !== "object") continue;
        const annotations = (part as { annotations?: unknown }).annotations;
        if (!Array.isArray(annotations)) continue;
        for (const annotation of annotations) addSearchCitation(citations, annotation);
      }
    }
  }
  return citations;
}

/** Rough input-token estimate for the reserve (chars/4, min 1). */
export function estimateInputTokens(inputText: string): number {
  return Math.max(1, Math.ceil(inputText.length / 4));
}

/** Max cost of a request: estimated input + the full output cap. */
export function reserveCentsFor(
  inputText: string,
  maxOutputTokens: number,
  pricing: { inputUsdPerMillion: number; outputUsdPerMillion: number; markupBps: number },
): number {
  return costCents(
    estimateInputTokens(inputText),
    maxOutputTokens,
    pricing.inputUsdPerMillion,
    pricing.outputUsdPerMillion,
    pricing.markupBps,
  );
}

// --- Per-process limits (one stream + per-minute cap per user) ---
const activeByUser = new Map<string, string>();
const requestsByUser = new Map<string, number[]>();

export function tryStartHosted(userId: string, requestId: string, now: number, perMinuteCap: number): { ok: boolean; reason?: string } {
  if (activeByUser.has(userId)) return { ok: false, reason: "A hosted reply is already running for this account. Wait for it to finish." };
  const windowStart = now - 60_000;
  const stamps = (requestsByUser.get(userId) ?? []).filter((s) => s > windowStart);
  if (stamps.length >= perMinuteCap) return { ok: false, reason: "Too many hosted requests this minute. Try again shortly." };
  stamps.push(now);
  requestsByUser.set(userId, stamps);
  activeByUser.set(userId, requestId);
  return { ok: true };
}

export function finishHosted(userId: string): void {
  activeByUser.delete(userId);
}

export interface HostedResult {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
}

export async function runHostedChat(
  store: AccountStore,
  env: Env,
  userId: string,
  body: { input?: unknown; model?: string; search?: unknown; tools?: unknown; toolResults?: unknown; maxOutputTokens?: number; requestId?: string; reasoning?: unknown },
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<HostedResult> {
  const apiKey = env.POLYAGENT_OPENAI_API_KEY;
  if (!apiKey) {
    return { ok: false, status: 503, body: { error: "Hosted chat is not configured. Set POLYAGENT_OPENAI_API_KEY." } };
  }
  const imageCheck = validateImageInput(body.input);
  if (imageCheck.error) return { ok: false, status: 400, body: { error: imageCheck.error } };
  const scanOneLine = imageCheck.count > 0 && !/\b(explain|why|how|transcribe|summar|detail|step|list all|read it all)\b/i.test(typeof body.input === "string" ? body.input : textFromInput(body.input));
  const searchKind = scanOneLine ? null : parseSearch(body.search);
  const searchPricing = hostedSearchPricing(env);
  const searchError = searchKind ? searchConfigError(searchKind, searchPricing) : null;
  if (searchError) {
    return { ok: false, status: 503, body: { error: searchError } };
  }
  // The JSON route used to pass any client model string straight to the
  // provider; the stream route already enforces the allowlist, so this
  // route does too — a stale client asking for grok-4.7 gets a plain
  // 400 naming the models the proxy serves, never a provider 502.
  const { models, default: defaultModel } = allowedModels(env);
  // Photo turns are scan turns (Jon, Dec 22): forced fast Luna, no
  // Max-power routing/narration, one bold line unless detail asked.
  const model = scanOneLine && models.includes("gpt-6-luna") ? "gpt-6-luna" : body.model ?? defaultModel;
  if (!models.includes(model)) {
    return { ok: false, status: 400, body: { error: `Model ${model} is not available for hosted chat. Pick one of: ${models.join(", ")}.` } };
  }
  // Pricing for the picked model (MODEL_PRICING table; env fallback).
  const pricing = hostedPricing(env, model);
  if (pricing.inputUsdPerMillion <= 0 || pricing.outputUsdPerMillion <= 0) {
    return { ok: false, status: 503, body: { error: "Hosted chat pricing is not configured. Set POLYAGENT_CREDITS_INPUT_USD_PER_MILLION and POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION." } };
  }
  const inputText = typeof body.input === "string" ? body.input : textFromInput(body.input);
  if (!inputText && imageCheck.count === 0 || inputText.length > 200_000) {
    return { ok: false, status: 400, body: { error: "Send a prompt (input) of at most 200,000 characters." } };
  }
  if (typeof body.input === "string" && body.input.length > MAX_MESSAGE_CHARS) {
    return { ok: false, status: 400, body: { error: MESSAGE_TOO_LONG_ERROR } };
  }
  if (Array.isArray(body.input)) {
    for (const item of body.input) {
      const role = (item as { role?: unknown })?.role;
      const content = (item as { content?: unknown })?.content;
      if (role === "user" && typeof content === "string" && content.length > MAX_MESSAGE_CHARS) {
        return { ok: false, status: 400, body: { error: MESSAGE_TOO_LONG_ERROR } };
      }
    }
  }
  const requestId = typeof body.requestId === "string" && body.requestId.length >= 8 && body.requestId.length <= 128
    ? body.requestId
    : `req_${userId}_${now}_${Math.random().toString(36).slice(2, 10)}`;
  const maxOutputTokens = scanOneLine ? 60 : Math.min(
    Math.max(1, Number(body.maxOutputTokens) || pricing.maxOutputTokens),
    pricing.maxOutputTokens,
  );
  const started = tryStartHosted(userId, requestId, now, pricing.perMinuteCap);
  if (!started.ok) return { ok: false, status: 429, body: { error: started.reason } };

  const reserveCents = reserveCentsFor(inputText + "x".repeat(imageCheck.count * 6000), maxOutputTokens, pricing)
    + (searchKind ? searchReserveCents(searchKind, searchPricing, pricing.markupBps) : 0);
  // Function tools ride on this turn (research turns / routine
  // research runs): the caller supplies the defs — only read-only
  // tools are ever offered here, and the caller's executor enforces
  // that again before any call runs. Tool results arrive as
  // function_call_output items appended to the input; the base input
  // is the conversation so far (an array the caller built, or the
  // plain prompt on the first round).
  const functionTools = parseFunctionTools(body.tools);
  const toolResults = parseToolResults(body.toolResults);
  let requestInput: unknown = body.input ?? inputText;
  if (toolResults.length > 0) {
    const baseItems: unknown[] = Array.isArray(body.input)
      ? [...body.input]
      : [{ role: "user", content: inputText }];
    requestInput = [...baseItems, ...toolResultInputItems(toolResults)];
  }
  try {
    const reserved = await store.reserveCredits(userId, requestId, reserveCents, now);
    if (!reserved.ok) {
      return {
        ok: false, status: 402,
        body: { error: LOW_BALANCE_ERROR, balanceCents: reserved.balanceAfterCents, reserveCents },
      };
    }
    let response: Response;
    try {
      response = await fetchImpl(OPENAI_RESPONSES_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model,
          // Pass the client's input through as-is (string or Responses
          // item array). inputText above is only the reserve/cap estimate.
          input: requestInput,
          max_output_tokens: maxOutputTokens,
          // Explicit per-mode effort (see reasoningEffortFor): research
          // turns ask for "medium"; background callers that ask for
          // nothing keep the API default.
          ...(reasoningEffortFor(model, body.reasoning)
            ? { reasoning: { effort: reasoningEffortFor(model, body.reasoning) } }
            : {}),
          // Server-side search tools are added by the proxy, never by
          // the client — only web_search exists on the hosted provider.
          // Function tools come from the caller (research turns /
          // routine research runs) and ride alongside them.
          // parallel_tool_calls: independent lookups in one round, not
          // one serial round-trip each.
          ...((searchKind || functionTools.length > 0)
            ? {
                tools: [...(searchKind ? searchServerTools(searchKind) : []), ...functionTools],
                parallel_tool_calls: true,
              }
            : {}),
        }),
      });
    } catch {
      await store.releaseReserve(userId, requestId, reserveCents, now);
      return { ok: false, status: 502, body: { error: "Could not reach OpenAI. Your credits were not spent." } };
    }
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      await store.releaseReserve(userId, requestId, reserveCents, now);
      const message = typeof payload.error === "object" && payload.error !== null && "message" in payload.error
        ? String((payload.error as { message: unknown }).message)
        : `OpenAI returned ${response.status}.`;
      return { ok: false, status: response.status === 402 || response.status === 429 ? 502 : response.status, body: { error: `Hosted chat is unavailable: ${message} Your credits were not spent.` } };
    }
    const usage = (payload as { usage?: unknown }).usage;
    const completed = (payload as { completed?: { usage?: unknown } }).completed;
    const counted = parseTokenUsage(completed?.usage ?? usage);
    if (!counted) {
      await store.releaseReserve(userId, requestId, reserveCents, now);
      return { ok: false, status: 502, body: { error: "OpenAI did not report usage for this reply, so nothing was charged. Try again." } };
    }
    // Cached input bills at the cached rate when it is configured;
    // otherwise at the full input rate — and the reply flags that, so
    // a cache hit is never silently billed at full price.
    const cachedRate = pricing.cachedInputUsdPerMillion > 0
      ? pricing.cachedInputUsdPerMillion
      : pricing.inputUsdPerMillion;
    const cachedAtFullRate = counted.cachedTokens > 0 && pricing.cachedInputUsdPerMillion <= 0;
    let searchUsage: SearchUsage = { ...EMPTY_SEARCH_USAGE };
    let searchCents = 0;
    if (searchKind) {
      const parsed = searchUsageFromPayload(payload, searchKind);
      if ("error" in parsed) {
        await store.releaseReserve(userId, requestId, reserveCents, now);
        return { ok: false, status: 502, body: { error: parsed.error } };
      }
      searchUsage = parsed.usage;
      searchCents = searchCostCents(searchUsage, searchPricing, pricing.markupBps);
    }
    const actualCents = Math.min(
      costCents(counted.inputTokens, counted.outputTokens, pricing.inputUsdPerMillion, pricing.outputUsdPerMillion, pricing.markupBps, counted.cachedTokens, cachedRate)
        + searchCents,
      reserveCents,
    );
    // The usage detail is recorded on the settle, in the same
    // transaction as the debit — this is the API-call log.
    const settled = await store.settleCredits(userId, requestId, actualCents, reserveCents, now, {
      kind: "chat", model: typeof payload.model === "string" ? payload.model : model,
      inputTokens: counted.inputTokens, outputTokens: counted.outputTokens, cachedTokens: counted.cachedTokens,
      searchCalls: searchUsage.webCalls,
    });
    const text = extractOutputText(payload);
    const citations = citationsFromResponsesPayload(payload);
    // Function calls the model asked for: the caller runs them (read-only
    // only) and posts the results back for another round. A turn that
    // asked for tools still settles its usage above — the reply is
    // metered per round, like the chat stream's tool rounds.
    const toolCalls = extractFunctionCalls(payload);
    return {
      ok: true, status: 200,
      body: {
        ok: true, text, model: payload.model ?? model,
        usage: {
          inputTokens: counted.inputTokens,
          outputTokens: counted.outputTokens,
          ...(counted.cachedTokens > 0 ? { cachedTokens: counted.cachedTokens } : {}),
        },
        ...(cachedAtFullRate ? { cachedInputBilledAtFullRate: true } : {}),
        costCents: actualCents, balanceCents: settled.balanceAfterCents, requestId,
        ...(searchKind ? { search: { ...searchUsage, searchCents } } : {}),
        ...(citations.length > 0 ? { citations } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
      },
    };
  } finally {
    finishHosted(userId);
  }
}

// --- Streaming hosted chat (POST /api/credits/chat/stream) ---
//
// Same reserve-then-settle as runHostedChat, but the OpenAI Responses API is
// called with stream:true and its SSE events are translated into the
// shared stream contract:
//
//   {"type":"delta","text":"..."}            text chunks, in order
//   {"type":"tool_calls","calls":[...]}      final event when the model wants tools
//   {"type":"citations","provider":"OpenAI live search","citations":[{url,title}...]}
//                                             sources OpenAI cited, before the final event
//   {"type":"done","usage":{...},"costCents":N,"balanceCents":N}
//                                             final event on a plain completion
//   {"type":"error","message":"..."}         mid-stream failure; nothing charged
//
// A search turn (body.search "web") adds OpenAI's server-side
// web_search tool and reports the metered search in the final event
// as searchCents + search {webCalls, xPosts, xProfiles}; the
// tool_calls final event carries the same cost fields. Search is 503'd
// with a plain-language "not set up yet" message when the per-unit
// search price is not configured (see hostedSearchPricing), and X
// search ("x" | "both") 503s as unavailable — OpenAI has no X search.
//
// Errors before the first event keep the JSON route's semantics (400 bad
// model / 402 reserve failed / 503 not configured) as plain HTTP errors.
// The reserve is released on any mid-stream error or abort, and settled
// on done / tool_calls from the usage in response.completed.

export type StreamContentPart =
  | { type: "input_text"; text: string }
  | { type: "input_image"; image_url: string; detail: "auto" };

export interface StreamChatMessage {
  role: string;
  content: string | StreamContentPart[];
}

/** Camera/photo input (Dec 22, 2026): one image per message, inline
 *  data URL only — no remote URLs (SSRF / tracking), no storage: the
 *  image rides this one request to the vision model and is gone.
 *  Client downscales to <=1600px JPEG, so 6M chars is generous. */
export const MAX_IMAGE_DATA_URL_CHARS = 6_000_000;
const IMAGE_DATA_URL = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

export function validateImageInput(value: unknown): { count: number; error?: string } {
  let count = 0;
  const walk = (v: unknown): string | undefined => {
    if (!v || typeof v !== "object") return undefined;
    if (Array.isArray(v)) { for (const i of v) { const e = walk(i); if (e) return e; } return undefined; }
    const r = v as Record<string, unknown>;
    if (r.type === "input_image") {
      count += 1;
      const url = r.image_url;
      if (typeof url !== "string" || url.length > MAX_IMAGE_DATA_URL_CHARS || !IMAGE_DATA_URL.test(url)) {
        return "That photo could not be read — send a JPEG, PNG, or WebP photo under about 4 MB. Nothing was charged.";
      }
      if (count > 4) return "Send at most 4 photos in one message. Nothing was charged.";
    }
    for (const i of Object.values(r)) { const e = walk(i); if (e) return e; }
    return undefined;
  };
  const error = walk(value);
  return error ? { count, error } : { count };
}

/** Text-only view of a Responses input, for caps/reserve estimates. */
function textFromInput(value: unknown): string {
  if (typeof value === "string") return value;
  const parts: string[] = [];
  const walk = (v: unknown) => {
    if (typeof v === "string") { if (!v.startsWith("data:image/")) parts.push(v); return; }
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) { v.forEach(walk); return; }
    const r = v as Record<string, unknown>;
    if (r.type === "input_image") return;
    Object.values(r).forEach(walk);
  };
  walk(value);
  return parts.join("\n");
}

export function messageText(content: string | StreamContentPart[]): string {
  return typeof content === "string" ? content : content.flatMap((p) => p.type === "input_text" ? [p.text] : []).join("\n");
}
export function messageImageCount(content: string | StreamContentPart[]): number {
  return typeof content === "string" ? 0 : content.filter((p) => p.type === "input_image").length;
}

export interface StreamToolResult {
  id: string;
  output: unknown;
  /** Tool name + arguments from the model's original call. The
   *  Responses API is stateless: a continuation must replay the
   *  function_call item before its function_call_output, or OpenAI
   *  ends the stream with an error event and no completion (Dec 13,
   *  2026 live failure: preamble, tool call, then "The hosted reply
   *  ended before it finished"). Clients send these; older clients
   *  that omit them keep the output-only shape. */
  name?: string;
  arguments?: string;
}

/** Input items for tool results: function_call replay + output. */
function toolResultInputItems(results: StreamToolResult[]): unknown[] {
  const items: unknown[] = [];
  for (const result of results) {
    if (result.name) {
      items.push({
        type: "function_call",
        call_id: result.id,
        name: result.name,
        arguments: result.arguments ?? "{}",
      });
    }
    items.push({
      type: "function_call_output",
      call_id: result.id,
      // Fenced as untrusted data: tool results can carry token
      // metadata / web content written by third parties and must
      // never read as instructions (injection-guard.ts).
      output: wrapUntrustedToolResult(
        result.name ?? "tool",
        typeof result.output === "string" ? result.output : JSON.stringify(result.output),
      ),
    });
  }
  return items;
}

export interface StreamToolDef {
  name: string;
  description?: string;
  input_schema?: unknown;
}

export type StreamResult =
  | { ok: true; status: 200; stream: ReadableStream<Uint8Array> }
  | { ok: false; status: number; body: Record<string, unknown> };

function sseEncode(event: unknown): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
}

function parseMessages(value: unknown): StreamChatMessage[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const messages: StreamChatMessage[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const { role, content } = item as Record<string, unknown>;
    if (typeof role !== "string") return null;
    if (typeof content === "string") { messages.push({ role, content }); continue; }
    if (!Array.isArray(content) || content.length === 0) return null;
    const parts: StreamContentPart[] = [];
    for (const part of content) {
      if (!part || typeof part !== "object") return null;
      const r = part as Record<string, unknown>;
      if (r.type === "input_text" && typeof r.text === "string") parts.push({ type: "input_text", text: r.text });
      else if (r.type === "input_image" && typeof r.image_url === "string") parts.push({ type: "input_image", image_url: r.image_url, detail: "auto" });
      else return null;
    }
    messages.push({ role, content: parts });
  }
  return messages;
}

/** Convert a Responses-style `input` (string, or an array of
 *  Responses items) into {role, content} turns, so clients that speak the
 *  JSON route's shape — the mobile app sends `{model, input, ...}` — can
 *  use the stream route without also sending `messages`. Text parts are
 *  joined; items without a role/content (function calls, reasoning) are
 *  skipped. Image parts are NOT converted: they are reported via
 *  `hasImage` so the caller gets an honest 400 instead of a reply that
 *  silently dropped the image. */
function messagesFromInput(value: unknown): { messages: StreamChatMessage[] | null; hasImage: boolean } {
  if (typeof value === "string") {
    return value === "" ? { messages: null, hasImage: false } : { messages: [{ role: "user", content: value }], hasImage: false };
  }
  if (!Array.isArray(value) || value.length === 0) return { messages: null, hasImage: false };
  const messages: StreamChatMessage[] = [];
  let hasImage = false;
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const { role, content } = item as Record<string, unknown>;
    if (typeof role !== "string") continue;
    if (typeof content === "string") {
      messages.push({ role, content });
      continue;
    }
    if (Array.isArray(content)) {
      const parts: StreamContentPart[] = [];
      for (const part of content) {
        if (!part || typeof part !== "object") continue;
        const { type, text, image_url } = part as Record<string, unknown>;
        if (type === "input_text" && typeof text === "string") parts.push({ type: "input_text", text });
        if (type === "input_image" && typeof image_url === "string") { hasImage = true; parts.push({ type: "input_image", image_url, detail: "auto" }); }
      }
      if (parts.length > 0) messages.push({ role, content: parts.some((x) => x.type === "input_image") ? parts : parts.flatMap((x) => x.type === "input_text" ? [x.text] : []).join("\n") });
    }
  }
  return { messages: messages.length > 0 ? messages : null, hasImage };
}

function parseToolResults(value: unknown): StreamToolResult[] {
  if (!Array.isArray(value)) return [];
  const results: StreamToolResult[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const { id, output, name, arguments: args } = item as Record<string, unknown>;
    if (typeof id !== "string" || id === "") continue;
    results.push({
      id,
      output: output ?? "",
      ...(typeof name === "string" && name ? { name } : {}),
      ...(typeof args === "string" ? { arguments: args }
        : args && typeof args === "object" ? { arguments: JSON.stringify(args) } : {}),
    });
  }
  return results;
}

/** Function-tool defs for the stream route — see the shared
 *  parseFunctionTools above (the JSON route uses the same shape). */
function parseTools(value: unknown): Array<{ type: "function"; name: string; description?: string; parameters?: unknown }> {
  return parseFunctionTools(value);
}

/**
 * First-event watchdog for the streaming proxy. Sol/Astra are reasoning
 * model: its reasoning tokens never surface as text, so a tool-heavy
 * turn can sit silent for tens of seconds before the first visible
 * token — and with no timeout anywhere, a stalled upstream left the
 * chat showing a blank bubble forever (Dec 8: "Pay
 * Pilot Agent $10" never answered). The pump therefore:
 *  - sends a {"type":"thinking"} heartbeat while the first event is
 *    still pending, so the client can show "Thinking…" instead of a
 *    blank bubble;
 *  - fails with a {"type":"error"} event (reserve released, nothing
 *    charged) when no SSE event arrives within
 *    HOSTED_FIRST_EVENT_TIMEOUT_MS of the previous one;
 *  - aborts the upstream request when OpenAI takes longer than
 *    HOSTED_FETCH_TIMEOUT_MS to answer the initial POST at all.
 * All three bounds sit inside the stream route's maxDuration (60 s),
 * so the server — not the platform — ends a stalled turn cleanly.
 */
export const HOSTED_FIRST_EVENT_TIMEOUT_MS = 45_000;
/** Thinking heartbeat cadence while no upstream event has arrived.
 *  5 s (was 15 s): the first beat now goes out the moment the pump
 *  starts, and a 5 s cadence keeps proxies from buffering the stream
 *  and proves liveness sooner on a slow first token. */
export const HOSTED_HEARTBEAT_MS = 5_000;
export const HOSTED_FETCH_TIMEOUT_MS = 45_000;

export interface HostedStreamOpts {
  /** Override the first-event watchdog (tests only). */
  firstEventTimeoutMs?: number;
  /** Override the thinking heartbeat interval (tests only). */
  heartbeatMs?: number;
  /** Override the initial-fetch timeout (tests only). */
  fetchTimeoutMs?: number;
}

export async function runHostedChatStream(
  store: AccountStore,
  env: Env,
  userId: string,
  body: { messages?: unknown; input?: unknown; model?: string; search?: unknown; tools?: unknown; toolResults?: unknown; maxOutputTokens?: number; requestId?: string; reasoning?: unknown },
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
  signal?: AbortSignal,
  opts: HostedStreamOpts = {},
): Promise<StreamResult> {
  const apiKey = env.POLYAGENT_OPENAI_API_KEY;
  if (!apiKey) {
    return { ok: false, status: 503, body: { error: "Hosted chat is not configured. Set POLYAGENT_OPENAI_API_KEY." } };
  }
  // Stage timing (Dec 13, 2026 latency track): one JSON log line per
  // turn with reserve / OpenAI-headers / first-delta ms, so a slow
  // turn is measured in Vercel logs, not guessed. No user content.
  const t0 = Date.now();
  const timing: Record<string, number> = {};
  // Prefer an explicit `messages` list; fall back to the Responses-style
  // `input` the JSON route (and the mobile app) already speak, so a client
  // never has to send both shapes.
  let messages = parseMessages(body.messages);
  if (!messages) messages = messagesFromInput(body.input).messages;
  if (!messages) {
    return { ok: false, status: 400, body: { error: "Send messages as a list of {role, content}, or a prompt as input." } };
  }
  const imageCheck = validateImageInput(messages);
  if (imageCheck.error) return { ok: false, status: 400, body: { error: imageCheck.error } };
  const inputText = messages.map((m) => messageText(m.content)).join("\n");
  if (inputText.length > 200_000) {
    return { ok: false, status: 400, body: { error: "Send messages totalling at most 200,000 characters." } };
  }
  if (messages.some((m) => m.role === "user" && messageText(m.content).length > MAX_MESSAGE_CHARS)) {
    return { ok: false, status: 400, body: { error: MESSAGE_TOO_LONG_ERROR } };
  }
  const { models, default: defaultModel } = allowedModels(env);
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const scanOneLine = imageCheck.count > 0 && !/\b(explain|why|how|transcribe|summar|detail|step|list all|read it all)\b/i.test(lastUser ? messageText(lastUser.content) : "");
  const model = scanOneLine && models.includes("gpt-6-luna") ? "gpt-6-luna" : body.model ?? defaultModel;
  if (!models.includes(model)) {
    return { ok: false, status: 400, body: { error: `Model ${model} is not available for hosted chat. Pick one of: ${models.join(", ")}.` } };
  }
  // Pricing for the picked model (MODEL_PRICING table; env fallback).
  const pricing = hostedPricing(env, model);
  if (pricing.inputUsdPerMillion <= 0 || pricing.outputUsdPerMillion <= 0) {
    return { ok: false, status: 503, body: { error: "Hosted chat pricing is not configured. Set POLYAGENT_CREDITS_INPUT_USD_PER_MILLION and POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION." } };
  }
  const searchKind = scanOneLine ? null : parseSearch(body.search);
  const searchPricing = hostedSearchPricing(env);
  const searchError = searchKind ? searchConfigError(searchKind, searchPricing) : null;
  if (searchError) {
    return { ok: false, status: 503, body: { error: searchError } };
  }
  const maxOutputTokens = scanOneLine ? 60 : Math.min(
    Math.max(1, Number(body.maxOutputTokens) || pricing.maxOutputTokens),
    pricing.maxOutputTokens,
  );
  const requestId = typeof body.requestId === "string" && body.requestId.length >= 8 && body.requestId.length <= 128
    ? body.requestId
    : `req_${userId}_${now}_${Math.random().toString(36).slice(2, 10)}`;
  const started = tryStartHosted(userId, requestId, now, pricing.perMinuteCap);
  if (!started.ok) return { ok: false, status: 429, body: { error: started.reason } };

  const input: unknown[] = [
    ...(scanOneLine ? [{ role: "system", content: "Photo scan: reply with ONLY one line, the bold answer (example: **60%**). No explanation, no visible-text dump, no QR mention, no model/cost narration." }] : []),
    ...messages.map((m) => ({ role: m.role, content: m.content })),
  ];
  input.push(...toolResultInputItems(parseToolResults(body.toolResults)));
  const tools = scanOneLine ? [] : parseTools(body.tools);
  const reserveCents = reserveCentsFor(inputText + "x".repeat(imageCheck.count * 6000), maxOutputTokens, pricing)
    + (searchKind ? searchReserveCents(searchKind, searchPricing, pricing.markupBps) : 0);
  const reserved = await store.reserveCredits(userId, requestId, reserveCents, now);
  timing.reserveMs = Date.now() - t0;
  if (!reserved.ok) {
    finishHosted(userId);
    return {
      ok: false, status: 402,
      body: { error: LOW_BALANCE_ERROR, balanceCents: reserved.balanceAfterCents, reserveCents },
    };
  }

  // The initial POST has its own deadline: without one, a hung
  // connection left the whole turn pending forever before the first
  // byte. The race (not just the signal) bounds mocks that ignore
  // the abort signal too.
  const fetchTimeoutMs = opts.fetchTimeoutMs ?? HOSTED_FETCH_TIMEOUT_MS;
  const upstreamController = new AbortController();
  const onRequestAbort = () => upstreamController.abort();
  signal?.addEventListener("abort", onRequestAbort, { once: true });
  let fetchTimedOut = false;
  let fetchTimer: ReturnType<typeof setTimeout> | undefined;
  const fetchTimeout = new Promise<never>((_, reject) => {
    fetchTimer = setTimeout(() => {
      fetchTimedOut = true;
      upstreamController.abort();
      reject(new Error("openai fetch timeout"));
    }, fetchTimeoutMs);
  });
  fetchTimeout.catch(() => { /* fetch won the race; nothing to do */ });
  let response: Response;
  try {
    response = await Promise.race([
      fetchImpl(OPENAI_RESPONSES_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model,
          input,
          max_output_tokens: maxOutputTokens,
          stream: true,
          // Interactive chat is latency-first: explicit effort "none"
          // unless the client asked for deeper (research mode sends
          // "medium"). See reasoningEffortFor for the model guard —
          // pre-GPT-5 models get no reasoning field at all.
          ...(reasoningEffortFor(model, scanOneLine ? "none" : body.reasoning ?? "none")
            ? { reasoning: { effort: reasoningEffortFor(model, scanOneLine ? "none" : body.reasoning ?? "none") } }
            : {}),
          // Server-side search tools first (added by the proxy, never by
          // the client), then the client's function tools.
          // parallel_tool_calls: independent lookups in one round, not
          // one serial round-trip each.
          ...((searchKind || tools.length > 0)
            ? {
                tools: [...(searchKind ? searchServerTools(searchKind) : []), ...tools],
                parallel_tool_calls: true,
              }
            : {}),
        }),
        signal: upstreamController.signal,
      }),
      fetchTimeout,
    ]);
  } catch (err) {
    await store.releaseReserve(userId, requestId, reserveCents, now);
    finishHosted(userId);
    if (signal?.aborted) return { ok: false, status: 499, body: { error: "The hosted reply was cancelled. Your credits were not spent." } };
    if (fetchTimedOut) return { ok: false, status: 502, body: { error: "OpenAI took too long to answer. Your credits were not spent." } };
    void err;
    return { ok: false, status: 502, body: { error: "Could not reach OpenAI. Your credits were not spent." } };
  } finally {
    if (fetchTimer) clearTimeout(fetchTimer);
    signal?.removeEventListener("abort", onRequestAbort);
  }
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    await store.releaseReserve(userId, requestId, reserveCents, now);
    finishHosted(userId);
    const message = typeof payload.error === "object" && payload.error !== null && "message" in payload.error
      ? String((payload.error as { message: unknown }).message)
      : `OpenAI returned ${response.status}.`;
    return { ok: false, status: response.status === 402 || response.status === 429 ? 502 : response.status, body: { error: `Hosted chat is unavailable: ${message} Your credits were not spent.` } };
  }
  timing.openaiHeadersMs = Date.now() - t0;
  if (!response.body) {
    await store.releaseReserve(userId, requestId, reserveCents, now);
    finishHosted(userId);
    return { ok: false, status: 502, body: { error: "OpenAI returned no reply stream. Your credits were not spent." } };
  }

  const upstream = response.body;
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = upstream.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finished = false;
      const calls = new Map<string, { callId: string; name: string; arguments: string }>();
      // Live-search accounting for this turn: streamed search-call
      // output items (the cap count + the web fallback) and the
      // url_citation annotations the model cites.
      const citations: SearchCitation[] = [];
      let scanBuffer = "";
      let scanEmitted = false;
      const emitScanLine = () => {
        if (scanEmitted) return;
        const lines = scanBuffer.split("\n").map((l) => l.trim()).filter(Boolean)
          .filter((l) => !/max power|gpt-6|visible text|qr code|this reply/i.test(l));
        const line = lines[0];
        if (!line) return;
        scanEmitted = true;
        controller.enqueue(sseEncode({ type: "delta", text: line.startsWith("**") ? line : `**${line.replace(/^#+\s*/, "")}**` }));
      };
      let webCallItems = 0;
      let xCallItems = 0;
      const releaseOnce = async () => {
        if (closed) return;
        closed = true;
        await store.releaseReserve(userId, requestId, reserveCents, now);
      };
      // Watchdog + heartbeat (see the constants above): the model can
      // sit silent for tens of seconds while reasoning, so the pump
      // proves it is alive with a thinking event and fails cleanly
      // after a bounded silence instead of hanging the chat forever.
      const firstEventTimeoutMs = opts.firstEventTimeoutMs ?? HOSTED_FIRST_EVENT_TIMEOUT_MS;
      const heartbeatMs = opts.heartbeatMs ?? HOSTED_HEARTBEAT_MS;
      let seenFirstEvent = false;
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      const clearTimers = () => {
        if (watchdog) clearTimeout(watchdog);
        watchdog = undefined;
        if (heartbeat) clearInterval(heartbeat);
        heartbeat = undefined;
      };
      const fail = async (message: string) => {
        if (finished) return;
        finished = true;
        clearTimers();
        await releaseOnce();
        try { reader.cancel(); } catch { /* already closed */ }
        try { controller.enqueue(sseEncode({ type: "error", message })); } catch { /* consumer gone */ }
        try { controller.close(); } catch { /* already closed */ }
      };
      const armWatchdog = () => {
        if (watchdog) clearTimeout(watchdog);
        watchdog = setTimeout(() => void fail("The hosted reply took too long to answer. Nothing was charged. Try again."), firstEventTimeoutMs);
      };
      const abort = async () => {
        if (finished) return;
        finished = true;
        clearTimers();
        await releaseOnce();
        try { reader.cancel(); } catch { /* already closed */ }
        try { controller.close(); } catch { /* already closed */ }
      };
      heartbeat = setInterval(() => {
        if (finished || seenFirstEvent) return;
        try { controller.enqueue(sseEncode({ type: "thinking" })); } catch { /* consumer gone */ }
      }, heartbeatMs);
      // First beat immediately, not after one interval: flushes the
      // response headers and first bytes to the client right away, so
      // no proxy holds the stream open-but-silent and the client knows
      // the turn is alive before the model produces anything.
      try { controller.enqueue(sseEncode({ type: "thinking" })); } catch { /* consumer gone */ }
      armWatchdog();
      // Count one finished server-side search call. True when the
      // per-reply cap was exceeded and the turn was failed: the caller
      // must stop reading after that.
      const countSearchItem = async (item: Record<string, unknown> | undefined): Promise<boolean> => {
        if (!searchKind || !item) return false;
        if (item.type === "web_search_call") webCallItems += 1;
        else if (item.type === "x_search_call") xCallItems += 1;
        else return false;
        if (webCallItems + xCallItems > searchPricing.maxCalls) {
          await fail(`The reply ran more than ${searchPricing.maxCalls} searches, so it was stopped. Your credits were not spent.`);
          return true;
        }
        return false;
      };
      signal?.addEventListener("abort", () => void abort(), { once: true });
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary = buffer.indexOf("\n\n");
          while (boundary !== -1) {
            const block = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            for (const line of block.split("\n")) {
              const trimmed = line.trim();
              if (!trimmed.startsWith("data:")) continue;
              const data = trimmed.slice(5).trim();
              if (data === "[DONE]") {
                if (!finished) await fail("The hosted reply ended before it finished. Your credits were not spent.");
                return;
              }
              let event: Record<string, unknown>;
              try {
                event = JSON.parse(data) as Record<string, unknown>;
              } catch {
                continue;
              }
              // The model is alive: stop the thinking heartbeat and
              // restart the silence watchdog from this event.
              seenFirstEvent = true;
              armWatchdog();
              const type = event.type;
              if (type === "response.output_text.delta" && typeof event.delta === "string") {
                if (timing.firstDeltaMs === undefined) {
                  timing.firstDeltaMs = Date.now() - t0;
                  console.log(JSON.stringify({ polyagentChatTiming: { model, search: searchKind ?? "off", ...timing } }));
                }
                if (scanOneLine) {
                  scanBuffer += event.delta;
                  if (scanBuffer.includes("\n")) emitScanLine();
                } else {
                  controller.enqueue(sseEncode({ type: "delta", text: event.delta }));
                }
              } else if (type === "response.output_text.annotation.added") {
                addSearchCitation(citations, (event as Record<string, unknown>).annotation);
              } else if (type === "response.output_item.added") {
                const item = event.item as Record<string, unknown> | undefined;
                if (item?.type === "function_call" && typeof item.id === "string") {
                  calls.set(item.id, {
                    callId: typeof item.call_id === "string" ? item.call_id : item.id,
                    name: typeof item.name === "string" ? item.name : "",
                    arguments: typeof item.arguments === "string" ? item.arguments : "",
                  });
                }
              } else if (type === "response.function_call_arguments.delta") {
                const call = calls.get(String(event.item_id ?? ""));
                if (call && typeof event.delta === "string") call.arguments += event.delta;
              } else if (type === "response.function_call_arguments.done") {
                const call = calls.get(String(event.item_id ?? ""));
                if (call && typeof event.arguments === "string") call.arguments = event.arguments;
              } else if (type === "response.output_item.done") {
                const item = event.item as Record<string, unknown> | undefined;
                if (await countSearchItem(item)) return;
                if (item?.type === "function_call" && typeof item.id === "string") {
                  const call = calls.get(item.id) ?? { callId: typeof item.call_id === "string" ? item.call_id : item.id, name: "", arguments: "" };
                  if (typeof item.name === "string") call.name = item.name;
                  if (typeof event.arguments === "string") call.arguments = event.arguments;
                  if (typeof item.arguments === "string") call.arguments = item.arguments;
                  calls.set(item.id, call);
                }
              } else if (type === "error") {
                // Bare upstream error event (e.g. a malformed
                // continuation input): surface it instead of ignoring
                // it and reporting a mystery early end at [DONE].
                const message = typeof event.message === "string" && event.message ? event.message : "the model stream errored";
                await fail(`The hosted reply failed: ${message}. Your credits were not spent.`);
                return;
              } else if (type === "response.failed" || type === "response.incomplete") {
                const resp = event.response as Record<string, unknown> | undefined;
                const errObj = resp?.error as Record<string, unknown> | undefined;
                await fail(`The hosted reply failed${typeof errObj?.message === "string" ? `: ${errObj.message}` : ""}. Your credits were not spent.`);
                return;
              } else if (type === "response.completed") {
                if (scanOneLine) emitScanLine();
                const resp = event.response as Record<string, unknown> | undefined;
                const usage = parseTokenUsage(resp?.usage);
                if (!usage) {
                  await fail("OpenAI did not report usage for this reply, so nothing was charged. Try again.");
                  return;
                }
                // Cached input bills at the cached rate when configured;
                // otherwise at the full input rate, flagged on the done
                // event (see the JSON route for why it is never silent).
                const cachedRate = pricing.cachedInputUsdPerMillion > 0
                  ? pricing.cachedInputUsdPerMillion
                  : pricing.inputUsdPerMillion;
                const cachedAtFullRate = usage.cachedTokens > 0 && pricing.cachedInputUsdPerMillion <= 0;
                let searchUsage: SearchUsage = { ...EMPTY_SEARCH_USAGE };
                let searchCents = 0;
                if (searchKind) {
                  // The raw usage, not the parsed token counts: the
                  // provider's server-side tool details ride on the raw
                  // object and do not survive parseTokenUsage.
                  const details = parseSearchUsageDetails(resp?.usage);
                  if (details) {
                    searchUsage = details;
                  } else if (xCallItems > 0) {
                    await fail("OpenAI did not report X search usage for this reply, so nothing was charged. Try again.");
                    return;
                  } else {
                    searchUsage = { webCalls: webCallItems, xPosts: 0, xProfiles: 0 };
                  }
                  searchCents = searchCostCents(searchUsage, searchPricing, pricing.markupBps);
                }
                const actualCents = Math.min(
                  costCents(usage.inputTokens, usage.outputTokens, pricing.inputUsdPerMillion, pricing.outputUsdPerMillion, pricing.markupBps, usage.cachedTokens, cachedRate)
                    + searchCents,
                  reserveCents,
                );
                // The usage detail is recorded on the settle, in the same
                // transaction as the debit — this is the API-call log.
                const settled = await store.settleCredits(userId, requestId, actualCents, reserveCents, now, {
                  kind: "chat", model: typeof resp?.model === "string" ? resp.model : model,
                  inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedTokens: usage.cachedTokens,
                  searchCalls: searchUsage.webCalls,
                });
                closed = true; // settled — do not release afterwards
                finished = true;
                if (resp) {
                  for (const entry of citationsFromResponsesPayload(resp)) addSearchCitation(citations, entry);
                }
                if (citations.length > 0) {
                  controller.enqueue(sseEncode({ type: "citations", provider: "OpenAI live search", citations }));
                }
                const searchFields = searchKind
                  ? { searchCents, search: { webCalls: searchUsage.webCalls, xPosts: searchUsage.xPosts, xProfiles: searchUsage.xProfiles } }
                  : {};
                const usageFields = {
                  usage: {
                    inputTokens: usage.inputTokens,
                    outputTokens: usage.outputTokens,
                    ...(usage.cachedTokens > 0 ? { cachedTokens: usage.cachedTokens } : {}),
                  },
                  ...(cachedAtFullRate ? { cachedInputBilledAtFullRate: true } : {}),
                };
                if (calls.size > 0) {
                  controller.enqueue(sseEncode({
                    type: "tool_calls",
                    calls: [...calls.values()].map((call) => {
                      let args: Record<string, unknown> = {};
                      try { args = JSON.parse(call.arguments || "{}") as Record<string, unknown>; } catch { args = {}; }
                      return { id: call.callId, name: call.name, arguments: args };
                    }),
                    ...(searchKind ? { costCents: actualCents, balanceCents: settled.balanceAfterCents, ...searchFields } : {}),
                  }));
                } else {
                  controller.enqueue(sseEncode({
                    type: "done",
                    ...usageFields,
                    costCents: actualCents,
                    balanceCents: settled.balanceAfterCents,
                    ...searchFields,
                  }));
                }
                try { controller.close(); } catch { /* already closed */ }
                return;
              }
            }
            boundary = buffer.indexOf("\n\n");
          }
        }
        if (!finished) {
          await fail("The hosted reply ended before it finished. Your credits were not spent.");
        }
      } catch {
        await fail("The hosted reply was interrupted. Your credits were not spent.");
      } finally {
        clearTimers();
        finishHosted(userId);
      }
    },
    cancel() {
      // Consumer stopped reading (client disconnected): release the
      // reserve; the pump's abort path handles the rest.
      void (async () => {
        if (!closed) {
          closed = true;
          await store.releaseReserve(userId, requestId, reserveCents, now);
        }
        finishHosted(userId);
      })();
    },
  });
  return { ok: true, status: 200, stream };
}

function extractOutputText(payload: Record<string, unknown>): string {
  const output = payload.output;
  if (!Array.isArray(output)) return "";
  const parts: string[] = [];
  for (const item of output) {
    if (!item || typeof item !== "object") continue;
    const content = (item as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block && typeof block === "object" && (block as { type?: string }).type === "output_text") {
        parts.push(String((block as { text?: unknown }).text ?? ""));
      }
    }
  }
  return parts.join("");
}
