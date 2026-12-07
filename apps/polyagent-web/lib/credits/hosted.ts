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

/**
 * Models the hosted proxy may serve, from
 * POLYAGENT_CREDITS_ALLOWED_MODELS (comma-separated). Default: grok-4.7
 * only. The default model is grok-4.7 when it is on the list.
 */
export function allowedModels(env: Env): { models: string[]; default: string } {
  const listed = (env.POLYAGENT_CREDITS_ALLOWED_MODELS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const models = listed.length > 0 ? [...new Set(listed)] : [DEFAULT_MODEL];
  return { models, default: models.includes(DEFAULT_MODEL) ? DEFAULT_MODEL : models[0] };
}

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

// --- Streaming hosted chat (POST /api/credits/chat/stream) ---
//
// Same reserve-then-settle as runHostedChat, but the xAI Responses API is
// called with stream:true and its SSE events are translated into the
// shared stream contract:
//
//   {"type":"delta","text":"..."}            text chunks, in order
//   {"type":"tool_calls","calls":[...]}      final event when the model wants tools
//   {"type":"done","usage":{...},"costCents":N,"balanceCents":N}
//                                             final event on a plain completion
//   {"type":"error","message":"..."}         mid-stream failure; nothing charged
//
// Errors before the first event keep the JSON route's semantics (400 bad
// model / 402 reserve failed / 503 not configured) as plain HTTP errors.
// The reserve is released on any mid-stream error or abort, and settled
// on done / tool_calls from the usage in response.completed.

export interface StreamChatMessage {
  role: string;
  content: string;
}

export interface StreamToolResult {
  id: string;
  output: unknown;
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
    if (typeof role !== "string" || typeof content !== "string") return null;
    messages.push({ role, content });
  }
  return messages;
}

/** Convert an xAI Responses-style `input` (string, or an array of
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
      const parts: string[] = [];
      for (const part of content) {
        if (!part || typeof part !== "object") continue;
        const { type, text } = part as Record<string, unknown>;
        if (type === "input_text" && typeof text === "string") parts.push(text);
        if (type === "input_image") hasImage = true;
      }
      if (parts.length > 0) messages.push({ role, content: parts.join("\n") });
    }
  }
  return { messages: messages.length > 0 ? messages : null, hasImage };
}

function parseToolResults(value: unknown): StreamToolResult[] {
  if (!Array.isArray(value)) return [];
  const results: StreamToolResult[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const { id, output } = item as Record<string, unknown>;
    if (typeof id !== "string" || id === "") continue;
    results.push({ id, output: output ?? "" });
  }
  return results;
}

/** OpenAI function-style tool defs supplied by the client, mapped to the
 *  Responses API's function-tool shape. Invalid entries are dropped. */
