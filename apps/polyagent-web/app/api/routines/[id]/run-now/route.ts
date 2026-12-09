import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, requireSession } from "@/lib/credits/http";
import { runOneRoutineNow } from "@/lib/routines/runner";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/routines/[id]/run-now — run one routine right away, from the
 * user's own button. Same metering and safety as a scheduled run, and it
 * does not move the schedule: the next scheduled run is unchanged.
 */
export async function POST(request: Request, ctx: Ctx) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const { id } = await ctx.params;
    const result = await runOneRoutineNow(store, process.env, session.userId, id, fetch, Date.now());
    if ("error" in result) return cors(json({ error: result.error }, 400));
    return cors(json({ ok: true, run: result.run }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
