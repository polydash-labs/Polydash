import { buildXaiResponsesBody, readResponsesDelta, takeSseEvents, type XaiCitation } from "polyagent-sync";

/**
 * Hosted Poly credits chat (v1).
 *
 * When no bring-your-own key is in the secure store, chat goes
 * through the Polyagent hosted proxy (OpenAI) instead of a provider
 * directly. The Polyagent session token is the credential; the server
 * OpenAI key never
 * leaves the server and is never written into the secure store or a
 * sync blob. BYO mode (a stored key) never touches this path.
 *
 * Contract (POST /api/credits/chat/stream lives in apps/polyagent-web):
 *
 *   POST {origin}/api/credits/chat/stream — SSE. Same auth as POST
 *     /api/credits/chat, and the same Responses body the app
 *     already builds ({ model, input, stream: true, ... }), PLUS a
 *     `messages` list of {role, content} turns — the stream route
 *     reads messages, not the Responses `input` (verified in
 *     apps/polyagent-web/lib/credits/hosted.ts: runHostedChatStream
 *     returns 400 without it). Chat tokens only: webSearch and
 *     xSearch are false here — the mobile app sends both on every BYO
 *     call, and the hosted path must not copy that blindly, because
 *     search bills are not in the usage the server meters. Each event
 *     is `data: <json>\n\n`:
 *       {"type":"delta","text":"..."} — text chunks, in order.
 *       {"type":"tool_calls","calls":[...]} — final event when the
 *         model wants tools. The phone app runs no tools, so this is
 *         surfaced as a plain-language failure, not a silent reply.
 *       {"type":"done","usage":{"inputTokens":N,"outputTokens":N},
 *         "costCents":N,"balanceCents":N} — final event on a plain
 *         completion. balanceCents is the new remaining balance.
 *       {"type":"error","message":"plain-language sentence"} —
 *         mid-stream failure.
 *     HTTP errors before the first event keep the JSON route's
 *     semantics: 402 the reserve failed (nothing charged), 503 OpenAI
 *     is unavailable (nothing debited), 401 the session expired.
 *   The JSON POST /api/credits/chat route stays unchanged on the
 *     server; the mobile app no longer calls it.
 *
 *   GET {origin}/api/credits/balance
 *     Authorization: Bearer <Polyagent session token>
 *     Success: { ok, balanceCents, ... }.
 *
 *   {origin}/credits/pay — the top-up pay page, opened in the browser.
 *     The app hands it the session as ?session=<token>; the page saves
 *     it in that browser only and strips it from the address bar, so
 *     the person does not sign in again in the browser.
 *
 *   DELETE {origin}/api/account/session
 *     Authorization: Bearer <Polyagent session token>
 *     Revokes the session server-side. Sign-out calls it, then clears
 *     the local token regardless of the result.
 *
 * Trial credits: new accounts get $5 once (see /api/credits/trial).
 * On insufficient balance the caller keeps the draft, does not
 * sign the user out, does not call OpenAI, and opens the pay page with
 * the session; the person re-sends the same draft by hand after
 * topping up.
 */

/** The hosted chat proxy (JSON; kept for reference — the app uses /stream). */
export const HOSTED_CHAT_PATH = "/api/credits/chat";
/** The hosted chat proxy, SSE stream. This is the path the app sends on. */
export const HOSTED_CHAT_STREAM_PATH = "/api/credits/chat/stream";
/** The remaining-credits read used by the composer and on app return. */
export const HOSTED_BALANCE_PATH = "/api/credits/balance";
/** The top-up pay page. Opened in the browser, never in-app. */
export const HOSTED_PAY_PATH = "/credits/pay";
/** Session revoke, used by sign-out. */
export const ACCOUNT_SESSION_PATH = "/api/account/session";

