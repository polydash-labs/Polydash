/**
 * Hosted Poly credits chat (v1, streaming).
 *
 * When no bring-your-own key is stored, chat goes through the
 * Polyagent hosted proxy (OpenAI) instead of a provider directly.
 * The Polyagent session token is the credential; the server OpenAI
 * key never leaves the server
 * and is never written into the keychain, the secure store, or a sync
 * blob. BYO mode (a stored provider:xai key) never touches this module.
 *
 * Contract (POST /api/credits/chat/stream lives in apps/polyagent-web;
 * same auth and request body as POST /api/credits/chat, plus optional
 * toolResults for continuation turns and optional tools):
 *
 *   POST {origin}/api/credits/chat/stream
 *     Authorization: Bearer <Polyagent session token>
 *     Body: { messages: [{ role, content }], model?, tools?, toolResults? }
 *       tools: [{ name, description, input_schema }] (OpenAI
 *       function-style, supplied by the client).
 *       toolResults: [{ id, output }] for continuation turns.
 *       search: "web" — live search. The proxy adds OpenAI's
 *       server-side web_search tool and meters it from the reported
 *       usage details; the client never sends a server-side tool
 *       itself. Unpriced search 503s with a plain-language "not set
 *       up yet" message and never calls OpenAI. X search is not
 *       offered: OpenAI has no X search tool, so an X turn 503s.
 *     SSE, one `data: <json>` event per chunk:
 *       {"type":"delta","text":"..."} — text chunks, in order.
 *       {"type":"tool_calls","calls":[{"id","name","arguments":{...}}]}
 *         — final event when the model wants tools; the client
 *         executes them and POSTs a follow-up /stream with toolResults.
 *       {"type":"citations","provider":"OpenAI live search",
 *         "citations":[{"url","title"}...]} — sources OpenAI cited,
 *         before the final event; rendered as "Sources" with links.
 *       {"type":"done","usage":{"inputTokens":N,"outputTokens":N},
 *         "costCents":N,"balanceCents":N} — final event on a plain
 *         completion. On a search turn it also carries searchCents and
 *         search {webCalls, xPosts, xProfiles}; a tool_calls final
 *         event carries the same cost fields.
 *       {"type":"error","message":"plain-language sentence"} — mid-stream
 *         failure; nothing further is charged for that reply.
 *     HTTP errors before the first event keep the JSON route's
 *     semantics: 401 session expired, 402 balance too low to reserve
 *     (nothing charged), 503 OpenAI unavailable (nothing debited) — or
 *     the proxy's own plain-language config error, which is surfaced
 *     as-is instead of being mislabelled as an OpenAI outage.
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
 * Trial credits: new accounts get $5 once (see /api/credits/trial).
 * On insufficient balance the caller keeps the draft, does not
 * sign the user out, does not call OpenAI, and opens the pay page; the
 * person re-sends the same draft by hand after topping up.
 */

import {
  formatUsd,
  mergeCitations,
  takeSseEvents,
  type ChatMessage,
  type Citation,
  type Provider,
  type ToolCall,
  type ToolDefinition,
  type Usage,
} from "./router";

/** The hosted chat proxy (JSON, kept for balance-era callers). */
export const HOSTED_CHAT_PATH = "/api/credits/chat";
/** The hosted streaming chat route (SSE). */
export const HOSTED_CHAT_STREAM_PATH = "/api/credits/chat/stream";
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

export function hostedStreamUrl(baseUrl: string): string {
  return `${hostedRoot(baseUrl)}${HOSTED_CHAT_STREAM_PATH}`;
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
  if (status === 503) {
    // The proxy's 503s are plain-language config errors ("Web search
    // isn't set up yet…") — surface them as-is instead of mislabelling
    // a config outage as an OpenAI outage.
    try {
      const parsed = JSON.parse(body) as { error?: unknown };
      if (typeof parsed.error === "string" && parsed.error.trim()) return parsed.error.trim().slice(0, 280);
    } catch {
      // Not JSON — fall through to the generic outage line.
    }
    return "OpenAI is unavailable right now. Your credits were not charged. Try again in a moment.";
  }
  if (status === 429) return "The hosted chat rate limit was hit. Wait a moment and try again.";
  if (trimmed) return `The hosted chat proxy returned ${status}: ${trimmed}`;
  return `The hosted chat proxy returned ${status}.`;
}

