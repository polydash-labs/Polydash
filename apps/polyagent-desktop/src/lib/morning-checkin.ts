/**
 * The first-run example routine: the morning check-in.
 *
 * A new user sees the agent working while they are away, not just
 * answering. Every morning at 7:00 AM local time — while Polyagent is
 * open or sitting in the tray — it looks at what the user's agents did
 * overnight and leaves a short, plain summary as a new chat.
 *
 * What it can honestly check (nothing invented):
 * - Saved notes, through the read-only memory_search tool.
 * - The read-only Polypad tools that are available in the chat turn
 *   (agent activity: scores and paid jobs). Tool names are loaded live
 *   from Polypad, so the prompt names the kind of check, never a
 *   specific tool name that might not exist.
 *
 * What it deliberately does NOT claim: wallet balances. The app does
 * not keep a wallet address on file, so there is nothing to read.
 *
 * Rules the routine lives by:
 * - Read-only. It never sends, posts, spends, signs, saves, or
 *   changes anything. Anything that would need approval stops the
 *   routine instead — the approval dialog still guards the run, the
 *   same as in chat.
 * - Honest empty state. If there is nothing new, the summary says
 *   "Nothing new overnight." instead of inventing activity.
 * - It only runs while the app is open or hidden to the tray. It
 *   cannot run while the computer is off or the app is closed.
 * - One seeding, ever. `ensureMorningCheckin` creates it once; if
 *   the user deletes it, it stays deleted.
 */

import { buildCron } from "./routines";
import type { MemoryStore } from "./memory";

export const MORNING_CHECKIN_ID = "morning-checkin";
export const MORNING_CHECKIN_NAME = "Morning check-in";
export const MORNING_CHECKIN_SEEDED_SETTING = "morningCheckinSeeded";

/** Daily at 7:00 AM, local time — the same local-time cron the routines picker builds. */
export const MORNING_CHECKIN_CRON = buildCron("daily", "07:00");

/** Plain words for the Routines list and first-run setup. No jargon. */
export const MORNING_CHECKIN_DESCRIPTION =
  "Every morning at 7, Polyagent looks at what your agents did overnight and writes you a short summary.";

/** Plain words for the one limit a new user has to understand. */
export const MORNING_CHECKIN_RUNS_WHILE_NOTE =
  "Runs only while Polyagent is open or sitting in the tray. It can't run while the computer is off or the app is closed.";

/**
 * The prompt the routine runs. It tells the model what to check, what
 * "nothing new" looks like, and that it must stop — never act — if
 * anything would need approval.
 */
export const MORNING_CHECKIN_PROMPT = [
  "Write the morning check-in: a short, plain summary of what happened overnight, no more than 5 short lines.",
  "",
  "1. Search the saved notes for anything new since yesterday.",
  "2. Use the read-only Polypad tools to check what your agents did overnight: any change in an agent's score, and any paid jobs your agents took on or finished. (A paid job is a task an agent takes on for money; the money is held until the work is done.)",
  "3. Only report what the tools and notes actually show. Never guess a number, a score, or a job. If a check fails or a tool is not available, say so in plain words instead of guessing.",
  "4. If there is nothing new, say exactly: Nothing new overnight.",
  "5. This is read-only. Do not send, post, spend, sign, save, or change anything. If anything would need your approval, stop and say so in the summary instead.",
  "",
  "Keep it short and plain — like a note to a friend.",
].join("\n");

export function isMorningCheckin(routine: { id: string }): boolean {
  return routine.id === MORNING_CHECKIN_ID;
}

export type MorningCheckinSeedResult = "created" | "already-there" | "skipped";

/**
 * Seed the example routine once. Safe to call on every boot: it
 * creates the routine only when the seeded flag is unset and no
 * routine with the fixed id exists. Deleting the routine does not
 * bring it back — the flag stays set.
 */
export function ensureMorningCheckin(
  store: Pick<MemoryStore, "listRoutines" | "createRoutine" | "getSetting" | "setSetting">,
): MorningCheckinSeedResult {
  if (store.getSetting(MORNING_CHECKIN_SEEDED_SETTING) === "true") return "skipped";
  if (store.listRoutines().some((routine) => routine.id === MORNING_CHECKIN_ID)) {
    store.setSetting(MORNING_CHECKIN_SEEDED_SETTING, "true");
    return "already-there";
  }
  store.createRoutine({
    id: MORNING_CHECKIN_ID,
    name: MORNING_CHECKIN_NAME,
    cron: MORNING_CHECKIN_CRON,
    prompt: MORNING_CHECKIN_PROMPT,
  });
  store.setSetting(MORNING_CHECKIN_SEEDED_SETTING, "true");
  return "created";
}

/** One overnight fact the summary may report. `text` is already plain words from a tool or a note. */
export interface OvernightFinding {
  section: "agents" | "jobs" | "notes";
  text: string;
}

export interface MorningSummaryInput {
  findings: OvernightFinding[];
  /** Plain names of sources that could not be checked, e.g. "your Polypad agent tools". */
  unavailable: string[];
  date?: Date;
}

const MAX_FINDINGS = 6;
const MAX_FINDING_CHARS = 200;

function morningHeading(date: Date): string {
  return `Good morning — ${date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}.`;
}

/**
 * Render a short morning summary from findings the tools and notes
 * actually returned. It only repeats what it is given — it never
 * invents activity, scores, or jobs. With no findings it says so
 * plainly instead of guessing.
 */
export function formatMorningSummary(input: MorningSummaryInput): string {
  const heading = morningHeading(input.date ?? new Date());
  const lines = input.findings
    .map((finding) => finding.text.trim())
    .filter(Boolean)
    .slice(0, MAX_FINDINGS)
    .map((text) => `• ${text.slice(0, MAX_FINDING_CHARS)}`);
  const unavailable = input.unavailable.map((source) => source.trim()).filter(Boolean);
  const missed = unavailable.length
    ? `I couldn't check ${unavailable.join(" or ")} this morning, so this summary may miss something.`
    : "";
  if (!lines.length) {
    return [heading, "Nothing new overnight.", missed].filter(Boolean).join("\n");
  }
  return [heading, ...lines, missed].filter(Boolean).join("\n");
}