export function hostedRoot(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

export function hostedChatUrl(baseUrl: string): string {
  return `${hostedRoot(baseUrl)}${HOSTED_CHAT_PATH}`;
}

export function hostedChatStreamUrl(baseUrl: string): string {
  return `${hostedRoot(baseUrl)}${HOSTED_CHAT_STREAM_PATH}`;
}

export function hostedBalanceUrl(baseUrl: string): string {
  return `${hostedRoot(baseUrl)}${HOSTED_BALANCE_PATH}`;
}

/**
 * The top-up pay page. With a session token the page signs the person
 * in from the handoff (?session=) instead of asking them to sign in
 * again in the browser. Without one the plain page URL is returned.
 */
export function hostedPayUrl(baseUrl: string, sessionToken?: string): string {
  const url = `${hostedRoot(baseUrl)}${HOSTED_PAY_PATH}`;
  if (!sessionToken) return url;
  return `${url}?session=${encodeURIComponent(sessionToken)}`;
}

/** Thrown when the proxy refuses the reserve: balance too low. */
export class InsufficientBalanceError extends Error {
  readonly code = "insufficient_balance";

  constructor(message = "Your Poly credits balance is too low to reserve this reply.") {
    super(message);
    this.name = "InsufficientBalanceError";
  }
}

export function isInsufficientBalanceError(error: unknown): boolean {
  return error instanceof InsufficientBalanceError
    || (typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "insufficient_balance");
}

export function formatCreditBalance(balanceCents: number): string {
  return `$${(balanceCents / 100).toFixed(2)}`;
}

export interface HostedBalance {
  balanceCents: number;
}

export type HostedBalanceResult =
  | { ok: true; balanceCents: number }
  | { ok: false; error: string };

function balanceFromUnknown(value: unknown): HostedBalance | null {
  if (!value || typeof value !== "object") return null;
  const body = value as Record<string, unknown>;
  const cents = typeof body.balance_cents === "number"
    ? body.balance_cents
    : typeof body.balanceCents === "number"
      ? body.balanceCents
      : null;
  if (cents == null || !Number.isFinite(cents)) return null;
  return { balanceCents: Math.trunc(cents) };
}

/**
 * Read the remaining hosted balance, with the failure reason attached
 * so the UI can show an error + retry instead of a silent "…" forever.
 * A 401 means the session expired; anything else is a load failure.
 */
export async function fetchHostedBalanceResult(
  baseUrl: string,
  sessionToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<HostedBalanceResult> {
  let response: Response;
  try {
    response = await fetchImpl(hostedBalanceUrl(baseUrl), {
      headers: { authorization: `Bearer ${sessionToken}` },
    });
  } catch {
    return { ok: false, error: "Couldn't reach the server. Check your connection and try again." };
  }
  if (!response.ok) {
    if (response.status === 401) return { ok: false, error: "Your session expired. Sign in again." };
    return { ok: false, error: `Couldn't load your balance (${response.status}).` };
  }
  const body = await response.json().catch(() => null) as unknown;
  const balance = balanceFromUnknown(body);
  if (!balance) return { ok: false, error: "The server sent a balance this app couldn't read." };
  return { ok: true, balanceCents: balance.balanceCents };
}

/**
 * Read the remaining hosted balance. Returns null when there is no
 * usable session, the server cannot be reached, or the balance cannot
 * be read — polling must never sign the user out or surface an error.
 * Prefer fetchHostedBalanceResult where the UI needs to say why.
 */
export async function fetchHostedBalance(
  baseUrl: string,
  sessionToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<HostedBalance | null> {
  const result = await fetchHostedBalanceResult(baseUrl, sessionToken, fetchImpl);
  return result.ok ? { balanceCents: result.balanceCents } : null;
}

/**
 * Revoke the session server-side (DELETE /api/account/session). Best
 * effort by design: sign-out clears the local token whether or not
 * this reaches the server, so it never throws.
 */
export async function revokeHostedSession(
  baseUrl: string,
  sessionToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  try {
    await fetchImpl(`${hostedRoot(baseUrl)}${ACCOUNT_SESSION_PATH}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${sessionToken}` },
    });
  } catch {
    // Local sign-out proceeds regardless.
  }
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export type HostedStreamEvent =
  | { type: "delta"; text: string }
  | { type: "tool_calls"; calls: unknown[] }
  | { type: "done"; usage: { inputTokens: number; outputTokens: number }; costCents: number; balanceCents: number }
  | { type: "error"; message: string };

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Parse one SSE event block (`data: <json>`) from the stream route. */
export function parseHostedStreamEvent(rawEvent: string): HostedStreamEvent | null {
  const data = rawEvent
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("\n");
  if (!data) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const body = parsed as Record<string, unknown>;
  if (body.type === "delta" && typeof body.text === "string") {
    return { type: "delta", text: body.text };
  }
  if (body.type === "tool_calls" && Array.isArray(body.calls)) {
    return { type: "tool_calls", calls: body.calls };
  }
  if (body.type === "done") {
    const usage = (body.usage ?? {}) as Record<string, unknown>;
    return {
      type: "done",
      usage: { inputTokens: finiteNumber(usage.inputTokens), outputTokens: finiteNumber(usage.outputTokens) },
      costCents: finiteNumber(body.costCents),
      balanceCents: finiteNumber(body.balanceCents),
    };
  }
  if (body.type === "error" && typeof body.message === "string") {
    return { type: "error", message: body.message };
  }
  return null;
}

export interface HostedReply {
  text: string;
  citations: XaiCitation[];
  /** Remaining balance from the stream's done event, when the server sent one. */
  balanceCents?: number;
  costCents?: number;
}

async function readHostedSseStream(
  response: Response,
  onDelta?: (text: string) => void,
): Promise<HostedReply> {
  let text = "";
  let balanceCents: number | undefined;
  let costCents: number | undefined;
  const citations: XaiCitation[] = [];
  let sawDone = false;

  const handle = (event: HostedStreamEvent): void => {
    if (event.type === "delta") {
      text += event.text;
      onDelta?.(text);
    } else if (event.type === "done") {
      sawDone = true;
      balanceCents = event.balanceCents;
      costCents = event.costCents;
    } else if (event.type === "error") {
      throw new Error(event.message || "The hosted reply failed.");
    } else if (event.type === "tool_calls") {
      throw new Error("This reply needed a tool the phone app can't run yet. Try a simpler message.");
    }
  };

  const drain = (buffer: string): string => {
    const split = takeSseEvents(buffer);
    for (const rawEvent of split.events) {
      const event = parseHostedStreamEvent(rawEvent);
      if (event) handle(event);
    }
    return split.rest;
  };

  const reader = response.body?.getReader?.();
  if (!reader) {
    drain(await response.text());
  } else {
    const decoder = new TextDecoder();
    let pending = "";
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      pending += decoder.decode(chunk.value, { stream: true });
      pending = drain(pending);
    }
    // Flush a trailing complete event, if any.
    drain(`${pending}\n\n`);
  }
  if (!sawDone) {
    throw new Error("The reply was cut off before it finished. Try sending it again.");
  }
  return { text, citations, balanceCents, costCents };
}

/**
 * Hosted reply over the SSE stream route: deltas arrive as they are
 * generated and are passed to onDelta as the full reply so far. Same
 * result shape as streamXaiReply, plus the remaining balance from the
 * stream's done event. Web and X search stay off — their cost is not
 * in the usage the server meters.
 *
 * The request carries both the Responses body and `messages`: the
 * stream route reads messages ({role, content} turns) and ignores
 * the Responses `input`.
 *
 * Image carve-out: the stream route takes text turns only, so a send
 * with image attachments still goes to the JSON route, which takes
 * the Responses `input` (input_image items) and stays unchanged.
 * Remove the carve-out once the stream route accepts the Responses
 * input (or an images field) — until then, streaming image sends
 * would silently drop the image.
 */
export async function streamHostedReply(input: {
  sessionToken: string;
  baseUrl: string;
  text: string;
  history: ChatTurn[];
  images?: string[];
  onDelta?: (text: string) => void;
  fetchImpl?: typeof fetch;
}): Promise<HostedReply> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const body = buildXaiResponsesBody({
    model: "gpt-5.2",
    text: input.text,
    history: input.history,
    images: input.images,
    webSearch: false,
    xSearch: false,
  });
  const text = input.text.trim();
  const messages: ChatTurn[] = [...input.history, { role: "user", content: text }];
  const headers = { authorization: `Bearer ${input.sessionToken}`, "content-type": "application/json" };
  const hasImages = (input.images ?? []).some((url) => typeof url === "string" && url.startsWith("data:image/"));
  if (hasImages) {
    const response = await fetchImpl(hostedChatUrl(input.baseUrl), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
    if (response.status === 402) throw new InsufficientBalanceError();
    if (!response.ok) {
      if (response.status === 503) throw new Error("OpenAI is unavailable right now. Your credits were not charged. Try again in a moment.");
      if (response.status === 401) throw new Error("The Polyagent session expired. Sign in again.");
      throw new Error(`Polyagent credits chat failed (${response.status}).`);
    }
    return readHostedJsonReply(response, input.onDelta);
  }
  const response = await fetchImpl(hostedChatStreamUrl(input.baseUrl), {
    method: "POST",
    headers,
    body: JSON.stringify({ ...body, messages }),
  });
  if (response.status === 402) throw new InsufficientBalanceError();
  if (!response.ok) {
    if (response.status === 503) throw new Error("OpenAI is unavailable right now. Your credits were not charged. Try again in a moment.");
    if (response.status === 401) throw new Error("The Polyagent session expired. Sign in again.");
    throw new Error(`Polyagent credits chat failed (${response.status}).`);
  }
  return readHostedSseStream(response, input.onDelta);
}

/** The JSON route's one-shot completion ({ text, balanceCents, ... }). */
async function readHostedJsonReply(
  response: Response,
  onDelta?: (text: string) => void,
): Promise<HostedReply> {
  const raw = await response.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Fall through to the shape check below.
  }
  if (!parsed || typeof parsed !== "object" || typeof (parsed as { text?: unknown }).text !== "string") {
    throw new Error("The hosted reply came back in a form this app couldn't read. Try again.");
  }
  const body = parsed as { text: string; balanceCents?: unknown; costCents?: unknown };
  const text = body.text;
  onDelta?.(text);
  return {
    text,
    citations: [],
    balanceCents: typeof body.balanceCents === "number" ? body.balanceCents : undefined,
    costCents: typeof body.costCents === "number" ? body.costCents : undefined,
  };
}


