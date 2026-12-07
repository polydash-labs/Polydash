import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, readJson, requireSession } from "@/lib/credits/http";
import { processTxHash } from "@/lib/credits/watcher";
import { BASE_CHAIN_ID, HOOD_CHAIN_ID } from "@/lib/credits/constants";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * Submit a transaction hash as a hint. The Transfer log is the payment:
 * the server re-reads the receipt at confirmation depth and credits only
 * when every v1 condition holds. A replay returns the existing credit.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = await readJson(request);
    const txHash = typeof body.txHash === "string" ? body.txHash.toLowerCase() : "";
    const chainId = Number(body.chainId);
    if (!/^0x[0-9a-f]{64}$/.test(txHash)) return cors(json({ error: "Send a valid transaction hash." }, 400));
    if (chainId !== HOOD_CHAIN_ID && chainId !== BASE_CHAIN_ID) {
      return cors(json({ error: "chainId must be 4663 (Robinhood Chain) or 8453 (Base)." }, 400));
    }
    let outcomes;
    try {
      outcomes = await processTxHash(store, process.env, chainId, txHash);
    } catch (err) {
      return cors(json({ error: err instanceof Error ? `Could not read that transaction: ${err.message}` : "Could not read that transaction." }, 502));
    }
    if (outcomes.length === 0) {
      return cors(json({ ok: true, outcome: "not_found", message: "No transfer to the Polyagent treasury was found in that transaction. It may not be confirmed yet, or it was a different token." }));
    }
    return cors(json({ ok: true, outcomes }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
