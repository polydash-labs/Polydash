import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { claimTrial } from "@/lib/credits/trial";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * First-time trial grant: once per verified email, amount from
 * POLYAGENT_CREDITS_TRIAL_CENTS (default 0 — off unless configured; production sets 500, $5 once per account, product decision Dec 7, 2026).
 * Wallet-only accounts (no verified email) get no trial HERE — they are
 * granted the same $5 once at wallet sign-in (lib/credits/wallet-signin.ts),
 * so this endpoint staying email-only never short-changes them.
 * The claim handler lives in lib/credits/trial.ts (unit-tested there).
 */
export async function POST(request: Request) {
  try {
    return cors(await claimTrial(await getAccountStore(), process.env, request));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