export async function streamXaiReply(input: {
  apiKey: string;
  text: string;
  history: ChatTurn[];
  images?: string[];
  onDelta?: (text: string) => void;
  fetchImpl?: typeof fetch;
}): Promise<{ text: string; citations: XaiCitation[] }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const body = buildXaiResponsesBody({
    text: input.text,
    history: input.history,
    images: input.images,
    webSearch: true,
    xSearch: true,
  });
  const response = await fetchImpl("https://api.x.ai/v1/responses", {
    method: "POST",
    headers: { authorization: `Bearer ${input.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`xAI returned ${response.status}.`);
  const reader = response.body?.getReader?.();
  let raw = "";
  if (reader) {
    const decoder = new TextDecoder();
    let pending = "";
    let text = "";
    const citations: XaiCitation[] = [];
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      pending += decoder.decode(chunk.value, { stream: true });
      const split = takeSseEvents(pending);
      pending = split.rest;
      for (const event of split.events) {
        const piece = readResponsesDelta(event);
        if (piece.text) {
          text += piece.text;
          input.onDelta?.(text);
        }
        citations.push(...piece.citations);
      }
    }
    return { text, citations };
  }
  raw = await response.text();
  const split = takeSseEvents(raw.endsWith("\n\n") ? raw : `${raw}\n\n`);
  let text = "";
  const citations: XaiCitation[] = [];
  for (const event of split.events) {
    const piece = readResponsesDelta(event);
    text += piece.text;
    citations.push(...piece.citations);
  }
  input.onDelta?.(text);
  return { text, citations };
}
