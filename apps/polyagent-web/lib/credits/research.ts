/**
 * Hosted research mode.
 *
 * A research turn is a hosted chat turn with the web search on and the
 * read-only Polypad tools offered — the same pieces /chat already wires
 * together, named as one mode so routines can run it unattended too:
 *
 * - Web search: the proxy adds OpenAI's server-side `web_search` tool
 *   (lib/credits/hosted.ts). Billed per search on top of the reply,
 *   inside the same reserve-then-settle metering as a plain chat turn.
 * - Read-only tools: the model's function calls are executed by the
 *   caller-supplied executor, which must only ever run read-only tools
 *   (the Polypad executor, lib/polypad-tools.ts, refuses anything else
 *   before any call is made). An approval-class request is never
 *   executed here — the model drafts it, exactly as hosted chat does.
 * - Up to RESEARCH_MAX_TOOL_ROUNDS rounds: each round is one
 *   runHostedChat call, reserve-then-settled on its own, so the total
 *   cost is the sum of the rounds and no round can spend more than it
 *   reserved. Tool results are free reads; only the chat replies cost
 *   Poly credits.
 *
 * The mode is explicit: a turn is research only when the caller asks
 * for it (the /chat Research toggle, or a routine with research on).
 * Nothing in here decides on its own to search or to call tools.
 */
import { runHostedChat, type HostedFunctionCall } from "./hosted.ts";
import { POLYPAD_READONLY_TOOL_DEFS } from "../polypad-actions.ts";
import type { AccountStore } from "../account-store.ts";

/** Max model → tools → model rounds in one research turn. */
export const RESEARCH_MAX_TOOL_ROUNDS = 3;

/** The read-only tool defs a research turn offers the model. */
export function researchToolDefs(): typeof POLYPAD_READONLY_TOOL_DEFS {
  return POLYPAD_READONLY_TOOL_DEFS;
}

export type ResearchMode = "chat" | "research";

/** The client's `mode` field: "research" or anything else means chat. */
export function parseResearchMode(value: unknown): ResearchMode {
  return value === "research" ? "research" : "chat";
}

/**
 * Instructions prepended to a research turn's prompt. They tell the
 * model how to use the search and tools it has — check current facts
 * against the search, cite the sources it used, and say plainly when
 * something could not be verified — and restate the hard rule: never
 * take an approval-class action, only draft one for the user.
 */
export function researchSystemPrompt(): string {
  return [
    "You are researching, not chatting. Use web search for anything current or factual, and use the read-only Polypad tools to look up funds, tokens, agents, and the paid-jobs board when the question touches them.",
    "Cite the sources you used as links at the end, under Sources — only sources the search actually returned, never invented ones. If a fact could not be verified, say so instead of guessing.",
    "Keep the answer structured: the finding first, then the detail, then the sources.",
    "Never spend, sign, post, or send anything yourself. If the request needs an approval-class action, draft it instead — the exact amount, fee, and total — for the user to approve.",
  ].join("\n");
}

export type ResearchToolExecutor = (
  call: HostedFunctionCall,
) => Promise<{ output: string }>;

/** The raw Responses items a follow-up round must echo back: the
 *  function calls the model made, so the provider can match each
 *  function_call_output to its call. */
export function researchFollowUpInput(
  priorInput: unknown,
  calls: HostedFunctionCall[],
): unknown[] {
  const base: unknown[] = Array.isArray(priorInput)
    ? [...priorInput]
    : typeof priorInput === "string"
      ? [{ role: "user", content: priorInput }]
      : [];
  return [
    ...base,
    ...calls.map((call) => ({
      type: "function_call",
      call_id: call.id,
      name: call.name,
      arguments: JSON.stringify(call.arguments),
    })),
  ];
}

export interface ResearchTurnResult {
  ok: boolean;
  status: number;
  /** The final reply text (plus a plain note when the tool rounds ran out). */
  text: string;
  /** Total Poly credits across all rounds, in cents. */
  costCents: number;
  balanceAfterCents: number | null;
  /** Sources OpenAI cited, across rounds. */
  citations: Array<{ url: string; title: string }>;
  /** Total web searches across rounds. */
  webCalls: number;
  /** How many read-only tool calls ran. */
  toolCallsMade: number;
  /** Error text when ok is false (same wording as the hosted proxy). */
  error?: string;
}

