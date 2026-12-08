import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json } from "@/lib/credits/http";
import { runDueRoutines } from "@/lib/routines/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function OPTIONS() {
  return emptyCors();
}

/**
 * GET /api/routines/run — the cron entry point (see vercel.json: the
 * Vercel Cron calls this path on a schedule).
 *
 * Auth: Bearer POLYAGENT_ROUTINES_CRON_SECRET. Vercel also generates a
 * CRON_SECRET of its own for projects with cron jobs; either value is
 * accepted, so Jon can set the routine secret to Vercel's generated
 * one. When no secret is configured at all the endpoint 503s instead
 * of running anything — routines never run unauthenticated.
 *
 * This route is NOT how a user runs a routine: that is
 * POST /api/routines/[id]/run-now (session auth).
 */
function cronAuthorized(request: Request): boolean {
  const expected = process.env.POLYAGENT_ROUTINES_CRON_SECRET || process.env.CRON_SECRET || "";
  if (!expected) return false;
  const header = request.headers.get("authorization") ?? "";
  return header === `Bearer ${expected}`;
}

async function handle(request: Request) {
  try {
    if (!cronAuthorized(request)) {
      return cors(json({ error: "Routine runs are not set up yet. Set POLYAGENT_ROUTINES_CRON_SECRET." }, 503));
    }
    const store = await getAccountStore();
    const summary = await runDueRoutines(store, process.env, fetch, Date.now());
    return cors(json({ ok: true, ...summary }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
