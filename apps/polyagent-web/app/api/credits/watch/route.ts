import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { cronAuthorized, json, requireAdmin } from "@/lib/credits/http";
import { scanChain } from "@/lib/credits/watcher";
import { HOOD_CHAIN_ID } from "@/lib/credits/constants";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * Watcher trigger: scan the Hood rails from the start blocks.
 *
 * Auth is admin session OR Vercel Cron (Bearer cron secret — see
 * cronAuthorized in http.ts). Vercel Cron calls GET on the schedule in
 * vercel.json (every minute — the native-ETH scan window is 2,000 blocks
 * at ~10 blocks/sec, so the cadence must stay under ~3 minutes or ETH
 * payments fall out of the window), so /credits/pay auto-detects
 * payments without the user pasting a hash; an admin can also trigger a
 * scan by hand with POST from the admin page. The scan is idempotent —
 * replays return the existing credit, never a double credit.
 */
async function handle(request: Request) {
  try {
    const store = await getAccountStore();
    if (!cronAuthorized(process.env, request)) {
      const { error } = await requireAdmin(store, process.env, request);
      if (error) return cors(error);
    }
    // Return any reserve holds orphaned by an instance that died
    // mid-reply (30 minutes is far past the longest hosted turn).
    const swept = await store.sweepStaleReserves(30 * 60 * 1000, Date.now());
    const outcomes = await scanChain(store, process.env, HOOD_CHAIN_ID);
    return cors(json({ ok: true, processed: outcomes.length, outcomes, sweptReserves: swept }));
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
