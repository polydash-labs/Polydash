import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, requireSession } from "@/lib/credits/http";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

type Ctx = { params: Promise<{ id: string }> };

function limitOf(request: Request): number {
  const raw = Number(new URL(request.url).searchParams.get("limit") ?? "20");
  if (!Number.isFinite(raw)) return 20;
  return Math.min(Math.max(1, Math.trunc(raw)), 50);
}

/** GET /api/routines/[id]/runs — run history for one routine, newest first. */
export async function GET(request: Request, ctx: Ctx) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const { id } = await ctx.params;
    const routine = await store.getRoutine(session.userId, id);
    if (!routine) return cors(json({ error: "That routine does not exist." }, 404));
    const runs = await store.listRoutineRuns(session.userId, id, limitOf(request));
    return cors(json({ ok: true, runs }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