function parseTools(value: unknown): Array<{ type: "function"; name: string; description?: string; parameters?: unknown }> {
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

export async function runHostedChatStream(
  store: AccountStore,
  env: Env,
  userId: string,
  body: { messages?: unknown; input?: unknown; model?: string; tools?: unknown; toolResults?: unknown; maxOutputTokens?: number; requestId?: string },
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
  signal?: AbortSignal,
): Promise<StreamResult> {
  const apiKey = env.POLYAGENT_XAI_API_KEY;
  if (!apiKey) {
    return { ok: false, status: 503, body: { error: "Hosted chat is not configured. Set POLYAGENT_XAI_API_KEY." } };
  }
  const pricing = hostedPricing(env);
  if (pricing.inputUsdPerMillion <= 0 || pricing.outputUsdPerMillion <= 0) {
    return { ok: false, status: 503, body: { error: "Hosted chat pricing is not configured. Set POLYAGENT_CREDITS_INPUT_USD_PER_MILLION and POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION." } };
  }
  // Prefer an explicit `messages` list; fall back to the Responses-style
  // `input` the JSON route (and the mobile app) already speak, so a client
  // never has to send both shapes.
  let messages = parseMessages(body.messages);
  if (!messages) {
    const converted = messagesFromInput(body.input);
    if (converted.hasImage) {
      return { ok: false, status: 400, body: { error: "Image messages are not supported on the streaming route yet — send them to POST /api/credits/chat." } };
    }
    messages = converted.messages;
  }
  if (!messages) {
    return { ok: false, status: 400, body: { error: "Send messages as a list of {role, content}, or a prompt as input." } };
  }
  const inputText = JSON.stringify(messages);
  if (inputText.length > 200_000) {
    return { ok: false, status: 400, body: { error: "Send messages totalling at most 200,000 characters." } };
  }
  const { models, default: defaultModel } = allowedModels(env);
  const model = body.model ?? defaultModel;
  if (!models.includes(model)) {
    return { ok: false, status: 400, body: { error: `Model ${model} is not available for hosted chat. Pick one of: ${models.join(", ")}.` } };
  }
  const maxOutputTokens = Math.min(
    Math.max(1, Number(body.maxOutputTokens) || pricing.maxOutputTokens),
    pricing.maxOutputTokens,
  );
  const requestId = typeof body.requestId === "string" && body.requestId.length >= 8 && body.requestId.length <= 128
    ? body.requestId
    : `req_${userId}_${now}_${Math.random().toString(36).slice(2, 10)}`;
  const started = tryStartHosted(userId, requestId, now, pricing.perMinuteCap);
  if (!started.ok) return { ok: false, status: 429, body: { error: started.reason } };

  const input: unknown[] = messages.map((m) => ({ role: m.role, content: m.content }));
  for (const result of parseToolResults(body.toolResults)) {
    input.push({
      type: "function_call_output",
      call_id: result.id,
      output: typeof result.output === "string" ? result.output : JSON.stringify(result.output),
    });
  }
  const tools = parseTools(body.tools);
  const reserveCents = reserveCentsFor(JSON.stringify(input), maxOutputTokens, pricing);
  const reserved = await store.reserveCredits(userId, requestId, reserveCents, now);
  if (!reserved.ok) {
    finishHosted(userId);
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
        model,
        input,
        max_output_tokens: maxOutputTokens,
        stream: true,
        ...(tools.length > 0 ? { tools } : {}),
      }),
      signal,
    });
  } catch (err) {
    await store.releaseReserve(userId, requestId, reserveCents, now);
    finishHosted(userId);
    if (signal?.aborted) return { ok: false, status: 499, body: { error: "The hosted reply was cancelled. Your credits were not spent." } };
    void err;
    return { ok: false, status: 502, body: { error: "Could not reach xAI. Your credits were not spent." } };
  }
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    await store.releaseReserve(userId, requestId, reserveCents, now);
    finishHosted(userId);
    const message = typeof payload.error === "object" && payload.error !== null && "message" in payload.error
      ? String((payload.error as { message: unknown }).message)
      : `xAI returned ${response.status}.`;
    return { ok: false, status: response.status === 402 || response.status === 429 ? 502 : response.status, body: { error: `Hosted chat is unavailable: ${message} Your credits were not spent.` } };
  }
  if (!response.body) {
    await store.releaseReserve(userId, requestId, reserveCents, now);
    finishHosted(userId);
    return { ok: false, status: 502, body: { error: "xAI returned no reply stream. Your credits were not spent." } };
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
      const releaseOnce = async () => {
        if (closed) return;
        closed = true;
        await store.releaseReserve(userId, requestId, reserveCents, now);
      };
      const fail = async (message: string) => {
        if (finished) return;
        finished = true;
        await releaseOnce();
        try { controller.enqueue(sseEncode({ type: "error", message })); } catch { /* consumer gone */ }
        try { controller.close(); } catch { /* already closed */ }
      };
      const abort = async () => {
        if (finished) return;
        finished = true;
        await releaseOnce();
        try { reader.cancel(); } catch { /* already closed */ }
        try { controller.close(); } catch { /* already closed */ }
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
              const type = event.type;
              if (type === "response.output_text.delta" && typeof event.delta === "string") {
                controller.enqueue(sseEncode({ type: "delta", text: event.delta }));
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
                if (item?.type === "function_call" && typeof item.id === "string") {
                  const call = calls.get(item.id) ?? { callId: typeof item.call_id === "string" ? item.call_id : item.id, name: "", arguments: "" };
                  if (typeof item.name === "string") call.name = item.name;
                  if (typeof event.arguments === "string") call.arguments = event.arguments;
                  if (typeof item.arguments === "string") call.arguments = item.arguments;
                  calls.set(item.id, call);
                }
              } else if (type === "response.failed" || type === "response.incomplete") {
                const resp = event.response as Record<string, unknown> | undefined;
                const errObj = resp?.error as Record<string, unknown> | undefined;
                await fail(`The hosted reply failed${typeof errObj?.message === "string" ? `: ${errObj.message}` : ""}. Your credits were not spent.`);
                return;
              } else if (type === "response.completed") {
                const resp = event.response as Record<string, unknown> | undefined;
                const usage = resp?.usage as { input_tokens?: number; output_tokens?: number } | undefined;
                if (!usage || typeof usage.input_tokens !== "number" || typeof usage.output_tokens !== "number") {
                  await fail("xAI did not report usage for this reply, so nothing was charged. Try again.");
                  return;
                }
                const actualCents = Math.min(
                  costCents(usage.input_tokens, usage.output_tokens, pricing.inputUsdPerMillion, pricing.outputUsdPerMillion, pricing.markupBps),
                  reserveCents,
                );
                const settled = await store.settleCredits(userId, requestId, actualCents, reserveCents, now);
                closed = true; // settled — do not release afterwards
                finished = true;
                if (calls.size > 0) {
                  controller.enqueue(sseEncode({
                    type: "tool_calls",
                    calls: [...calls.values()].map((call) => {
                      let args: Record<string, unknown> = {};
                      try { args = JSON.parse(call.arguments || "{}") as Record<string, unknown>; } catch { args = {}; }
                      return { id: call.callId, name: call.name, arguments: args };
                    }),
                  }));
                } else {
                  controller.enqueue(sseEncode({
                    type: "done",
                    usage: { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens },
                    costCents: actualCents,
                    balanceCents: settled.balanceAfterCents,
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
