/**
 * Hosted xAI proxy (docs/polyagent-credits.md, v1).
 *
 * Endpoint: POST /api/credits/chat. The server key POLYAGENT_XAI_API_KEY
 * lives only on the server; clients send the Polyagent session token.
 *
 * Reserve-then-settle: reserve the maximum this request may cost first
 * (conditional decrement — if no row updates, xAI is never called), call
 * https://api.x.ai/v1/responses, meter from response.completed usage
 * (never from a client-sent number), debit the actual marked-up cost and
 * release the rest. Request id unique: a retry does not double-reserve.
 * On failure before usage is known, release the reserve. No X search,
 * image generation, voice, or web search on the hosted path — bills the
 * server cannot meter are bills Jonathan pays without a debit.
 *
 * Limits: one hosted request per user at a time, a max output-token cap,
 * and a per-minute request cap. (The in-process caps below are per
 * serverless instance; the reserve itself is the durable guard.)
 */

import type { AccountStore } from "../account-store.ts";
import { envInt, envNum } from "./constants.ts";

export const XAI_RESPONSES_URL = "https://api.x.ai/v1/responses";
export const DEFAULT_MODEL = "grok-4.7";

type Env = Record<string, string | undefined>;

export function hostedPricing(env: Env): {
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  markupBps: number;
  maxOutputTokens: number;
  perMinuteCap: number;
} {
  return {
    inputUsdPerMillion: envNum(env, "POLYAGENT_CREDITS_INPUT_USD_PER_MILLION", 0),
    outputUsdPerMillion: envNum(env, "POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION", 0),
    markupBps: envInt(env, "POLYAGENT_CREDITS_MARKUP_BPS", 0),
    maxOutputTokens: envInt(env, "POLYAGENT_CREDITS_MAX_OUTPUT_TOKENS", 4096),
    perMinuteCap: envInt(env, "POLYAGENT_CREDITS_HOSTED_RPM", 10),
  };
}

/** Marked-up cost in whole cents (ceiled, so the server never undercharges). */
export function costCents(
  inputTokens: number,
  outputTokens: number,
  inputUsdPerMillion: number,
  outputUsdPerMillion: number,
  markupBps: number,
): number {
  const raw =
    (inputTokens * inputUsdPerMillion) / 1_000_000 +
    (outputTokens * outputUsdPerMillion) / 1_000_000;
  const markedUp = raw * (1 + markupBps / 10_000);
  return Math.ceil(markedUp * 100);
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
  body: { input?: unknown; model?: string; maxOutputTokens?: number; requestId?: string },
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<HostedResult> {
  const apiKey = env.POLYAGENT_XAI_API_KEY;
  if (!apiKey) {
    return { ok: false, status: 503, body: { error: "Hosted chat is not configured. Set POLYAGENT_XAI_API_KEY." } };
  }
  const pricing = hostedPricing(env);
  if (pricing.inputUsdPerMillion <= 0 || pricing.outputUsdPerMillion <= 0) {
    return { ok: false, status: 503, body: { error: "Hosted chat pricing is not configured. Set POLYAGENT_CREDITS_INPUT_USD_PER_MILLION and POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION." } };
  }
  const inputText = typeof body.input === "string" ? body.input : JSON.stringify(body.input ?? "");
  if (!inputText || inputText.length > 200_000) {
    return { ok: false, status: 400, body: { error: "Send a prompt (input) of at most 200,000 characters." } };
  }
  const requestId = typeof body.requestId === "string" && body.requestId.length >= 8 && body.requestId.length <= 128
    ? body.requestId
    : `req_${userId}_${now}_${Math.random().toString(36).slice(2, 10)}`;
  const maxOutputTokens = Math.min(
    Math.max(1, Number(body.maxOutputTokens) || pricing.maxOutputTokens),
    pricing.maxOutputTokens,
  );
  const started = tryStartHosted(userId, requestId, now, pricing.perMinuteCap);
  if (!started.ok) return { ok: false, status: 429, body: { error: started.reason } };

  const reserveCents = reserveCentsFor(inputText, maxOutputTokens, pricing);
  try {
    const reserved = await store.reserveCredits(userId, requestId, reserveCents, now);
    if (!reserved.ok) {
      return {
        ok: false, status: 402,
        body: { error: "Not enough Poly credits to reserve this reply. Top up to continue.", balanceCents: reserved.balanceAfterCents, reserveCents },
      };
    }
    let response: Response;
    try {
      response = await fetchImpl(XAI_RESPONSES_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: body.model ?? DEFAULT_MODEL,
          // Pass the client's input through as-is (string or Responses
          // item array). inputText above is only the reserve/cap estimate.
          input: body.input ?? inputText,
          max_output_tokens: maxOutputTokens,
        }),
      });
    } catch {
      await store.releaseReserve(userId, requestId, reserveCents, now);
      return { ok: false, status: 502, body: { error: "Could not reach xAI. Your credits were not spent." } };
    }
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      await store.releaseReserve(userId, requestId, reserveCents, now);
      const message = typeof payload.error === "object" && payload.error !== null && "message" in payload.error
        ? String((payload.error as { message: unknown }).message)
        : `xAI returned ${response.status}.`;
      return { ok: false, status: response.status === 402 || response.status === 429 ? 502 : response.status, body: { error: `Hosted chat is unavailable: ${message} Your credits were not spent.` } };
    }
    const usage = (payload as { usage?: { input_tokens?: number; output_tokens?: number } }).usage;
    const completed = (payload as { completed?: { usage?: { input_tokens?: number; output_tokens?: number } } }).completed;
    const counted = completed?.usage ?? usage;
    if (!counted || typeof counted.input_tokens !== "number" || typeof counted.output_tokens !== "number") {
      await store.releaseReserve(userId, requestId, reserveCents, now);
      return { ok: false, status: 502, body: { error: "xAI did not report usage for this reply, so nothing was charged. Try again." } };
    }
    const actualCents = Math.min(
      costCents(counted.input_tokens, counted.output_tokens, pricing.inputUsdPerMillion, pricing.outputUsdPerMillion, pricing.markupBps),
      reserveCents,
    );
    const settled = await store.settleCredits(userId, requestId, actualCents, reserveCents, now);
    const text = extractOutputText(payload);
    return {
      ok: true, status: 200,
      body: {
        ok: true, text, model: payload.model ?? body.model ?? DEFAULT_MODEL,
        usage: { inputTokens: counted.input_tokens, outputTokens: counted.output_tokens },
        costCents: actualCents, balanceCents: settled.balanceAfterCents, requestId,
      },
    };
  } finally {
    finishHosted(userId);
  }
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
