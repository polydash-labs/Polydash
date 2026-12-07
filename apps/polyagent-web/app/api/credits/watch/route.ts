import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, requireAdmin } from "@/lib/credits/http";
import { scanChain } from "@/lib/credits/watcher";
import { BASE_CHAIN_ID, HOOD_CHAIN_ID } from "@/lib/credits/constants";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/** Admin-only watcher trigger: scan both rails from the start blocks. */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { error } = await requireAdmin(store, process.env, request);
    if (error) return cors(error);
    const outcomes = [
      ...(await scanChain(store, process.env, HOOD_CHAIN_ID)),
      ...(await scanChain(store, process.env, BASE_CHAIN_ID)),
    ];
    return cors(json({ ok: true, processed: outcomes.length, outcomes }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
