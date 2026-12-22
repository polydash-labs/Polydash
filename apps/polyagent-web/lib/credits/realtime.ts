/**
 * Hands-free realtime voice (OpenAI Realtime API, GA interface, metered
 * through Poly credits).
 *
 * Two hosted endpoints, behind the same config-gate pattern as hosted
 * voice/image (lib/credits/voice-image.ts): a flag AND a price must both
 * be set, or the request 503s with a plain-language message naming the
 * var before OpenAI is ever called. The flag defaults OFF, so merging
 * this ships no new spend — enabling it is a deliberate env change.
 *
 *   POST /api/credits/voice/realtime/session — mint a voice session
 *     The server mints an ephemeral client secret from OpenAI
 *     (POST /v1/realtime/client_secrets, the GA endpoint — the old
 *     /v1/realtime/sessions mint is deprecated) and returns it to the
 *     browser, which connects to OpenAI directly over WebRTC
 *     (POST /v1/realtime/calls for the SDP exchange). The server key
 *     never reaches the browser, and the browser never calls this
 *     route's OpenAI endpoint itself.
 *   POST /api/credits/voice/realtime/end — settle a voice session
 *     The browser calls this when the user taps Stop (and best-effort
 *     on page close). The server bills wall-clock minutes of the
 *     session, ceiled, capped at the reserved block.
 *
 * Model: gpt-realtime-2.1-mini by default. The original gpt-realtime
 * is deprecated and shuts down Jan 20, 2027, so it is not on the
 * allowlist; gpt-realtime-2.1 (full) is the other allowed model.
 * OpenAI's published list prices, verified Dec 8, 2026 against
 * OpenAI's own pricing page (platform.openai.com/docs/pricing):
 * mini audio $10 in / $20 out per 1M tokens; full $32 / $64.
 * Audio runs ~10 tokens/sec in and ~20/sec out, so a minute of
 * continuous two-way talk is ~$0.03 of OpenAI cost on mini (~$0.10
 * on full) before context replay — which is why the Poly price is a
 * single per-minute rate set by env (POLYAGENT_CREDITS_REALTIME_USD_PER_MINUTE),
 * not a token passthrough: $0.10/min on mini covers a talkative
 * session ~3x over. The exact rate is an operator decision.
 *
 * Metering: reserve-then-settle, same store calls as hosted chat.
 * Minting reserves one block (POLYAGENT_CREDITS_REALTIME_MAX_MINUTES,
 * default 5) at the per-minute rate. Ending settles ceiled minutes of
 * server-observed wall-clock time, capped at the reserved block — the
 * server never debits more than it reserved. Token counts the browser
 * reports from response.done are recorded in the usage log only;
 * billing never trusts a client-sent number.
 *
 * METERING GAPS (same class as the STT client-reported duration in
 * voice-image.ts — bounded, documented, not silent):
 *  - The audio flows browser ↔ OpenAI over WebRTC; the server cannot
 *    see it. Wall-clock minutes are the meter, like a phone call.
 *  - The client enforces the block cap (it stops at max minutes and
 *    must mint again to continue). A modified client could keep a
 *    session open past its block without ending it; those overrun
 *    minutes are unbilled. The reserve already taken bounds the
 *    undercharge to one block per session, and the next mint needs a
 *    fresh balance. Closing this gap needs a server-side media proxy,
 *    which Vercel serverless cannot host (no long-lived WebSockets) —
 *    it is not built here.
 *  - A session the browser never ends (tab closed, crash) leaves its
 *    reserve held. The next mint from the same user lazy-settles any
 *    of their sessions past its block deadline at the full block
 *    cost, so at most one block stays held per user. The browser also
 *    fires a best-effort end on page close.
 *  - A session that never connects (mic denied, WebRTC failed) is
 *    not billed: ending with cancelled=true inside 30 seconds of
 *    minting, with no usage reported, releases the reserve instead.
 *
 * No tools in v1: the session is created with no function tools, so
 * the model literally cannot call one. The session instructions say
 * approval-class actions (pay, buy, sell, swap, post, sign, paid
 * jobs) are drafted aloud in words — exact amount, fee, total — and
 * never claimed as done; they need the user's approval on desktop.
 * The voice transcript is appended to the chat history when the
 * session ends, so the user can continue in text where the read-only
 * Polypad tools run.
 *
 * Privacy: audio flows browser ↔ OpenAI only, never through this
 * server. The server stores no audio and no transcript; the ledger
 * records cents + request id, like hosted chat. A hashed user id is
 * sent to OpenAI as the safety identifier (OpenAI's recommendation
 * for Realtime requests), never the raw id or email.
 */

