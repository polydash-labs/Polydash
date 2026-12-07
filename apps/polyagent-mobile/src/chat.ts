import { buildXaiResponsesBody, readResponsesDelta, takeSseEvents, type XaiCitation } from "polyagent-sync";

/**
 * Hosted Poly credits chat (v1).
 *
 * When no bring-your-own xAI key is in the secure store, chat goes
 * through the Polyagent hosted proxy instead of api.x.ai. The
 * Polyagent session token is the credential; the server xAI key never
 * leaves the server and is never written into the secure store or a
 * sync blob. BYO mode (a stored key) never touches this path.
 *
 * Contract (POST /api/credits/chat lives in apps/polyagent-web):
 *
 *   POST {origin}/api/credits/chat
 *     Authorization: Bearer <Polyagent session token>
 *     Body: the xAI Responses payload buildXaiResponsesBody already
 *       builds ({ model, input, stream: true, ... }). Chat tokens
 *       only: webSearch and xSearch are false here — the mobile app
 *       sends both on every BYO call, and the hosted path must not
 *       copy that blindly, because search bills are not in the usage
 *       the server meters.
 *     Success: JSON { ok, text, model, usage: { input_tokens,
 *       output_tokens }, costCents, balanceCents, requestId }
 *       (non-streaming; the reply arrives whole).
 *     402: the reserve failed — balance too low to reserve the reply.
 *     503: xAI is unavailable — nothing was debited.
 *     401: the session token is invalid.
 *
 *   GET {origin}/api/credits/balance
 *     Authorization: Bearer <Polyagent session token>
 *     Success: { ok, balanceCents, ... }.
 *
 *   {origin}/credits/pay — the top-up pay page, opened in the browser.
 *
 * Trial credits are off by default (amount 0); nothing here enables
 * them. On insufficient balance the caller keeps the draft, does not
 * sign the user out, does not call xAI, and opens the pay page; the
 * person re-sends the same draft by hand after topping up.
 */

/** The hosted chat proxy. Reserve-then-settle; meters response.completed. */
export const HOSTED_CHAT_PATH = "/api/credits/chat";
/** The remaining-credits read used by the composer and on app return. */
export const HOSTED_BALANCE_PATH = "/api/credits/balance";
/** The top-up pay page. Opened in the browser, never in-app. */
export const HOSTED_PAY_PATH = "/credits/pay";

export function hostedRoot(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

export function hostedChatUrl(baseUrl: string): string {
  return `${hostedRoot(baseUrl)}${HOSTED_CHAT_PATH}`;
}

export function hostedBalanceUrl(baseUrl: string): string {
  return `${hostedRoot(baseUrl)}${HOSTED_BALANCE_PATH}`;
}

export function hostedPayUrl(baseUrl: string): string {
  return `${hostedRoot(baseUrl)}${HOSTED_PAY_PATH}`;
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
 * Read the remaining hosted balance. Returns null when there is no
 * usable session, the server cannot be reached, or the balance cannot
 * be read — polling must never sign the user out or surface an error.
 */
export async function fetchHostedBalance(
  baseUrl: string,
  sessionToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<HostedBalance | null> {
  let response: Response;
  try {
    response = await fetchImpl(hostedBalanceUrl(baseUrl), {
      headers: { authorization: `Bearer ${sessionToken}` },
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  const body = await response.json().catch(() => null) as unknown;
  return balanceFromUnknown(body);
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

async function readHostedStream(
  response: Response,
  onDelta?: (text: string) => void,
): Promise<{ text: string; citations: XaiCitation[] }> {
  // The proxy answers with one JSON completion ({ text, usage, ... }),
  // not an SSE stream. Read the whole body, try JSON first, and fall
  // back to the SSE parse so an SSE-shaped proxy still works.
  const raw = await readResponseText(response);
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object" && typeof (parsed as { text?: unknown }).text === "string") {
        const text = (parsed as { text: string }).text;
        onDelta?.(text);
        return { text, citations: [] };
      }
    } catch {
      // Not JSON — fall through to the SSE parse below.
    }
  }
  const split = takeSseEvents(raw.endsWith("\n\n") ? raw : `${raw}\n\n`);
  let text = "";
  const citations: XaiCitation[] = [];
  for (const event of split.events) {
    const piece = readResponsesDelta(event);
    if (piece.text) text += piece.text;
    citations.push(...piece.citations);
  }
  if (text) onDelta?.(text);
  return { text, citations };
}

async function readResponseText(response: Response): Promise<string> {
  const reader = response.body?.getReader?.();
  if (!reader) return response.text();
  const decoder = new TextDecoder();
  let out = "";
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    out += decoder.decode(chunk.value, { stream: true });
  }
  return out + decoder.decode();
}

/**
 * Hosted reply: same result shape as streamXaiReply, but the request
 * goes to the Polyagent proxy with the session token, and web and X
 * search stay off — their cost is not in the usage the server
 * meters. The proxy answers with one JSON completion (no SSE stream);
 * readHostedStream handles both JSON and SSE. Image attachments are
 * chat tokens and stay allowed.
 */
export async function streamHostedReply(input: {
  sessionToken: string;
  baseUrl: string;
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
    webSearch: false,
    xSearch: false,
  });
  const response = await fetchImpl(hostedChatUrl(input.baseUrl), {
    method: "POST",
    headers: { authorization: `Bearer ${input.sessionToken}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.status === 402) throw new InsufficientBalanceError();
  if (!response.ok) {
    if (response.status === 503) throw new Error("xAI is unavailable right now. Your credits were not charged. Try again in a moment.");
    if (response.status === 401) throw new Error("The Polyagent session expired. Sign in again.");
    throw new Error(`Polyagent credits chat failed (${response.status}).`);
  }
  return readHostedStream(response, input.onDelta);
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