export interface HostedCompleterResult {
  content: string;
  toolCalls: ToolCall[];
  usage?: Usage;
  /** What this reply cost, in cents, from the stream's done event. */
  costCents?: number;
  /** Remaining balance in cents, from the stream's done event. */
  balanceCents?: number;
  aborted?: boolean;
  citations?: Citation[];
  /** What the reply's searches cost, in cents, when search was on. */
  searchCents?: number;
  /** Metered search counts for the reply, when search was on. */
  search?: HostedSearchUsage;
}

export interface HostedSearchUsage {
  webCalls: number;
  xPosts: number;
  xProfiles: number;
}

export type HostedStreamEvent =
  | { type: "delta"; text: string }
  | { type: "tool_calls"; calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>; costCents?: number; searchCents?: number; balanceCents?: number; search?: HostedSearchUsage }
  | { type: "citations"; provider: string; citations: Citation[] }
  | { type: "done"; usage?: Usage; costCents?: number; balanceCents?: number; searchCents?: number; search?: HostedSearchUsage }
  | { type: "error"; message: string };

function usageFromStream(value: unknown): Usage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const usage = value as Record<string, unknown>;
  const input = typeof usage.inputTokens === "number"
    ? usage.inputTokens
    : typeof usage.input_tokens === "number"
      ? usage.input_tokens
      : null;
  const output = typeof usage.outputTokens === "number"
    ? usage.outputTokens
    : typeof usage.output_tokens === "number"
      ? usage.output_tokens
      : null;
  if (input == null && output == null) return undefined;
  return { promptTokens: input ?? 0, completionTokens: output ?? 0 };
}

function centsFrom(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

function argumentsObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === "string" && value.trim()) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

function searchUsageFromStream(value: unknown): HostedSearchUsage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const search = value as Record<string, unknown>;
  const num = (input: unknown): number | null =>
    typeof input === "number" && Number.isFinite(input) && input >= 0 ? Math.trunc(input) : null;
  const webCalls = num(search.webCalls);
  const xPosts = num(search.xPosts);
  const xProfiles = num(search.xProfiles);
  if (webCalls == null || xPosts == null || xProfiles == null) return undefined;
  return { webCalls, xPosts, xProfiles };
}

/** Citations from a `citations` event: http(s) URLs only, deduped — a
 *  server can never hand the app a fake or javascript: source. */
function citationsFromStream(value: unknown): Citation[] {
  if (!Array.isArray(value)) return [];
  const citations: Citation[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const citation = entry as Record<string, unknown>;
    if (typeof citation.url !== "string") continue;
    let url: string;
    try {
      const parsed = new URL(citation.url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
      url = parsed.toString();
    } catch {
      continue;
    }
    if (citations.some((c) => c.url === url)) continue;
    citations.push({ url, title: typeof citation.title === "string" ? citation.title : "" });
  }
  return citations;
}

/** Parse one SSE event from the hosted stream. Returns null for anything unrecognised. */
export function parseHostedStreamEvent(raw: string): HostedStreamEvent | null {
  const data = raw
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("\n");
  if (!data || data === "[DONE]") return null;
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(data) as Record<string, unknown>;
  } catch {
    return null;
  }
  const type = typeof json.type === "string" ? json.type : "";
  if (type === "delta") {
    return { type: "delta", text: typeof json.text === "string" ? json.text : "" };
  }
  if (type === "citations") {
    return {
      type: "citations",
      provider: typeof json.provider === "string" && json.provider ? json.provider : "OpenAI live search",
      citations: citationsFromStream(json.citations),
    };
  }
  if (type === "tool_calls") {
    const calls = Array.isArray(json.calls)
      ? json.calls.flatMap((entry) => {
          if (!entry || typeof entry !== "object") return [];
          const call = entry as Record<string, unknown>;
          const name = typeof call.name === "string" ? call.name.trim() : "";
          if (!name) return [];
          return [{
            id: typeof call.id === "string" && call.id ? call.id : `call_${name}`,
            name,
            arguments: argumentsObject(call.arguments),
          }];
        })
      : [];
    return {
      type: "tool_calls",
      calls,
      costCents: centsFrom(json.costCents),
      searchCents: centsFrom(json.searchCents),
      balanceCents: centsFrom(json.balanceCents),
      search: searchUsageFromStream(json.search),
    };
  }
  if (type === "done") {
    return {
      type: "done",
      usage: usageFromStream(json.usage),
      costCents: centsFrom(json.costCents),
      balanceCents: centsFrom(json.balanceCents),
      searchCents: centsFrom(json.searchCents),
      search: searchUsageFromStream(json.search),
    };
  }
  if (type === "error") {
    return {
      type: "error",
      message: typeof json.message === "string" && json.message.trim()
        ? json.message.trim().slice(0, 280)
        : "The hosted chat failed.",
    };
  }
  return null;
}

