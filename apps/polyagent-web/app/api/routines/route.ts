import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, readJson, requireSession } from "@/lib/credits/http";
import { describeSchedule, parseRoutineInput, routineLimits } from "@/lib/routines";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

function routineView(routine: {
  id: string;
  name: string;
  prompt: string;
  schedule: import("@/lib/routines").RoutineSchedule;
  enabled: boolean;
  paused: boolean;
  consecutiveFailures: number;
  lastRunAt: number | null;
  nextRunAt: number;
  createdAt: number;
  updatedAt: number;
}) {
  return {
    ...routine,
    scheduleDescription: describeSchedule(routine.schedule),
  };
}

/** GET /api/routines — the user's routines, each with its latest run. */
export async function GET(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const routines = await store.listRoutines(session.userId);
    const withRuns = [];
    for (const routine of routines) {
      const runs = await store.listRoutineRuns(session.userId, routine.id, 1);
      withRuns.push({ ...routineView(routine), lastRun: runs[0] ?? null });
    }
    return cors(json({ ok: true, routines: withRuns }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}

/** POST /api/routines — create a routine (name + plain schedule + prompt). */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = await readJson(request);
    const parsed = parseRoutineInput(body);
    if ("error" in parsed) return cors(json({ error: parsed.error }, 400));
    const limits = routineLimits(process.env);
    const existing = await store.listRoutines(session.userId);
    if (existing.length >= limits.maxRoutinesPerUser) {
      return cors(json({ error: `You already have ${limits.maxRoutinesPerUser} routines — delete one before adding another.` }, 409));
    }
    const routine = await store.createRoutine({ ...parsed.input, userId: session.userId, now: Date.now() });
    return cors(json({ ok: true, routine: routineView(routine) }, 201));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
