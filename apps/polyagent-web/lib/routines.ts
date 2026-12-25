/**
 * Hosted routines — the server-side equivalent of the desktop's routines
 * (apps/polyagent-desktop/src/lib/routines.ts, src/lib/memory.ts).
 *
 * Desktop today: a routine is a name + five-field cron + prompt in local
 * SQLite. A 20-second timer in the app checks `routineDue` and, while the
 * window is open (or hidden to the tray), opens a new conversation named
 * after the routine, posts the prompt as the user, runs it, and notifies.
 * Nothing runs while the app is closed — that is the gap this file closes.
 *
 * Hosted v1: a routine is a name + a plain-language schedule + a prompt.
 * The schedule picker offers three patterns only — daily at a time,
 * hourly at a minute past the hour, weekly on a weekday at a time — in
 * the user's own timezone. No cron syntax in v1. A Vercel Cron calls
 * GET /api/routines/run, which claims due routines, runs each prompt
 * through the hosted chat path (same engine + metering — a routine run
 * costs Poly credits like a chat turn), and stores the result. The user
 * reads results in the in-app routines inbox (/routines), and a
 * routine with email delivery on also gets its result emailed to the
 * account's verified email address (lib/routines/email.ts) — never to
 * any other address, and never when the account has no verified email
 * (wallet-only accounts). A routine with research on runs as a hosted
 * research turn instead of a text-only turn: web search plus read-only
 * Polypad tools, with the same reserve-then-settle metering and the
 * same draft rule for approval-class prompts (lib/credits/research.ts).
 *
 * Safety, by construction:
 * - A routine run offers NO approval-class tools: the text-only path
 *   offers no tools at all, and the research path offers only the
 *   read-only Polypad tools, so a routine can never spend, sign, post,
 *   or send anything unattended. If the routine's prompt itself asks
 *   for an approval-class action (same word lists as the desktop
 *   approval classifier), the run still happens but its result is
 *   stored as a DRAFT the user approves in chat — the action is never
 *   executed.
 * - A routine with no balance simply does not run (status
 *   "skipped_no_balance") and says so in the inbox; it does not count
 *   as a failure.
 * - A failing routine pauses itself after N consecutive failures
 *   (default 3) and says so. A config outage (503: no xAI key / no
 *   pricing) is recorded but does NOT count toward the pause — the
 *   routine did nothing wrong.
 * - Per-user + per-routine caps (see routineLimits). Every run is
 *   logged: what ran, what it cost, what it produced.
 *
 * Database-gated: routines live in the same Postgres store as the
 * credits ledger (lib/account-store.ts). With no DATABASE_URL the
 * routes fail closed with the same 503 as credits/sync — there is no
 * memory fallback in production, and in dev/test the memory store
 * keeps routines in one process only.
 */

// --- Types ---

export type RoutineScheduleKind = "daily" | "hourly" | "weekly" | "interval" | "event";
export const ROUTINE_EVENTS = ["webhook","github","gmail","wallet_inflow","price_threshold","dlmm_range_exit","fund_mint","fund_redeem","escrow_status"] as const;
export type RoutineEvent = typeof ROUTINE_EVENTS[number];

export interface RoutineSchedule {
  kind: RoutineScheduleKind;
  /** "HH:MM" in the routine's timezone (daily + weekly). */
  time?: string;
  /** Minute past the hour, 0-59 (hourly). */
  minute?: number;
  /** Weekday, 0 = Sunday … 6 = Saturday (weekly). */
  weekday?: number;
  /** Interval routines: every N minutes (5-1440). */
  intervalMinutes?: number;
  /** Event routines: fired only via POST /api/routines/trigger. */
  event?: RoutineEvent;
  /** IANA timezone the time is read in, e.g. "America/Los_Angeles". */
  timezone?: string;
}

export interface RoutineRecord {
  id: string;
  userId: string;
  name: string;
  prompt: string;
  schedule: RoutineSchedule;
  /** Research run: web search + read-only Polypad tools instead of a
   *  text-only turn. Off by default; the run still never executes an
   *  approval-class action (see the header). */
  research: boolean;
  /** Email the run's result to the account's verified email address
   *  (done/draft runs only). Off by default; never sent when the
   *  account has no verified email. */
  emailResults: boolean;
  enabled: boolean;
  /** Auto-paused after too many consecutive failures. Resume clears it. */
  paused: boolean;
  consecutiveFailures: number;
  lastRunAt: number | null;
  /** Epoch ms of the next scheduled run. Advanced when a run is claimed. */
  nextRunAt: number;
  createdAt: number;
  updatedAt: number;
}

