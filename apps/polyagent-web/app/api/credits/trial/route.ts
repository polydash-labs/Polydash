import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, requireSession } from "@/lib/credits/http";
import { trialCents } from "@/lib/credits/constants";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * First-time trial grant: once per verified email, amount from
 * POLYAGENT_CREDITS_TRIAL_CENTS (default 0 — off unless Jon sets it; Jon set 500, $5 once per account, Dec 7, 2026).
 * Wallet-only accounts (no verified email) get no trial HERE — they are
 * granted the same $5 once at wallet sign-in (lib/credits/wallet-signin.ts),
 * so this endpoint staying email-only never short-changes them.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    if (!session.email) return cors(json({ error: "The trial is only for accounts with a verified email." }, 403));
    const cents = trialCents(process.env);
    if (cents <= 0) return cors(json({ error: "The trial is not enabled." }, 503));
    const granted = await store.grantTrial(session.userId, cents, Date.now());
    if (!granted) return cors(json({ error: "The trial was already granted to this account." }, 409));
    const account = await store.getCreditAccount(session.userId);
    return cors(json({ ok: true, grantedCents: cents, balanceCents: account?.balanceCents ?? cents }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