import { createHash } from "node:crypto";
import type { AccountStore } from "../account-store.ts";
import { envInt, envNum } from "./constants.ts";
import { TTS_VOICES } from "./voice-image.ts";

export const REALTIME_CLIENT_SECRETS_URL = "https://api.openai.com/v1/realtime/client_secrets";
export const REALTIME_CALLS_URL = "https://api.openai.com/v1/realtime/calls";
/** The 2.1 generation only — original gpt-realtime shuts down Jan 20, 2027. */
export const REALTIME_MODELS = ["gpt-realtime-2.1-mini", "gpt-realtime-2.1"] as const;
export const DEFAULT_REALTIME_MODEL = "gpt-realtime-2.1-mini";
export const DEFAULT_REALTIME_VOICE = "alloy";
/** Minutes reserved per session block (the client stops here and must mint again). */
export const DEFAULT_REALTIME_MAX_MINUTES = 5;
/** A mint that never connects is free if ended this soon after minting, with no usage. */
export const REALTIME_CANCEL_GRACE_SECONDS = 30;
/** Transcription model for the user's spoken turns (same as hosted STT). */
export const REALTIME_TRANSCRIPTION_MODEL = "gpt-4o-transcribe";

/**
 * What the voice model is told. Short spoken replies; approval-class
 * actions are drafted aloud, never done; no tools exist in this
 * session, so a lookup it cannot do is said out loud and offered in
 * text chat instead.
 */
export const REALTIME_INSTRUCTIONS =
  "You are Polyagent, a helpful voice assistant. Keep replies short and spoken — a sentence or two unless the user asks for more. " +
  "You have no tools in this voice session, so you cannot look anything up or run any action. " +
  "If the user asks you to pay, buy, sell, swap, post, sign, or start a paid job, draft it aloud in words with the exact amount, fee, and total, and say it needs their approval on desktop — never say you did it. " +
  "If the user asks for a fund, token, agent, or job lookup, say you cannot look it up by voice and offer to continue in text chat, where the lookups run.";

type Env = Record<string, string | undefined>;

export interface RealtimePricing {
  /** Must be exactly "on" — default off, so merging ships no new spend. */
  enabled: boolean;
  usdPerMinute: number;
  model: string;
  maxMinutes: number;
  markupBps: number;
}

export function realtimePricing(env: Env): RealtimePricing {
  const rawModel = (env.POLYAGENT_CREDITS_REALTIME_MODEL ?? "").trim();
  return {
    enabled: env.POLYAGENT_CREDITS_REALTIME_ENABLED === "on",
    usdPerMinute: envNum(env, "POLYAGENT_CREDITS_REALTIME_USD_PER_MINUTE", 0),
    model: rawModel === "" ? DEFAULT_REALTIME_MODEL : rawModel,
    maxMinutes: Math.max(1, envInt(env, "POLYAGENT_CREDITS_REALTIME_MAX_MINUTES", DEFAULT_REALTIME_MAX_MINUTES)),
    markupBps: Math.max(0, Math.trunc(envNum(env, "POLYAGENT_CREDITS_MARKUP_BPS", 0))),
  };
}

/** Plain-language config error, or null when realtime voice may run. */
export function realtimeConfigError(pricing: RealtimePricing): string | null {
  if (!pricing.enabled) {
    return "Realtime voice isn't enabled yet. Set POLYAGENT_CREDITS_REALTIME_ENABLED=on to turn it on.";
  }
  if (pricing.usdPerMinute <= 0) {
    return "Realtime voice isn't set up yet — it needs a price. Set POLYAGENT_CREDITS_REALTIME_USD_PER_MINUTE.";
  }
  return null;
}

/** Whole cents for `minutes` billed minutes (ceiled, so the server never undercharges). */
export function realtimeCostCents(minutes: number, pricing: RealtimePricing): number {
  return Math.ceil(Math.max(0, minutes) * pricing.usdPerMinute * (1 + pricing.markupBps / 10_000) * 100);
}

/** Billed minutes for a session that ran `elapsedSeconds` (per started minute, min 1). */
export function billedMinutes(elapsedSeconds: number): number {
  return Math.max(1, Math.ceil(Math.max(0, elapsedSeconds) / 60));
}

export interface HostedResult {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
}

interface RealtimeSession {
  userId: string;
  requestId: string;
  startedAt: number;
  reserveCents: number;
  minutesReserved: number;
  model: string;
  settled?: { costCents: number; balanceCents: number };
}

