/**
 * Hosted Poly credits chat (v1).
 *
 * When no bring-your-own xAI key is stored, chat goes through the
 * Polyagent hosted proxy instead of api.x.ai. The Polyagent session
 * token is the credential; the server xAI key never leaves the server
 * and is never written into the keychain, the secure store, or a sync
 * blob. BYO mode (a stored provider:xai key) never touches this module.
 *
 * Contract (POST /api/credits/chat lives in apps/polyagent-web):
 *
 *   POST {origin}/api/credits/chat
 *     Authorization: Bearer <Polyagent session token>
 *     Body: the xAI Responses payload this app already builds
 *       ({ model, input, stream: true, store: true, previous_response_id? }).
 *       Chat tokens only: no web_search, no x_search, no image
 *       generation, no voice, and no function tools in v1 — the
 *       proxy forwards plain chat only, so tools are forced off here.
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
 *     401: the session token is invalid.
 *
 *   GET {origin}/credits/pay
 *     The top-up pay page ($Polydash on Robinhood Chain or USDC on
 *     Base to the treasury). Opened in the system browser. The app
 *     hands it the session as ?session=<token> so the page opens
 *     signed in; without it the page asks the user to reopen it
 *     from the app.
 *
 * Trial credits are off by default (amount 0); nothing here enables
 * them. On insufficient balance the caller keeps the draft, does not
 * sign the user out, does not call xAI, and opens the pay page; the
 * person re-sends the same draft by hand after topping up.
 */

import { buildResponsesRequest, readResponsesStream } from "./responses";
import {
  formatUsd,
  type ChatMessage,
  type Citation,
  type Provider,
  type ToolCall,
  type ToolDefinition,
  type Usage,
} from "./router";

/** The hosted chat proxy. Reserve-then-settle; meters response.completed. */
export const HOSTED_CHAT_PATH = "/api/credits/chat";
/** The remaining-credits read used by the composer and on window focus. */
export const HOSTED_BALANCE_PATH = "/api/credits/balance";
/** The top-up pay page. Opened in the system browser, never in-app. */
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

export function hostedPayUrl(baseUrl: string, sessionToken?: string | null): string {
  const url = `${hostedRoot(baseUrl)}${HOSTED_PAY_PATH}`;
  if (!sessionToken?.trim()) return url;
  return `${url}?session=${encodeURIComponent(sessionToken.trim())}`;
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
  return formatUsd(balanceCents / 100);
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

export function hostedErrorMessage(status: number, body: string): string {
  const trimmed = body.replace(/\s+/g, " ").trim().slice(0, 280);
  if (status === 401) return "The Polyagent session expired. Sign in again.";
  if (status === 402) return "Your Poly credits balance is too low to reserve this reply.";
  if (status === 503) return "xAI is unavailable right now. Your credits were not charged. Try again in a moment.";
  if (status === 429) return "The hosted chat rate limit was hit. Wait a moment and try again.";
  if (trimmed) return `The hosted chat proxy returned ${status}: ${trimmed}`;
  return `The hosted chat proxy returned ${status}.`;
}

export interface HostedCompleterResult {
  content: string;
  toolCalls: ToolCall[];
  usage?: Usage;
  aborted?: boolean;
  citations?: Citation[];
}

/**
 * The hosted mirror of responsesCompleter: same return shape, but the
 * request goes to the Polyagent proxy with the session token, and
 * web/X search and function tools are never turned on — those bills
 * are not in the usage the server meters, and the proxy forwards
 * plain chat only in v1. The proxy answers with one JSON completion
 * (not an SSE stream); the SSE path below stays as a fallback.
 */
export function hostedResponsesCompleter(input: {
  baseUrl: string;
  provider: Provider;
  model?: string;
  getSessionToken: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
}): (messages: ChatMessage[], tools: ToolDefinition[]) => Promise<HostedCompleterResult> {
  let previousResponseId: string | null = null;
  return async (messages, _tools) => {
    const sessionToken = await input.getSessionToken();
    if (!sessionToken) throw new Error("Sign in to chat with hosted Poly credits, or add an xAI API key in Settings.");
    if (input.signal?.aborted) {
      return { content: "", toolCalls: [], aborted: true, citations: [] };
    }
    const request = buildResponsesRequest({
      provider: input.provider,
      model: input.model,
      messages,
      // Plain chat only on hosted turns in v1: the proxy does not
      // forward function tools, so none are sent.
      tools: [],
      webSearch: false,
      xSearch: false,
      previousResponseId,
    });
    const fetchImpl = input.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(hostedChatUrl(input.baseUrl), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(request.body),
        signal: input.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        return { content: "", toolCalls: [], aborted: true, citations: [] };
      }
      throw error;
    }
    if (response.status === 402) throw new InsufficientBalanceError();
    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => "");
      throw new Error(hostedErrorMessage(response.status, text));
    }
    // The proxy answers with one JSON completion, not an SSE stream.
    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const payload = (await response.json().catch(() => null)) as {
        text?: unknown;
        usage?: { input_tokens?: unknown; output_tokens?: unknown };
      } | null;
      const text = typeof payload?.text === "string" ? payload.text : "";
      if (text) input.onDelta?.(text);
      const usage = payload?.usage;
      return {
        content: text,
        toolCalls: [],
        usage:
          usage && typeof usage.input_tokens === "number" && typeof usage.output_tokens === "number"
            ? { promptTokens: usage.input_tokens, completionTokens: usage.output_tokens }
            : undefined,
        aborted: false,
        citations: [],
      };
    }
    const collected = await readResponsesStream(response.body, { signal: input.signal, onDelta: input.onDelta });
    if (collected.responseId && !collected.aborted) previousResponseId = collected.responseId;
    return {
      content: collected.content,
      toolCalls: collected.aborted ? [] : collected.toolCalls,
      usage: collected.usage,
      aborted: collected.aborted,
      citations: collected.citations,
    };
  };
}