export type RoutineRunStatus = "done" | "draft" | "skipped_no_balance" | "skipped" | "failed";

export interface RoutineRunRecord {
  id: string;
  routineId: string;
  userId: string;
  status: RoutineRunStatus;
  /** True when the prompt asked for an approval-class action: the result
   *  is a draft for the user to approve in chat, never an execution. */
  needsApproval: boolean;
  resultText: string | null;
  /** Plain-language note: what happened, what it cost, what to do next. */
  note: string | null;
  costCents: number;
  balanceAfterCents: number | null;
  startedAt: number;
  finishedAt: number;
}

// --- Limits (env-overridable; defaults are a product decision) ---

export interface RoutineLimits {
  maxRoutinesPerUser: number;
  maxConsecutiveFailures: number;
  maxRunsPerUserPerDay: number;
  maxRunsPerCronTick: number;
  maxPromptChars: number;
  maxResultChars: number;
}

type Env = Record<string, string | undefined>;

function envInt(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export function routineLimits(env: Env = process.env): RoutineLimits {
  return {
    maxRoutinesPerUser: envInt(env, "POLYAGENT_ROUTINES_MAX_PER_USER", 10),
    maxConsecutiveFailures: envInt(env, "POLYAGENT_ROUTINES_MAX_FAILURES", 3),
    maxRunsPerUserPerDay: envInt(env, "POLYAGENT_ROUTINES_MAX_RUNS_PER_DAY", 50),
    maxRunsPerCronTick: envInt(env, "POLYAGENT_ROUTINES_MAX_PER_TICK", 20),
    maxPromptChars: 2000,
    maxResultChars: 4000,
  };
}

// --- Schedule validation (plain-language picker input, not cron) ---

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Normalize a client-supplied schedule, or return a plain-language error. */
export function parseSchedule(value: unknown): { schedule: RoutineSchedule } | { error: string } {
  if (!value || typeof value !== "object") return { error: "Pick a schedule: daily, hourly, weekly, interval, or event." };
  const raw = value as Record<string, unknown>;
  const kind = raw.kind;
  if (kind !== "daily" && kind !== "hourly" && kind !== "weekly" && kind !== "interval" && kind !== "event") {
    return { error: "Pick a schedule: daily, hourly, weekly, interval, or event." };
  }
  const timezone = typeof raw.timezone === "string" && raw.timezone !== "" && validTimezone(raw.timezone)
    ? raw.timezone
    : "UTC";
  if (kind === "interval") {
    const intervalMinutes = typeof raw.intervalMinutes === "number" ? Math.trunc(raw.intervalMinutes) : Number(raw.intervalMinutes);
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 5 || intervalMinutes > 1440) return { error: "Interval routines run every 5 to 1,440 minutes." };
    return { schedule: { kind, intervalMinutes, timezone } };
  }
  if (kind === "event") {
    const event = typeof raw.event === "string" ? raw.event : "";
    if (!(ROUTINE_EVENTS as readonly string[]).includes(event)) return { error: `Pick an event trigger: ${ROUTINE_EVENTS.join(", ")}.` };
    return { schedule: { kind, event: event as RoutineEvent, timezone } };
  }
  if (kind === "hourly") {
    const minute = typeof raw.minute === "number" ? Math.trunc(raw.minute) : Number(raw.minute);
    if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
      return { error: "Hourly routines run at a minute past the hour, 0 to 59." };
    }
    return { schedule: { kind, minute, timezone } };
  }
  const time = typeof raw.time === "string" ? raw.time : "";
  if (!TIME_RE.test(time)) return { error: "Pick a time, like 08:00." };
  if (kind === "daily") return { schedule: { kind, time, timezone } };
  const weekday = typeof raw.weekday === "number" ? Math.trunc(raw.weekday) : Number(raw.weekday);
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
    return { error: "Weekly routines run on one day of the week, Sunday to Saturday." };
  }
  return { schedule: { kind, time, weekday, timezone } };
}

