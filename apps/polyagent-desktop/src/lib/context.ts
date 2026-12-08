/**
 * Context management: cap the history sent per turn.
 *
 * Only the last CONTEXT_MAX_MESSAGES messages go to the model. Older
 * turns are replaced by a short rolling summary note (built locally
 * from the dropped turns — no model call, no extra billing) that the
 * caller stores and passes back as `priorSummary` on the next turn,
 * so the thread of the conversation survives the cap.
 */

import type { ChatMessage } from "./router";

/** Messages sent per turn, before the system prompt and summary note. */
export const CONTEXT_MAX_MESSAGES = 40;
/** Warn in the Usage panel once the thread reaches this many messages. */
export const CONTEXT_WARN_MESSAGES = 30;

export interface ContextPlan {
  /** Messages to send (the tail of the history). */
  messages: ChatMessage[];
  /** Rolling summary note for the dropped turns, or null. */
  summary: string | null;
  /** Messages sent this turn, including the summary note when present. */
  sentCount: number;
  /** Messages in the full history. */
  totalCount: number;
  /** Messages dropped by the cap. */
  droppedCount: number;
}

function snippet(text: string, limit = 220): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, limit)}…`;
}

function firstUserText(messages: ChatMessage[]): string | null {
  const first = messages.find((message) => message.role === "user" && message.content.trim());
  return first ? snippet(first.content) : null;
}

function lastAssistantText(messages: ChatMessage[]): string | null {
  const last = [...messages].reverse().find((message) => message.role === "assistant" && message.content.trim());
  return last ? snippet(last.content) : null;
}

/** Plain-language summary of dropped turns, built locally. No model call. */
export function summarizeDropped(dropped: ChatMessage[], priorSummary?: string | null): string {
  const lines: string[] = [];
  if (priorSummary?.trim()) lines.push(`Earlier summary: ${priorSummary.trim()}`);
  const first = firstUserText(dropped);
  const last = lastAssistantText(dropped);
  lines.push(`Earlier in this chat (${dropped.length} message${dropped.length === 1 ? "" : "s"} not sent, summarized here):`);
  if (first) lines.push(`- The conversation started with: ${first}`);
  if (last) lines.push(`- The most recent earlier reply was: ${last}`);
  if (!first && !last) lines.push("- (no text in the earlier turns)");
  return lines.join("\n");
}

export function capHistory(
  messages: ChatMessage[],
  options?: { maxMessages?: number; priorSummary?: string | null },
): ContextPlan {
  const max = Math.max(1, options?.maxMessages ?? CONTEXT_MAX_MESSAGES);
  const total = messages.length;
  if (total <= max) {
    // Everything fits: no summary note is sent, even if an older
    // summary is stored — the full history speaks for itself.
    return { messages: [...messages], summary: null, sentCount: total, totalCount: total, droppedCount: 0 };
  }
  const dropped = messages.slice(0, total - max);
  const kept = messages.slice(total - max);
  const summary = summarizeDropped(dropped, options?.priorSummary);
  return {
    messages: kept,
    summary,
    sentCount: kept.length + 1,
    totalCount: total,
    droppedCount: dropped.length,
  };
}
