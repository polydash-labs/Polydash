/**
 * Polypad read-only tools, server side.
 *
 * POST /api/polypad/tools executes ONE read-only Polypad MCP call for a
 * signed-in hosted chat turn. It is the web mirror of the desktop's
 * hosted path, where the desktop executes the same read-only tools
 * locally and posts the results back: the browser cannot be trusted
 * with a Polypad API key (and public reads need none), so the server
 * makes the MCP call and returns only the text.
 *
 * Safety, by construction:
 * - The tool name must be in POLYPAD_HOSTED_READONLY_TOOL_NAMES (the
 *   catalogue's read-only set). Anything else — including every
 *   prepare_*, pay, stake, claim, and escrow-create tool — is refused
 *   with a plain message, before any call is made. An approval-class
 *   request gets a different message: hosted chat only drafts it.
 * - Arguments are validated as a plain object and refused when any key
 *   looks like key material (key/secret/token/password/mnemonic/seed/
 *   private) or any string value looks like a 64-hex private key —
 *   the same refusal the desktop applies before any tool call. No
 *   credential ever reaches the Polypad server from here.
 * - The Polypad call is one JSON-RPC tools/call over HTTPS, 30s
 *   timeout, no API key (public reads). The result text is clipped to
 *   24,000 chars, the same clip the desktop applies. Nothing is
 *   stored or logged.
 *
 * The route (app/api/polypad/tools/route.ts) requires a Polyagent
 * session first, so an anonymous caller cannot use this server as a
 * free MCP proxy.
 */
import {
  POLYPAD_HOSTED_READONLY_TOOL_NAMES,
  isApprovalClassPolypadTool,
  summarizePolypadResult,
} from "./polypad-actions.ts";
import { buildQuoteCard, type BrokerCard } from "./broker-cards.ts";

export const POLYPAD_MCP_URL = "https://polypad.family/api/mcp";

/** Largest tool result returned to the caller, in characters. */
export const MAX_POLYPAD_RESULT_CHARS = 24_000;

const KEY_LIKE = /key|secret|token|password|mnemonic|seed|private/i;
const HEX_KEY = /^(0x)?[0-9a-fA-F]{64}$/;

function hasKeyMaterial(value: unknown): boolean {
  if (typeof value === "string") return HEX_KEY.test(value.trim());
  if (Array.isArray(value)) return value.some((item) => hasKeyMaterial(item));
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).some(([key, inner]) => {
      if (KEY_LIKE.test(key) && typeof inner === "string" && inner.trim().length > 0) return true;
      return hasKeyMaterial(inner);
    });
  }
  return false;
}

/** Plain-language refusal for a tool the hosted path will not run. */
export function polypadToolRefusal(tool: string): string {
  if (isApprovalClassPolypadTool(tool)) {
    return `That action moves money, so hosted chat only drafts it — ask in chat and the draft shows the exact amount and fee, then approve it on desktop with your wallet. It never runs from here.`;
  }
  return `Unknown Polypad tool ${tool || "(missing)"}. Hosted chat only runs read-only Polypad tools: ${[...POLYPAD_HOSTED_READONLY_TOOL_NAMES].join(", ")}.`;
}

export interface PolypadToolCall {
  tool: string;
  arguments: Record<string, unknown>;
}

function parseToolCall(body: unknown): PolypadToolCall | { error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Send { tool, arguments }." };
  }
  const input = body as Record<string, unknown>;
  const tool = typeof input.tool === "string" ? input.tool.trim() : "";
  if (!tool) return { error: "Send the tool name as { tool }." };
  if (!POLYPAD_HOSTED_READONLY_TOOL_NAMES.has(tool)) {
    return { error: polypadToolRefusal(tool) };
  }
  const args = input.arguments;
  if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) {
    return { error: "Send arguments as an object." };
  }
  const safeArgs = (args ?? {}) as Record<string, unknown>;
  if (hasKeyMaterial(safeArgs)) {
    return { error: "That call looks like it carries a key or secret. Never send keys to Polypad — give a wallet address instead." };
  }
  return { tool, arguments: safeArgs };
}

function mcpText(result: unknown): string {
  if (!result || typeof result !== "object") return "";
  const content = (result as Record<string, unknown>).content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part && typeof part === "object" ? (part as Record<string, unknown>).text : ""))
    .filter((part): part is string => typeof part === "string")
    .join("\n");
}

/**
 * One read-only Polypad tool call. Returns the clipped result text plus
 * the plain-language summary (amount, fee, Verified status, fund value
 * per share, job id, balances) when the result carries recognisable
 * numbers — the same summary the desktop appends. Throws a plain
 * Error on any failure; the caller maps it to a status.
 */
export async function executePolypadTool(
  tool: string,
  args: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<{ text: string; summary: string | null }> {
  const response = await fetchImpl(POLYPAD_MCP_URL, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    signal: AbortSignal.timeout(30_000),
  });
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !payload) {
    throw new Error(`Polypad did not answer (${response.status}). Try again in a moment.`);
  }
  if (payload.error && typeof payload.error === "object") {
    const message = (payload.error as { message?: unknown }).message;
    throw new Error(typeof message === "string" && message ? `Polypad refused the call: ${message}` : "Polypad refused the call.");
  }
  const result = payload.result as Record<string, unknown> | undefined;
  const text = mcpText(result);
  if (!text.trim()) throw new Error("Polypad returned no result for that call.");
  if (result?.isError === true) {
    // A tool-level error (e.g. get_fund "Polyfund" not found) is a
    // result the model can recover from — list funds, try the symbol
    // — not a transport failure. Return the text (clipped) so the
    // follow-up turn sees it; throwing here made every miss a 502
    // and the model retried the same call (Dec 13, 2026 live).
    const clippedError = text.length > MAX_POLYPAD_RESULT_CHARS ? text.slice(0, MAX_POLYPAD_RESULT_CHARS) : text;
    return { text: clippedError, summary: null };
  }
  const clipped = text.length > MAX_POLYPAD_RESULT_CHARS ? text.slice(0, MAX_POLYPAD_RESULT_CHARS) : text;
  return { text: clipped, summary: summarizePolypadResult(tool, clipped) };
}

/** Validate the request body and run the call. Returns { ok, ... } or { error, status }. */
export async function handlePolypadToolBody(
  body: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; tool: string; result: string; summary: string | null; card: BrokerCard | null } | { ok: false; error: string; status: number }> {
  const parsed = parseToolCall(body);
  if ("error" in parsed) return { ok: false, error: parsed.error, status: 400 };
  try {
    const { text, summary } = await executePolypadTool(parsed.tool, parsed.arguments, fetchImpl);
    const card = parsed.tool === "polypad_quote_swap" ? buildQuoteCard(text) : null;
    return { ok: true, tool: parsed.tool, result: text, summary, card };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Polypad did not answer.";
    return { ok: false, error: message, status: 502 };
  }
}