/** Validate a routine create/update body. Returns the cleaned fields. */
export function parseRoutineInput(body: Record<string, unknown>): {
  input: { name: string; prompt: string; schedule: RoutineSchedule; research: boolean; emailResults: boolean };
} | { error: string } {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name.length < 1 || name.length > 80) return { error: "Give the routine a name, up to 80 characters." };
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (prompt.length < 1 || prompt.length > 2000) {
    return { error: "Write what the routine should do, up to 2,000 characters." };
  }
  const parsed = parseSchedule(body.schedule);
  if ("error" in parsed) return { error: parsed.error };
  // Both flags are opt-in booleans; anything else (including a
  // client-sent string) means off, never on.
  return {
    input: {
      name,
      prompt,
      schedule: parsed.schedule,
      research: body.research === true,
      emailResults: body.emailResults === true,
    },
  };
}

// --- Timezone-aware next-run math (no cron syntax, no dependencies) ---

interface WallParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 = Sunday
}

const WEEKDAY_SHORT: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function partsInZone(epochMs: number, timeZone: string): WallParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(epochMs);
  const get = (type: string): number => {
    const found = parts.find((p) => p.type === type);
    return found ? Number(found.value) : 0;
  };
  const weekdayName = parts.find((p) => p.type === "weekday")?.value ?? "Sun";
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    weekday: WEEKDAY_SHORT[weekdayName] ?? 0,
  };
}

