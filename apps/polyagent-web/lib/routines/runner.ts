/**
 * Hosted routine runner.
 *
 * Called by GET /api/routines/run (Vercel Cron) and by the per-routine
 * "Run now" endpoint. Each run is one text-only hosted chat turn through
 * runHostedChat — the same engine, the same reserve-then-settle metering
 * as a chat reply — with NO tools offered, so a routine can never spend,
 * sign, post, or send anything unattended. A prompt that asks for an
 * approval-class action (see classifyRoutinePrompt in lib/routines.ts)
 * still runs, but its result is stored as a DRAFT for the user to
 * approve in chat; the action itself is never executed.
 *
 * Outcome map:
 * - runHostedChat ok → status "done" (or "draft" when the prompt needs
 *   approval), cost + balance recorded, failure count reset.
 * - 402 → status "skipped_no_balance", no OpenAI call was made, NOT a
 *   failure. The routine tries again at its next scheduled time.
 * - 503 (not configured: no OpenAI key / no pricing) → status "failed"
 *   with a plain note, but NOT counted toward the auto-pause: the
 *   routine did nothing wrong, the server is unconfigured.
 * - Any other failure → status "failed", consecutiveFailures + 1.
 *   At the limit the routine pauses itself (paused = true) and the run
 *   note says so in plain words.
 * - Over the per-user daily run cap → status "skipped" with a note.
 *
 * Every run is stored as a polyagent_routine_runs row: what ran, what
 * it cost, what it produced. Nothing is spent, signed, posted, or sent
 * here — ever.
 */
import type { AccountStore } from "../account-store.ts";
import { runHostedChat } from "../credits/hosted.ts";
import {
  classifyRoutinePrompt,
  clipResult,
  dollars,
  routineLimits,
  runsTodayCount,
  type RoutineLimits,
  type RoutineRecord,
  type RoutineRunRecord,
} from "../routines.ts";

export interface RoutineRunSummary {
  claimed: number;
  done: number;
  drafts: number;
  skippedNoBalance: number;
  skipped: number;
  failed: number;
  paused: string[];
}

export function emptySummary(): RoutineRunSummary {
  return { claimed: 0, done: 0, drafts: 0, skippedNoBalance: 0, skipped: 0, failed: 0, paused: [] };
}

interface RunOutcome {
  status: RoutineRunRecord["status"];
  needsApproval: boolean;
  resultText: string | null;
  note: string | null;
  costCents: number;
  balanceAfterCents: number | null;
  /** Counts toward the auto-pause (a real routine failure). */
  countsAsFailure: boolean;
  /** The routine should pause itself after this run. */
  pauseAfter: boolean;
}

/**
 * Run ONE routine through the hosted chat path. Pure of scheduling:
 * the caller claimed the routine (or the user pressed Run now) and is
 * responsible for advancing nextRunAt. Returns the outcome; the caller
 * stores the run row and updates the routine's failure count.
 */
export async function executeRoutineRun(
  store: AccountStore,
  env: Record<string, string | undefined>,
  routine: RoutineRecord,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
  limits: RoutineLimits = routineLimits(env),
): Promise<RunOutcome> {
  const classification = classifyRoutinePrompt(routine.prompt);
  const input = classification.requiresApproval
    ? `Draft only — do not take any action yourself, just prepare the result for me to approve:\n\n${routine.prompt}`
    : routine.prompt;
  const requestId = `routine_${routine.id}_${now}_${Math.random().toString(36).slice(2, 8)}`;
  const result = await runHostedChat(
    store,
    env,
    routine.userId,
    { input, requestId },
    fetchImpl,
    now,
  );
  if (result.ok) {
    const costCents = typeof result.body.costCents === "number" ? result.body.costCents : 0;
    const balanceAfterCents = typeof result.body.balanceCents === "number" ? result.body.balanceCents : null;
    const text = typeof result.body.text === "string" ? result.body.text : "";
    if (classification.requiresApproval) {
      return {
        status: "draft",
        needsApproval: true,
        resultText: clipResult(text, limits.maxResultChars),
        note: `Draft ready — ${classification.reason} It did not run the action. Open the chat to approve it, or edit the routine. It cost ${dollars(costCents)}.`,
        costCents,
        balanceAfterCents,
        countsAsFailure: false,
        pauseAfter: false,
      };
    }
    return {
      status: "done",
      needsApproval: false,
      resultText: clipResult(text, limits.maxResultChars),
      note: `Ran on schedule. Cost ${dollars(costCents)}.`,
      costCents,
      balanceAfterCents,
      countsAsFailure: false,
      pauseAfter: false,
    };
  }
  if (result.status === 402) {
    return {
      status: "skipped_no_balance",
      needsApproval: false,
      resultText: null,
      note: "No Poly credits — the routine did not run. Top up and it will run at its next scheduled time. Nothing was charged.",
      costCents: 0,
      balanceAfterCents: typeof result.body.balanceCents === "number" ? result.body.balanceCents : null,
      countsAsFailure: false,
      pauseAfter: false,
    };
  }
  if (result.status === 503) {
    const message = typeof result.body.error === "string" ? result.body.error : "Hosted chat is not set up yet.";
    return {
      status: "failed",
      needsApproval: false,
      resultText: null,
      note: `Did not run: ${message} Nothing was charged, and this does not count against the routine.`,
      costCents: 0,
      balanceAfterCents: null,
      countsAsFailure: false,
      pauseAfter: false,
    };
  }
  const message = typeof result.body.error === "string" ? result.body.error : "The hosted reply failed.";
  return {
    status: "failed",
    needsApproval: false,
    resultText: null,
    note: `Did not run: ${message} Nothing was charged.`,
    costCents: 0,
    balanceAfterCents: null,
    countsAsFailure: true,
    pauseAfter: false,
  };
}