export interface HostedStreamResult {
  content: string;
  toolCalls: ToolCall[];
  usage?: Usage;
  costCents?: number;
  balanceCents?: number;
  aborted: boolean;
  citations: Citation[];
  searchCents?: number;
  search?: HostedSearchUsage;
}

/** Read the hosted SSE body. `onDelta` fires per text chunk, in order. */
export async function readHostedStream(
  stream: ReadableStream<Uint8Array>,
  options?: { signal?: AbortSignal; onDelta?: (text: string) => void },
): Promise<HostedStreamResult> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const signal = options?.signal;
  let buffer = "";
  let content = "";
  let toolCalls: ToolCall[] = [];
  let usage: Usage | undefined;
  let costCents: number | undefined;
  let balanceCents: number | undefined;
  let citations: Citation[] = [];
  let searchCents: number | undefined;
  let search: HostedSearchUsage | undefined;
  let done = false;
  let aborted = false;

  const apply = (event: HostedStreamEvent) => {
    if (event.type === "delta") {
      if (!event.text) return;
      content += event.text;
      options?.onDelta?.(event.text);
    } else if (event.type === "citations") {
      citations = mergeCitations(citations, event.citations);
    } else if (event.type === "tool_calls") {
      toolCalls = event.calls.map((call, index) => ({
        id: call.id || `call_${index}`,
        name: call.name,
        arguments: JSON.stringify(call.arguments),
      }));
      if (event.costCents != null) costCents = event.costCents;
      if (event.searchCents != null) searchCents = event.searchCents;
      if (event.balanceCents != null) balanceCents = event.balanceCents;
      if (event.search) search = event.search;
      done = true;
    } else if (event.type === "done") {
      if (event.usage) usage = event.usage;
      if (event.costCents != null) costCents = event.costCents;
      if (event.balanceCents != null) balanceCents = event.balanceCents;
      if (event.searchCents != null) searchCents = event.searchCents;
      if (event.search) search = event.search;
      done = true;
    } else if (event.type === "error") {
      throw new Error(event.message);
    }
  };

  try {
    while (!done) {
      if (signal?.aborted) {
        aborted = true;
        break;
      }
      const { value, done: streamDone } = await reader.read();
      if (signal?.aborted) {
        aborted = true;
        break;
      }
      if (streamDone) break;
      buffer += decoder.decode(value, { stream: true });
      const split = takeSseEvents(buffer);
      buffer = split.rest;
      for (const event of split.events) {
        if (signal?.aborted) {
          aborted = true;
          break;
        }
        const parsed = parseHostedStreamEvent(event);
        if (parsed) apply(parsed);
        if (done) break;
      }
    }
    if (!aborted && !done && buffer.trim()) {
      buffer += decoder.decode();
      const split = takeSseEvents(`${buffer}\n\n`);
      for (const event of split.events) {
        const parsed = parseHostedStreamEvent(event);
        if (parsed) apply(parsed);
        if (done) break;
      }
    }
    return { content, toolCalls: aborted ? [] : toolCalls, usage, costCents, balanceCents, aborted, citations, searchCents, search };
  } catch (error) {
    if ((error instanceof Error && error.name === "AbortError") || signal?.aborted) {
      return { content, toolCalls: [], usage, costCents, balanceCents, aborted: true, citations, searchCents, search };
    }
    throw error;
  } finally {
    if (signal?.aborted) reader.cancel().catch(() => undefined);
  }
}