/** Milliseconds to add to a UTC instant to read it as wall time in the zone. */
function zoneOffsetMs(epochMs: number, timeZone: string): number {
  const p = partsInZone(epochMs, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - epochMs;
}

/** Convert a wall-clock date/time in the zone to a UTC epoch ms. */
function wallToUtc(wall: { year: number; month: number; day: number; hour: number; minute: number }, timeZone: string): number {
  const guess = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  const first = zoneOffsetMs(guess, timeZone);
  const utc = guess - first;
  const second = zoneOffsetMs(utc, timeZone);
  return second === first ? utc : guess - second;
}

function parseTime(time: string): { hour: number; minute: number } {
  const [hour, minute] = time.split(":").map(Number);
  return { hour, minute };
}

/** Next scheduled run strictly after `fromMs`. Never returns a past time. */
export function nextRunAt(schedule: RoutineSchedule, fromMs: number): number {
  if (schedule.kind === "interval") return fromMs + Math.max(5, schedule.intervalMinutes ?? 60) * 60_000;
  // Event routines never fire from cron; trigger endpoint runs them.
  if (schedule.kind === "event") return fromMs + 10 * 365 * 24 * 60 * 60_000;
  const timeZone = schedule.timezone ?? "UTC";
  const from = partsInZone(fromMs, timeZone);
  if (schedule.kind === "hourly") {
    const minute = schedule.minute ?? 0;
    const base = { year: from.year, month: from.month, day: from.day, hour: from.hour, minute };
    let candidate = wallToUtc(base, timeZone);
    if (candidate <= fromMs) {
      // One wall hour later (date arithmetic in UTC ms, then re-read as
      // wall time so a DST shift does not drift the minute).
      const nextWall = Date.UTC(from.year, from.month - 1, from.day, from.hour, minute) + 60 * 60 * 1000;
      const d = new Date(nextWall);
      candidate = wallToUtc(
        { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes() },
        timeZone,
      );
    }
    return candidate;
  }
  const { hour, minute } = parseTime(schedule.time ?? "08:00");
  for (let dayOffset = 0; dayOffset <= 7; dayOffset += 1) {
    const dayMs = Date.UTC(from.year, from.month - 1, from.day) + dayOffset * 24 * 60 * 60 * 1000;
    const d = new Date(dayMs);
    const weekday = d.getUTCDay();
    if (schedule.kind === "weekly" && weekday !== (schedule.weekday ?? 1)) continue;
    const candidate = wallToUtc(
      { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour, minute },
      timeZone,
    );
    if (candidate > fromMs) return candidate;
  }
  // Unreachable: a weekly schedule always matches within 7 days.
  return wallToUtc(
    { year: from.year, month: from.month, day: from.day, hour, minute },
    timeZone,
  ) + 7 * 24 * 60 * 60 * 1000;
}

// --- Plain-language description (the picker words, never cron) ---

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function formatTime12h(hour: number, minute: number): string {
  const period = hour < 12 ? "AM" : "PM";
  const twelve = hour % 12 || 12;
  return `${twelve}:${String(minute).padStart(2, "0")} ${period}`;
}

export function describeSchedule(schedule: RoutineSchedule): string {
  const timeZone = schedule.timezone ?? "UTC";
  const zoneSuffix = timeZone === "UTC" ? "" : ` (${timeZone})`;
  if (schedule.kind === "interval") return `Every ${schedule.intervalMinutes ?? 60} minutes`;
  if (schedule.kind === "event") return `When event fires: ${schedule.event ?? "webhook"}`;
  if (schedule.kind === "hourly") {
    return `Every hour at :${String(schedule.minute ?? 0).padStart(2, "0")}${zoneSuffix}`;
  }
  const { hour, minute } = parseTime(schedule.time ?? "08:00");
  const time = formatTime12h(hour, minute);
  if (schedule.kind === "daily") return `Every day at ${time}${zoneSuffix}`;
  return `Every ${WEEKDAYS[schedule.weekday ?? 1]} at ${time}${zoneSuffix}`;
}

// --- Approval-class prompt check (desktop word lists, read-only mirror) ---
//
// Mirrors apps/polyagent-desktop/src/lib/approvals.ts: the same SEND /
// POST / SPEND / SIGN word lists the desktop uses to decide whether a
// tool call needs an approval dialog. A hosted routine run offers no
// tools at all, so nothing can be executed — this check only decides
// whether the run's result is stored as a DRAFT (needs the user's
// approval in chat) instead of a plain done result.
//
// Self-delivery phrases ("send me a summary", "email me the results")
// are stripped first: the inbox is how a routine reports back, so
// asking for the result to be sent to the user is not an external send.

export type ApprovalKind = "read" | "send" | "post" | "spend" | "sign";

const SEND = /\b(send|transfer|broadcast|airdrop|submit|webhook|curl|wget|nc|ncat|ssh|scp|sftp)\b/i;
const POST = /\b(post|publish|tweet|toot|email|e-mail|slack|discord|telegram|comment|message|notify)\b/i;
const SPEND = /\b(spend|pay|buy|sell|swap|mint|redeem|permit|bridge|fund|stake|unstake|withdraw|deposit|approve)\b/i;
const SIGN = /\b(sign|signature|userop|useroperation|createwallet|personal_sign|eth_sign|typed.?data)\b/i;
const SELF_DELIVERY = /\b(send|message|email|e-mail|notify|tell)\s+me\b/gi;

export function classifyRoutinePrompt(prompt: string): {
  kind: ApprovalKind;
  requiresApproval: boolean;
  reason: string;
} {
  const haystack = prompt.replace(SELF_DELIVERY, " ").replace(/[_./:-]+/g, " ");
  if (SIGN.test(haystack)) return { kind: "sign", requiresApproval: true, reason: "This routine asks for a signature." };
  if (SPEND.test(haystack)) return { kind: "spend", requiresApproval: true, reason: "This routine asks to spend or move value." };
  if (SEND.test(haystack)) return { kind: "send", requiresApproval: true, reason: "This routine asks to send something." };
  if (POST.test(haystack)) return { kind: "post", requiresApproval: true, reason: "This routine asks to publish or message somewhere." };
  return { kind: "read", requiresApproval: false, reason: "This routine only reads and reports back." };
}

// --- Due selection (pure; the store's claim path uses the same rule) ---

/** Routines ready to run now, earliest first. A paused or disabled
 *  routine never runs; a routine whose next run is in the future waits. */
export function selectDueRoutines(routines: RoutineRecord[], nowMs: number, limit: number): RoutineRecord[] {
  return routines
    .filter((r) => r.enabled && !r.paused && r.nextRunAt <= nowMs)
    .sort((a, b) => a.nextRunAt - b.nextRunAt || a.createdAt - b.createdAt)
    .slice(0, limit);
}

/** How many runs a user already had today (UTC day boundary). Used for
 *  the per-user daily run cap. */
export function runsTodayCount(runs: RoutineRunRecord[], nowMs: number): number {
  const dayStart = Date.UTC(
    new Date(nowMs).getUTCFullYear(),
    new Date(nowMs).getUTCMonth(),
    new Date(nowMs).getUTCDate(),
  );
  return runs.filter((r) => r.startedAt >= dayStart).length;
}

export function clipResult(text: string, maxChars = 4000): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n\n…(cut short — the full reply was longer.)`;
}

export function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
