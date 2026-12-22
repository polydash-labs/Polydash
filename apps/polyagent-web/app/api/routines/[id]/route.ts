import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, readJson, requireSession } from "@/lib/credits/http";
import { describeSchedule, nextRunAt, parseSchedule } from "@/lib/routines";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/routines/[id] — one routine with its latest run. */
export async function GET(request: Request, ctx: Ctx) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const { id } = await ctx.params;
    const routine = await store.getRoutine(session.userId, id);
    if (!routine) return cors(json({ error: "That routine does not exist." }, 404));
    const runs = await store.listRoutineRuns(session.userId, id, 1);
    return cors(json({
      ok: true,
      routine: { ...routine, scheduleDescription: describeSchedule(routine.schedule), lastRun: runs[0] ?? null },
    }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}

/**
 * PATCH /api/routines/[id] — rename, reword, reschedule, turn on/off,
 * turn research or email delivery on/off, or resume a paused routine.
 * Resuming clears the failure count; a new schedule recomputes the
 * next run from now.
 */
export async function PATCH(request: Request, ctx: Ctx) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const { id } = await ctx.params;
    const current = await store.getRoutine(session.userId, id);
    if (!current) return cors(json({ error: "That routine does not exist." }, 404));
    const body = await readJson(request);
    const now = Date.now();
    const patch: Parameters<typeof store.updateRoutine>[2] = { updatedAt: now };
    if (typeof body.name === "string") {
      const name = body.name.trim();
      if (name.length < 1 || name.length > 80) return cors(json({ error: "Give the routine a name, up to 80 characters." }, 400));
      patch.name = name;
    }
    if (typeof body.prompt === "string") {
      const prompt = body.prompt.trim();
      if (prompt.length < 1 || prompt.length > 2000) return cors(json({ error: "Write what the routine should do, up to 2,000 characters." }, 400));
      patch.prompt = prompt;
    }
    if (body.schedule !== undefined) {
      const parsed = parseSchedule(body.schedule);
      if ("error" in parsed) return cors(json({ error: parsed.error }, 400));
      patch.schedule = parsed.schedule;
      patch.nextRunAt = nextRunAt(parsed.schedule, now);
    }
    if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
    if (typeof body.research === "boolean") patch.research = body.research;
    if (typeof body.emailResults === "boolean") patch.emailResults = body.emailResults;
    if (body.paused === false) {
      // Resume: clear the failure count so the routine gets a fresh start.
      patch.paused = false;
      patch.consecutiveFailures = 0;
    } else if (body.paused === true) {
      patch.paused = true;
    }
    const updated = await store.updateRoutine(session.userId, id, patch);
    if (!updated) return cors(json({ error: "That routine does not exist." }, 404));
    return cors(json({ ok: true, routine: { ...updated, scheduleDescription: describeSchedule(updated.schedule) } }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}

/** DELETE /api/routines/[id] — deletes the routine and its run history. */
export async function DELETE(request: Request, ctx: Ctx) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const { id } = await ctx.params;
    const routine = await store.getRoutine(session.userId, id);
    if (!routine) return cors(json({ error: "That routine does not exist." }, 404));
    await store.deleteRoutine(session.userId, id);
    return cors(json({ ok: true }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
