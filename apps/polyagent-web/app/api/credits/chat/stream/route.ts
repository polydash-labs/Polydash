import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, readJson, requireSession } from "@/lib/credits/http";
import { runHostedChatStream } from "@/lib/credits/hosted";

export const runtime = "nodejs";

// Sol/Astra reasoning turns can sit silent for tens of seconds before
// the first token, and tool rounds extend a turn further — the
// platform default would kill the function mid-turn. 120 s gives
// multi-round turns room; the proxy's own 45 s silence watchdog
// (lib/credits/hosted.ts) still ends a stalled turn first with an
// error event. Team polydash is on the Pro plan, which allows up to
// 300 s; drop this to 60 if the plan ever changes.
export const maxDuration = 120;

export function OPTIONS() {
  return emptyCors();
}

/**
 * Hosted model proxy (streaming): POST /api/credits/chat/stream.
 *
 * Same auth and reserve-then-settle as POST /api/credits/chat, but the
 * reply streams as server-sent events:
 *
 *   {"type":"delta","text":"..."}            text chunks, in order
 *   {"type":"thinking"}                       heartbeat while the first
 *                                             event is still pending — the
 *                                             model is reasoning, not stuck
 *   {"type":"tool_calls","calls":[...]}      final event when the model wants tools;
 *                                             the client runs them, then POSTs a
 *                                             follow-up with {toolResults}
 *   {"type":"citations","provider":"OpenAI live search","citations":[{url,title}...]}
 *                                             sources OpenAI cited, before the final event
 *   {"type":"done","usage":{...},"costCents":N,"balanceCents":N}
 *                                             final event on a plain completion
 *   {"type":"error","message":"..."}         mid-stream failure; nothing charged
 *
 * A search turn carries `search: "web" | "x" | "both"` in the request
 * body; the proxy adds OpenAI's server-side web_search tool
 * and meters them from the reported usage details (see
 * lib/credits/hosted.ts). Search is off until the per-unit search
 * prices are configured — an unpriced search request 503s with a
 * plain-language "not set up yet" message and never calls OpenAI.
 *
 * HTTP errors before the first event keep the JSON route's semantics:
 * 401 unauthenticated, 402 insufficient balance, 503 not configured.
 * The JSON route stays unchanged for desktop/mobile compat.
 * The request may carry `messages` (a list of {role, content}) or the
 * Responses-style `input` the JSON route speaks (string or item array);
 * `messages` wins when both are present. Camera/photo input rides as
 * an input_image part (inline JPEG/PNG/WebP data URL, validated in
 * lib/credits/hosted.ts) and the vision model reads it in the reply;
 * the image is never stored server-side.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = await readJson(request);
    const result = await runHostedChatStream(store, process.env, session.userId, {
      messages: body.messages,
      input: body.input,
      model: typeof body.model === "string" ? body.model : undefined,
      search: body.search,
      tools: body.tools,
      toolResults: body.toolResults,
      maxOutputTokens: typeof body.maxOutputTokens === "number" ? body.maxOutputTokens : undefined,
      requestId: typeof body.requestId === "string" ? body.requestId : undefined,
      reasoning: body.reasoning,
    }, fetch, Date.now(), request.signal);
    if (!result.ok) return cors(json(result.body, result.status));
    return cors(new Response(result.stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
        // Never let a proxy buffer the stream: first words must reach
        // the screen the moment the model emits them.
        "x-accel-buffering": "no",
      },
    }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