/** In-process session starts, keyed by requestId. The reserve itself
 *  lives in the store (durable); this map only carries the server-side
 *  start time so billing uses the server clock. A serverless recycle
 *  drops the entry and the end call falls back to the client-reported
 *  start, capped at the reserved block (see endRealtimeSession). */
const sessions = new Map<string, RealtimeSession>();

function newRequestId(userId: string, now: number): string {
  return `req_${userId}_${now}_${Math.random().toString(36).slice(2, 10)}`;
}

function requestIdOf(body: Record<string, unknown>, userId: string, now: number): string {
  return typeof body.requestId === "string" && body.requestId.length >= 8 && body.requestId.length <= 128
    ? body.requestId
    : newRequestId(userId, now);
}

/** OpenAI's safety identifier: a hash of the user id, never the raw id. */
export function safetyIdentifier(userId: string): string {
  return createHash("sha256").update(userId).digest("hex");
}

function parseUsageTokens(body: Record<string, unknown>): { inputTokens: number | null; outputTokens: number | null } {
  const num = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
  return { inputTokens: num(body.inputTokens), outputTokens: num(body.outputTokens) };
}

function clientStartedAt(body: Record<string, unknown>, now: number, maxMinutes: number): number | null {
  const startedAt = body.startedAtMs;
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt)) return null;
  // Sane window: not in the future, and not older than the block plus a
  // day of clock/recycle slack. Anything else bills the full block.
  if (startedAt > now || startedAt < now - (maxMinutes * 60 + 86_400) * 1000) return null;
  return startedAt;
}

/**
 * Settle any of this user's sessions whose block deadline has passed,
 * at the full block cost — they ran the whole block by the server
 * clock. Runs on mint so a never-ended session holds at most one
 * block of credits. Entries already settled are just dropped.
 */
async function settleExpiredSessions(store: AccountStore, userId: string, now: number): Promise<void> {
  for (const [requestId, session] of [...sessions.entries()]) {
    if (session.userId !== userId) continue;
    if (session.settled) {
      sessions.delete(requestId);
      continue;
    }
    if (session.startedAt + session.minutesReserved * 60_000 > now) continue;
    await store.settleCredits(userId, requestId, session.reserveCents, session.reserveCents, now, {
      kind: "realtime", model: session.model,
    });
    sessions.delete(requestId);
  }
  // Bound the map: a long-lived instance keeps at most a few hundred
  // settled entries for end-call retries; drop the oldest settled.
  if (sessions.size > 500) {
    for (const [requestId, session] of sessions) {
      if (session.settled) sessions.delete(requestId);
      if (sessions.size <= 500) break;
    }
  }
}

