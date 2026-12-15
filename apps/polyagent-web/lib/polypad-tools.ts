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
import { buildQuoteCard, type BrokerCard, type QuoteSafetyInput } from "./broker-cards.ts";
import { buildInfoCard } from "./broker-external-cards.ts";
import { protectionsLineFromResult, safetyFromFundVerdict } from "./broker-directory.ts";

export const POLYPAD_MCP_URL = "https://polypad.family/api/mcp";

/** Largest tool result returned to the caller, in characters. */
export const MAX_POLYPAD_RESULT_CHARS = 24_000;

// Credential-shaped argument names. Deliberately NOT a bare /token/:
// polypad_quote_swap takes tokenIn/tokenOut and polypad_get_token /
// polypad_token_protections take `token` (a symbol or address) — a
// bare match refused every quote and token lookup from hosted chat
// (found Dec 14, 2026 wiring Phase 2 safety). Wallet/access tokens
// still match via the token$ suffix.
const KEY_LIKE = /key$|secret|password|passwd|mnemonic|seed|private|token$/i;

function isKeyLikeName(key: string): boolean {
  // Bare `token` is a symbol/address argument (get_token,
  // token_protections), not a credential.
  if (key.toLowerCase() === "token") return false;
  return KEY_LIKE.test(key);
}
const HEX_KEY = /^(0x)?[0-9a-fA-F]{64}$/;

function hasKeyMaterial(value: unknown): boolean {
  if (typeof value === "string") return HEX_KEY.test(value.trim());
  if (Array.isArray(value)) return value.some((item) => hasKeyMaterial(item));
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).some(([key, inner]) => {
      if (isKeyLikeName(key) && typeof inner === "string" && inner.trim().length > 0) return true;
      return hasKeyMaterial(inner);
    });
  }
  return false;
}

/** Plain-language refusal for a tool the hosted path will not run. */
export function polypadToolRefusal(tool: string): string {
  if (isApprovalClassPolypadTool(tool)) {
    return `That action moves money, so it runs as a broker card, not a tool call: send 'Pay <agent> $<amount>', 'Hire <agent> $<amount> to <job>', 'Buy 1 share of the Polyfund', or say the transaction in plain words ('Buy 0.01 ETH of POLYDASH', 'Stake 100 in Polydash Staking', 'Launch a token') — or tap 'All transactions' — then check the form, approve the card, and sign in your wallet. It never runs from a model tool call.`;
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

const MAJOR_TOKENS = new Set(["ETH", "WETH", "USDG", "USDC", "USDT"]);

/**
 * Which side of a swap the safety checks run on: the non-major token
 * (the one that could be a scam), preferring the token being bought.
 * ETH -> USDG checks USDG; POLYDASH -> ETH checks POLYDASH.
 */
export function quoteSafetyTarget(resultText: string): { token: string; amountEth: string } | null {
  const start = resultText.indexOf("{");
  const end = resultText.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(resultText.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const side = (value: unknown) => {
    const item = value as { symbol?: unknown; address?: unknown } | undefined;
    return {
      symbol: typeof item?.symbol === "string" ? item.symbol : "",
      address: typeof item?.address === "string" ? item.address : "",
    };
  };
  const tokenIn = side(payload.tokenIn);
  const tokenOut = side(payload.tokenOut);
  const zero = "0x0000000000000000000000000000000000000000";
  const usable = (t: { symbol: string; address: string }) =>
    t.address && t.address.toLowerCase() !== zero ? t.address : t.symbol && t.symbol !== "ETH" ? t.symbol : "";
  const outRef = usable(tokenOut);
  const inRef = usable(tokenIn);
  const checkOut = outRef && (!MAJOR_TOKENS.has(tokenOut.symbol.toUpperCase()) || !inRef || MAJOR_TOKENS.has(tokenIn.symbol.toUpperCase()));
  const token = checkOut ? outRef : inRef || outRef;
  if (!token) return null;
  // Size the simulated buy like the real one when ETH is going in
  // (the verdict caps at 25 ETH); otherwise its 0.01 ETH reference.
  let amountEth = "0.01";
  const display = typeof payload.amountInDisplay === "string" ? payload.amountInDisplay : "";
  const ethIn = /^([0-9]+(?:\.[0-9]+)?)\s*ETH$/i.exec(display.trim());
  if (ethIn && Number(ethIn[1]) > 0 && Number(ethIn[1]) <= 25) amountEth = ethIn[1];
  return { token, amountEth };
}

/**
 * Safety verdict for a quote card (§5): polypad_fund_buy_verdict
 * (simulated buy-sell, liquidity, protections) mapped honestly for
 * swaps, plus polypad_token_protections when the token is a launch.
 * Both are read-only. Any failure is "unknown" — the card then
 * cannot be approved (fail closed), never silently passes.
 */
export async function quoteSafety(
  resultText: string,
  fetchImpl: typeof fetch = fetch,
): Promise<QuoteSafetyInput> {
  const unknown: QuoteSafetyInput = {
    verdict: "unknown",
    reason: "Couldn't run the safety check for this token — try again in a minute. Nothing was sent.",
    checkedToken: null,
    protections: null,
  };
  const target = quoteSafetyTarget(resultText);
  if (!target) return unknown;
  const [verdict, protections] = await Promise.allSettled([
    executePolypadTool(
      "polypad_fund_buy_verdict",
      { token: target.token, amountEth: target.amountEth },
      fetchImpl,
    ),
    executePolypadTool("polypad_token_protections", { token: target.token }, fetchImpl),
  ]);
  if (verdict.status !== "fulfilled") return unknown;
  const safety = safetyFromFundVerdict(verdict.value.text);
  if (protections.status === "fulfilled") {
    safety.protections = protectionsLineFromResult(protections.value.text) ?? safety.protections;
  }
  return safety;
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
    // Quote cards carry the live safety verdict (Phase 2): the card
    // is built after the checks so its 60s expiry starts fresh.
    const card =
      parsed.tool === "polypad_quote_swap"
        ? buildQuoteCard(text, Date.now(), process.env, await quoteSafety(text, fetchImpl))
        : buildInfoCard(parsed.tool, text);
    return { ok: true, tool: parsed.tool, result: text, summary, card };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Polypad did not answer.";
    return { ok: false, error: message, status: 502 };
  }
}