/**
 * Run every routine due now (one cron tick). Claims due routines first
 * — the claim advances each nextRunAt, so a second concurrent tick
 * cannot run the same routine twice — then executes them one at a time.
 */
export async function runDueRoutines(
  store: AccountStore,
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<RoutineRunSummary> {
  const limits = routineLimits(env);
  const summary = emptySummary();
  const claimed = await store.claimDueRoutines(now, limits.maxRunsPerCronTick);
  summary.claimed = claimed.length;
  for (const routine of claimed) {
    const startedAt = now;
    const recent = await store.listRecentRoutineRuns(routine.userId, limits.maxRunsPerUserPerDay + 1);
    if (runsTodayCount(recent, now) >= limits.maxRunsPerUserPerDay) {
      await store.createRoutineRun({
        routineId: routine.id,
        userId: routine.userId,
        status: "skipped",
        needsApproval: false,
        resultText: null,
        note: `Daily routine limit reached (${limits.maxRunsPerUserPerDay} runs a day). It will try again at its next scheduled time. Nothing was charged.`,
        costCents: 0,
        balanceAfterCents: null,
        startedAt,
        finishedAt: now,
      });
      await store.updateRoutine(routine.userId, routine.id, { lastRunAt: now, updatedAt: now });
      summary.skipped += 1;
      continue;
    }
    const outcome = await executeRoutineRun(store, env, routine, fetchImpl, now, limits);
    const failures = outcome.countsAsFailure ? routine.consecutiveFailures + 1 : 0;
    const pauseAfter = outcome.countsAsFailure && failures >= limits.maxConsecutiveFailures;
    const note = pauseAfter
      ? `${outcome.note ?? "Did not run."} Paused after ${failures} failed runs in a row — resume it from Routines when the problem is fixed.`
      : outcome.note;
    await store.createRoutineRun({
      routineId: routine.id,
      userId: routine.userId,
      status: outcome.status,
      needsApproval: outcome.needsApproval,
      resultText: outcome.resultText,
      note,
      costCents: outcome.costCents,
      balanceAfterCents: outcome.balanceAfterCents,
      startedAt,
      finishedAt: now,
    });
    await store.updateRoutine(routine.userId, routine.id, {
      consecutiveFailures: failures,
      lastRunAt: now,
      ...(pauseAfter ? { paused: true } : {}),
      updatedAt: now,
    });
    if (outcome.status === "done") summary.done += 1;
    else if (outcome.status === "draft") summary.drafts += 1;
    else if (outcome.status === "skipped_no_balance") summary.skippedNoBalance += 1;
    else if (outcome.status === "failed") summary.failed += 1;
    if (pauseAfter) summary.paused.push(routine.id);
  }
  return summary;
}

/**
 * Run one routine now, from the user's own button. Does not move the
 * schedule: nextRunAt is left alone, only lastRunAt is updated.
 * Returns the stored run row, or an error string when it cannot run.
 */
export async function runOneRoutineNow(
  store: AccountStore,
  env: Record<string, string | undefined>,
  userId: string,
  routineId: string,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<{ run: RoutineRunRecord } | { error: string }> {
  const limits = routineLimits(env);
  const routine = await store.getRoutine(userId, routineId);
  if (!routine) return { error: "That routine does not exist." };
  if (!routine.enabled) return { error: "That routine is off. Turn it on first." };
  if (routine.paused) {
    return { error: "That routine paused itself after repeated failures. Resume it first." };
  }
  const recent = await store.listRecentRoutineRuns(userId, limits.maxRunsPerUserPerDay + 1);
  if (runsTodayCount(recent, now) >= limits.maxRunsPerUserPerDay) {
    return { error: `Daily routine limit reached (${limits.maxRunsPerUserPerDay} runs a day). Try again tomorrow.` };
  }
  const outcome = await executeRoutineRun(store, env, routine, fetchImpl, now, limits);
  const failures = outcome.countsAsFailure ? routine.consecutiveFailures + 1 : 0;
  const pauseAfter = outcome.countsAsFailure && failures >= limits.maxConsecutiveFailures;
  const note = pauseAfter
    ? `${outcome.note ?? "Did not run."} Paused after ${failures} failed runs in a row — resume it from Routines when the problem is fixed.`
    : outcome.note;
  const run = await store.createRoutineRun({
    routineId: routine.id,
    userId: routine.userId,
    status: outcome.status,
    needsApproval: outcome.needsApproval,
    resultText: outcome.resultText,
    note,
    costCents: outcome.costCents,
    balanceAfterCents: outcome.balanceAfterCents,
    startedAt: now,
    finishedAt: now,
  });
  await store.updateRoutine(userId, routine.id, {
    consecutiveFailures: failures,
    lastRunAt: now,
    ...(pauseAfter ? { paused: true } : {}),
    updatedAt: now,
  });
  return { run };
}
