/**
 * Chat presentation helpers (Dec 14, 2026 — commercial simplicity pass).
 *
 * Pure functions only: message grouping, day/time labels, the per-reply
 * and per-chat cost meter, the broker-card activity trail, and the
 * follow-scroll decision. The chat client renders from these; keeping
 * the rules here makes them testable without a browser.
 */

export interface ChatUxMessage {
  role: "user" | "assistant";
  createdAt?: number;
  costCents?: number;
  imageCents?: number;
  cards?: Array<{
    card_id: string;
    type: string;
    state: string;
    hero: string;
    expires_at?: string | null;
  }>;
}

/** Same-role messages this close together read as one group. */
export const GROUP_WINDOW_MS = 5 * 60 * 1000;
/** Within this many px of the page bottom, streaming keeps following. */
export const FOLLOW_THRESHOLD_PX = 320;

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function sameDay(a: number, b: number): boolean {
  return startOfDay(a) === startOfDay(b);
}

/** "Today" / "Yesterday" / "Mon, Dec 14" (year added when it differs). */
export function dayLabel(ms: number, now: number = Date.now()): string {
  if (!Number.isFinite(ms)) return "";
  if (sameDay(ms, now)) return "Today";
  if (sameDay(ms, now - 24 * 60 * 60 * 1000)) return "Yesterday";
  const d = new Date(ms);
  const opts: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" };
  if (d.getFullYear() !== new Date(now).getFullYear()) opts.year = "numeric";
  return d.toLocaleDateString("en-US", opts);
}

/** "4:32 PM" in the reader's locale/timezone. */
export function timeLabel(ms: number | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
  return new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

export interface MessageMeta {
  /** First message of a same-role group — the only one with a header. */
  groupStart: boolean;
  /** Last message of a group — carries the timestamp. */
  groupEnd: boolean;
  /** Day divider to render above this message, or null. */
  divider: string | null;
  /** Timestamp for the group header/footer. */
  time: string;
}

/**
 * Grouping + divider metadata for a thread. A group is consecutive
 * same-role messages within GROUP_WINDOW_MS on the same day; a role
 * change, a longer gap, or a new day starts a fresh group. The first
 * message of a day (including the first message overall) gets a divider
 * so a long thread is scannable by when things happened.
 */
export function messageMetas(messages: ChatUxMessage[], now: number = Date.now()): MessageMeta[] {
  return messages.map((message, i) => {
    const prev = messages[i - 1];
    const next = messages[i + 1];
    const at = message.createdAt;
    const prevAt = prev?.createdAt;
    const nextAt = next?.createdAt;

    const divider =
      typeof at === "number" && (i === 0 || typeof prevAt !== "number" || !sameDay(at, prevAt))
        ? dayLabel(at, now)
        : null;

    const joinsPrev =
      !!prev &&
      prev.role === message.role &&
      typeof at === "number" &&
      typeof prevAt === "number" &&
      sameDay(at, prevAt) &&
      at - prevAt >= 0 &&
      at - prevAt <= GROUP_WINDOW_MS;
    const joinsNext =
      !!next &&
      next.role === message.role &&
      typeof at === "number" &&
      typeof nextAt === "number" &&
      sameDay(at, nextAt) &&
      nextAt - at >= 0 &&
      nextAt - at <= GROUP_WINDOW_MS;

    return {
      groupStart: !joinsPrev,
      groupEnd: !joinsNext,
      divider,
      time: timeLabel(at),
    };
  });
}

/**
 * What one reply cost, in cents — or null when it was not metered
 * (user messages, broker-card replies). costCents already includes any
 * web-search charge (lib/credits/hosted.ts settles them together), so
 * searchCents is never added again here.
 */
export function replyCostCents(message: ChatUxMessage): number | null {
  if (message.costCents === undefined && message.imageCents === undefined) return null;
  return (message.costCents ?? 0) + (message.imageCents ?? 0);
}

export interface ChatCostSummary {
  totalCents: number;
  /** Replies that carried a metered cost. */
  replyCount: number;
}

/** Session total for the open chat: every metered reply, summed once. */
export function chatCostSummary(messages: ChatUxMessage[]): ChatCostSummary {
  let totalCents = 0;
  let replyCount = 0;
  for (const message of messages) {
    const cents = replyCostCents(message);
    if (cents === null) continue;
    totalCents += cents;
    replyCount += 1;
  }
  return { totalCents, replyCount };
}

/** "$0.01" — same money format as the balance line. */
export function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export type CardTone = "needs-you" | "working" | "done" | "stopped" | "info";

export interface CardActivity {
  cardId: string;
  /** Index of the message carrying the card — the jump target. */
  messageIndex: number;
  hero: string;
  /** Plain status word, matching the card's own status pill. */
  status: string;
  tone: CardTone;
}

function cardStatus(card: NonNullable<ChatUxMessage["cards"]>[number], now: number): { status: string; tone: CardTone } {
  const expiresMs = card.expires_at ? Date.parse(card.expires_at) : null;
  if (card.state === "pending_approval" && expiresMs != null && now > expiresMs) {
    return { status: "Expired", tone: "stopped" };
  }
  switch (card.state) {
    case "pending_approval":
      return { status: "Needs your OK", tone: "needs-you" };
    case "approved":
      return { status: "Approved", tone: "working" };
    case "executing":
      return { status: "Signing", tone: "working" };
    case "done":
      return { status: "Confirmed", tone: "done" };
    case "cancelled":
      return { status: "Cancelled", tone: "stopped" };
    case "expired":
      return { status: "Expired", tone: "stopped" };
    case "failed":
      return { status: "Failed", tone: "stopped" };
    default:
      return { status: card.type === "link" ? "Continue there" : "Info", tone: "info" };
  }
}

/**
 * The activity trail: every broker card in the thread, in order, with a
 * plain status — so "what happened with that payment?" is one glance at
 * the top of the chat instead of a scroll hunt. Duplicate card ids
 * (a card re-posted after an update) keep only their latest state.
 */
export function cardActivity(messages: ChatUxMessage[], now: number = Date.now()): CardActivity[] {
  const byId = new Map<string, CardActivity>();
  messages.forEach((message, messageIndex) => {
    for (const card of message.cards ?? []) {
      const { status, tone } = cardStatus(card, now);
      byId.set(card.card_id, { cardId: card.card_id, messageIndex, hero: card.hero, status, tone });
    }
  });
  return [...byId.values()].sort((a, b) => a.messageIndex - b.messageIndex);
}

/** One-line trail summary: "2 cards · 1 needs your OK · 1 confirmed". */
export function cardActivitySummary(activity: CardActivity[]): string {
  if (activity.length === 0) return "";
  const count = (tone: CardTone) => activity.filter((a) => a.tone === tone).length;
  const parts = [`${activity.length} card${activity.length === 1 ? "" : "s"}`];
  const needs = count("needs-you");
  if (needs > 0) parts.push(`${needs} need${needs === 1 ? "s" : ""} your OK`);
  const working = count("working");
  if (working > 0) parts.push(`${working} in progress`);
  const done = count("done");
  if (done > 0) parts.push(`${done} confirmed`);
  return parts.join(" · ");
}

/** True when the reader is close enough to the bottom to keep following. */
export function isNearBottom(
  scrollY: number,
  viewportHeight: number,
  pageHeight: number,
  threshold: number = FOLLOW_THRESHOLD_PX,
): boolean {
  return viewportHeight + scrollY >= pageHeight - threshold;
}
