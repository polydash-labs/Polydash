import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, requireSession } from "@/lib/credits/http";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * GET /api/routines/runs — the routines inbox feed: recent runs across
 * all of the user's routines, newest first, each with its routine name.
 * This is how a scheduled result reaches the user (the /routines page
 * renders it). No email or push in v1.
 */
export async function GET(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const raw = Number(new URL(request.url).searchParams.get("limit") ?? "20");
    const limit = Number.isFinite(raw) ? Math.min(Math.max(1, Math.trunc(raw)), 50) : 20;
    const runs = await store.listRecentRoutineRuns(session.userId, limit);
    const routines = await store.listRoutines(session.userId);
    const names = new Map(routines.map((r) => [r.id, r.name]));
    return cors(json({
      ok: true,
      runs: runs.map((run) => ({ ...run, routineName: names.get(run.routineId) ?? "Deleted routine" })),
    }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