export async function mintRealtimeSession(
  store: AccountStore,
  env: Env,
  userId: string,
  body: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<HostedResult> {
  const apiKey = env.POLYAGENT_OPENAI_API_KEY;
  if (!apiKey) {
    return { ok: false, status: 503, body: { error: "Realtime voice isn't configured. Set POLYAGENT_OPENAI_API_KEY." } };
  }
  const pricing = realtimePricing(env);
  const configError = realtimeConfigError(pricing);
  if (configError) return { ok: false, status: 503, body: { error: configError } };
  const model = typeof body.model === "string" && body.model.trim() !== "" ? body.model.trim() : pricing.model;
  if (!(REALTIME_MODELS as readonly string[]).includes(model)) {
    return { ok: false, status: 400, body: { error: `Model ${model} is not available for realtime voice. Pick one of: ${REALTIME_MODELS.join(", ")}.` } };
  }
  const voice = typeof body.voice === "string" && body.voice.trim() !== "" ? body.voice.trim().toLowerCase() : DEFAULT_REALTIME_VOICE;
  if (!(TTS_VOICES as readonly string[]).includes(voice)) {
    return { ok: false, status: 400, body: { error: `Unknown voice "${voice}". Pick one of: ${TTS_VOICES.join(", ")}.` } };
  }

  await settleExpiredSessions(store, userId, now);

  const reserveCents = realtimeCostCents(pricing.maxMinutes, pricing);
  const requestId = requestIdOf(body, userId, now);
  const reserved = await store.reserveCredits(userId, requestId, reserveCents, now);
  if (!reserved.ok) {
    return {
      ok: false, status: 402,
      body: {
        error: `Not enough Poly credits to start a voice session (${pricing.maxMinutes} minutes reserved). Top up to continue.`,
        balanceCents: reserved.balanceAfterCents, reserveCents,
      },
    };
  }
  let response: Response;
  try {
    response = await fetchImpl(REALTIME_CLIENT_SECRETS_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        "OpenAI-Safety-Identifier": safetyIdentifier(userId),
      },
      body: JSON.stringify({
        session: {
          type: "realtime",
          model,
          instructions: REALTIME_INSTRUCTIONS,
          audio: {
            input: {
              transcription: { model: REALTIME_TRANSCRIPTION_MODEL },
              turn_detection: { type: "server_vad" },
            },
            output: { voice },
          },
        },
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
    return { ok: false, status: 502, body: { error: `Realtime voice is unavailable: ${message} Your credits were not spent.` } };
  }
  const ephemeralKey = typeof payload.value === "string" ? payload.value : "";
  if (!ephemeralKey) {
    await store.releaseReserve(userId, requestId, reserveCents, now);
    return { ok: false, status: 502, body: { error: "OpenAI returned a session with no key. Your credits were not spent." } };
  }
  const session = payload.session && typeof payload.session === "object" ? payload.session as Record<string, unknown> : {};
  sessions.set(requestId, {
    userId, requestId, startedAt: now, reserveCents, minutesReserved: pricing.maxMinutes, model,
  });
  return {
    ok: true,
    status: 200,
    body: {
      ok: true,
      ephemeralKey,
      expiresAtMs: typeof payload.expires_at === "number" ? payload.expires_at * 1000 : now + 60_000,
      sessionId: typeof session.id === "string" ? session.id : requestId,
      requestId,
      model,
      voice,
      minutesReserved: pricing.maxMinutes,
      reserveCents,
      usdPerMinute: pricing.usdPerMinute,
      startedAtMs: now,
      balanceCents: reserved.balanceAfterCents,
    },
  };
}

export async function endRealtimeSession(
  store: AccountStore,
  env: Env,
  userId: string,
  body: Record<string, unknown>,
  now = Date.now(),
): Promise<HostedResult> {
  const pricing = realtimePricing(env);
  const requestId = typeof body.requestId === "string" ? body.requestId : "";
  if (!requestId) {
    return { ok: false, status: 400, body: { error: "Send the session's requestId to end it." } };
  }
  const entry = sessions.get(requestId);
  if (entry && entry.userId !== userId) {
    return { ok: false, status: 404, body: { error: "That voice session was not found." } };
  }
  if (entry?.settled) {
    return {
      ok: false, status: 409,
      body: {
        error: "This voice session was already settled.",
        costCents: entry.settled.costCents, balanceCents: entry.settled.balanceCents,
      },
    };
  }
  const minutesReserved = entry?.minutesReserved ?? pricing.maxMinutes;
  const reserveCents = entry?.reserveCents ?? realtimeCostCents(minutesReserved, pricing);
  const startedAt = entry?.startedAt ?? clientStartedAt(body, now, minutesReserved);
  // No server start and no sane client start: bill the full block.
  // The user reserved it, and the server cannot prove less ran.
  const minutes = startedAt === null
    ? minutesReserved
    : Math.min(billedMinutes((now - startedAt) / 1000), minutesReserved);
  const elapsedSeconds = startedAt === null ? minutesReserved * 60 : Math.max(0, Math.round((now - startedAt) / 1000));
  const { inputTokens, outputTokens } = parseUsageTokens(body);

  // A mint that never connected is free: ended inside the grace
  // window, with no usage reported, releases the reserve instead of
  // settling a minute. Past the grace window it settles normally.
  if (body.cancelled === true && elapsedSeconds <= REALTIME_CANCEL_GRACE_SECONDS && inputTokens === null && outputTokens === null) {
    await store.releaseReserve(userId, requestId, reserveCents, now);
    if (entry) sessions.delete(requestId);
    const account = await store.getCreditAccount(userId);
    return {
      ok: true, status: 200,
      body: { ok: true, requestId, cancelled: true, minutesBilled: 0, costCents: 0, balanceCents: account?.balanceCents ?? 0 },
    };
  }

  const actualCents = realtimeCostCents(minutes, pricing);
  const settled = await store.settleCredits(userId, requestId, actualCents, reserveCents, now, {
    kind: "realtime", model: entry?.model ?? pricing.model, inputTokens, outputTokens,
  });
  if (!settled.ok) {
    return {
      ok: false, status: 409,
      body: { error: "This voice session was already settled.", balanceCents: settled.balanceAfterCents },
    };
  }
  if (entry) entry.settled = { costCents: actualCents, balanceCents: settled.balanceAfterCents };
  return {
    ok: true, status: 200,
    body: {
      ok: true, requestId, minutesBilled: minutes, elapsedSeconds,
      costCents: actualCents, balanceCents: settled.balanceAfterCents,
    },
  };
}