export interface HostedToolResult {
  id: string;
  output: string;
  /** Original call name/arguments: the proxy replays the
   *  function_call item before its output (stateless Responses API). */
  name?: string;
  arguments?: string;
}

/**
 * Tool results for a continuation turn: the tool-role messages that
 * follow the last assistant message with tool calls. The wire format
 * carries them separately from `messages`.
 */
export function toolResultsFromMessages(messages: ChatMessage[]): HostedToolResult[] {
  let last = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
      last = index;
      break;
    }
  }
  if (last < 0) return [];
  const wanted = new Map(messages[last].toolCalls!.map((call) => [call.id, call]));
  const results: HostedToolResult[] = [];
  for (const message of messages.slice(last + 1)) {
    if (message.role !== "tool" || !message.toolCallId || !wanted.has(message.toolCallId)) continue;
    const call = wanted.get(message.toolCallId)!;
    results.push({
      id: message.toolCallId,
      output: message.content,
      name: call.name,
      arguments: typeof call.arguments === "string" ? call.arguments : JSON.stringify(call.arguments ?? {}),
    });
  }
  return results;
}

export interface HostedWireMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * The chat history as the stream route takes it. Tool-role messages
 * are left out — their outputs travel in `toolResults` instead.
 */
export function hostedChatMessages(messages: ChatMessage[]): HostedWireMessage[] {
  const out: HostedWireMessage[] = [];
  for (const message of messages) {
    if (message.role === "tool") continue;
    out.push({ role: message.role, content: message.content });
  }
  return out;
}

/**
 * The hosted mirror of responsesCompleter: same return shape, but the
 * request goes to the Polyagent proxy's SSE route with the session
 * token, and text streams in chunk by chunk like the BYO path.
 * Function tools are only the ones the caller passes in — hosted
 * turns send read-only Polypad and Google tools; anything
 * non-read-only is never offered to the model here. Live search is
 * requested with the same webSearch flag as the BYO path;
 * the proxy adds OpenAI's server-side search tools and meters them.
 */
export function hostedResponsesCompleter(input: {
  baseUrl: string;
  provider: Provider;
  model?: string;
  webSearch?: boolean;
  getSessionToken: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
}): (messages: ChatMessage[], tools: ToolDefinition[]) => Promise<HostedCompleterResult> {
  return async (messages, tools) => {
    const sessionToken = await input.getSessionToken();
    if (!sessionToken) throw new Error("Sign in to chat with hosted Poly credits, or add an xAI API key in Settings.");
    if (input.signal?.aborted) {
      return { content: "", toolCalls: [], aborted: true, citations: [] };
    }
    const model = (input.model ?? "").trim() || input.provider.defaultModel;
    const toolResults = toolResultsFromMessages(messages);
    const body: Record<string, unknown> = {
      messages: hostedChatMessages(messages),
      model,
    };
    if (toolResults.length > 0) body.toolResults = toolResults;
    if (input.webSearch) body.search = "web";
    if (tools.length > 0) {
      body.tools = tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
      }));
    }
    const fetchImpl = input.fetchImpl ?? fetch;
    let response: Response;
    try {
      response = await fetchImpl(hostedStreamUrl(input.baseUrl), {
        method: "POST",
        headers: {
          Authorization: `Bearer ${sessionToken}`,
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify(body),
        signal: input.signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        return { content: "", toolCalls: [], aborted: true, citations: [] };
      }
      throw error;
    }
    // HTTP errors arrive before the first event: 402 means the reserve
    // failed and nothing was charged.
    if (response.status === 402) throw new InsufficientBalanceError();
    if (!response.ok || !response.body) {
      const text = await response.text().catch(() => "");
      throw new Error(hostedErrorMessage(response.status, text));
    }
    const collected = await readHostedStream(response.body, { signal: input.signal, onDelta: input.onDelta });
    return {
      content: collected.content,
      toolCalls: collected.aborted ? [] : collected.toolCalls,
      usage: collected.usage,
      costCents: collected.costCents,
      balanceCents: collected.balanceCents,
      aborted: collected.aborted,
      citations: collected.citations,
      searchCents: collected.searchCents,
      search: collected.search,
    };
  };
}