function parseCalls(body: Record<string, unknown>): HostedFunctionCall[] {
  if (!Array.isArray(body.toolCalls)) return [];
  return (body.toolCalls as unknown[]).filter(
    (call): call is HostedFunctionCall =>
      !!call && typeof call === "object"
      && typeof (call as HostedFunctionCall).id === "string"
      && typeof (call as HostedFunctionCall).name === "string"
      && !Array.isArray((call as HostedFunctionCall).arguments)
      && typeof (call as HostedFunctionCall).arguments === "object"
      && (call as HostedFunctionCall).arguments !== null,
  );
}

/**
 * Run one research turn: prompt → (search + read-only tools, up to 3
 * rounds) → final text. Each round goes through runHostedChat, so each
 * round reserves and settles on its own and a 402/503 from a round
 * surfaces with the same meaning as in chat: a first-round 402 means
 * no balance (nothing ran), a later-round 402 means the balance ran
 * out mid-research after earlier rounds already settled.
 */
export async function runHostedResearchTurn(
  store: AccountStore,
  env: Record<string, string | undefined>,
  userId: string,
  input: {
    prompt: string;
    requestIdBase: string;
    toolExecutor: ResearchToolExecutor;
  },
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<ResearchTurnResult> {
  const prompt = `${researchSystemPrompt()}\n\n${input.prompt}`;
  let priorInput: unknown = prompt;
  let pendingToolResults: Array<{ id: string; output: string }> | undefined;
  let text = "";
  let costCents = 0;
  let balanceAfterCents: number | null = null;
  const citations: Array<{ url: string; title: string }> = [];
  let webCalls = 0;
  let toolCallsMade = 0;

  for (let round = 0; round < RESEARCH_MAX_TOOL_ROUNDS; round += 1) {
    const result = await runHostedChat(
      store,
      env,
      userId,
      {
        input: priorInput,
        search: "web",
        // Research is the deep mode: medium reasoning effort, where
        // ordinary chat runs "none" for speed (see reasoningEffortFor).
        reasoning: "medium",
        tools: researchToolDefs(),
        ...(pendingToolResults ? { toolResults: pendingToolResults } : {}),
        requestId: `${input.requestIdBase}_r${round}`,
      },
      fetchImpl,
      now,
    );
    pendingToolResults = undefined;
    if (!result.ok) {
      const error = typeof result.body.error === "string" ? result.body.error : "The hosted reply failed.";
      // A later round failing after earlier rounds settled is still a
      // failure of this turn — but the earlier cost stands, so report
      // it rather than pretending nothing was charged.
      return {
        ok: false,
        status: result.status,
        text,
        costCents,
        balanceAfterCents,
        citations,
        webCalls,
        toolCallsMade,
        error,
      };
    }
    const body = result.body;
    costCents += typeof body.costCents === "number" ? body.costCents : 0;
    balanceAfterCents = typeof body.balanceCents === "number" ? body.balanceCents : balanceAfterCents;
    if (typeof body.text === "string") text += body.text;
    if (Array.isArray(body.citations)) {
      for (const citation of body.citations as Array<{ url?: unknown; title?: unknown }>) {
        if (typeof citation.url === "string" && !citations.some((c) => c.url === citation.url)) {
          citations.push({ url: citation.url, title: typeof citation.title === "string" ? citation.title : "" });
        }
      }
    }
    const search = body.search as { webCalls?: unknown } | undefined;
    if (search && typeof search.webCalls === "number") webCalls += search.webCalls;
    const calls = parseCalls(body);
    if (calls.length === 0) {
      return { ok: true, status: 200, text, costCents, balanceAfterCents, citations, webCalls, toolCallsMade };
    }
    toolCallsMade += calls.length;
    if (round === RESEARCH_MAX_TOOL_ROUNDS - 1) {
      // The model still wanted more lookups after the last allowed
      // round: return what it already wrote, and say so plainly.
      return {
        ok: true,
        status: 200,
        text: `${text}\n\nThat needed more lookups than one research turn allows — ask again and I'll pick up where this left off.`,
        costCents,
        balanceAfterCents,
        citations,
        webCalls,
        toolCallsMade,
      };
    }
    const toolResults: Array<{ id: string; output: string }> = [];
    for (const call of calls) {
      let output: string;
      try {
        output = (await input.toolExecutor(call)).output;
      } catch (error) {
        output = error instanceof Error ? error.message : "That lookup failed.";
      }
      toolResults.push({ id: call.id, output });
    }
    // The next round echoes the calls and carries their outputs:
    // runHostedChat appends them as function_call_output items.
    priorInput = researchFollowUpInput(priorInput, calls);
    pendingToolResults = toolResults;
  }
  // Unreachable: the loop returns on the final round at the latest.
  return { ok: true, status: 200, text, costCents, balanceAfterCents, citations, webCalls, toolCallsMade };
}
