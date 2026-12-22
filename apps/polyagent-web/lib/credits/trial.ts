import { json, requireSession } from "./http.ts";
import { trialCents } from "./constants.ts";
import { backfillPrivyEmail } from "./privy.ts";
import type { AccountStore } from "../account-store.ts";

/**
 * POST /api/credits/trial — first-time $5 trial grant, once per account.
 *
 * The once-per-account rule is enforced by grantTrial's trialGrantedAt
 * (idempotent: a second claim 409s). The endpoint stays email-only on
 * purpose: a wallet-only account gets the same $5 once at wallet sign-in
 * (lib/credits/wallet-signin.ts), so the manual claim never becomes a
 * one-click farm for fresh wallets.
 *
 * Two silent-failure traps this handler must NOT fall into (Dec 8):
 * the 409 already-claimed case must carry a plain message the client
 * shows (the chat client used to hide the button with no feedback at
 * all), and the 403 wallet-only case must say why instead of the
 * generic "try again" line — retrying can never fix it.
 */
export async function claimTrial(
  store: AccountStore,
  env: Record<string, string | undefined>,
  request: Request,
  now = Date.now(),
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const { session, error } = await requireSession(store, request, now);
  if (error || !session) return error ?? json({ error: "Sign in again." }, 401);
  if (!session.email) {
    // Self-heal before refusing: an account row created before the
    // Dec 12 Privy email-parser fix keeps email null under its
    // persisted session, so the sign-in backfill never re-runs. Ask
    // Privy for the verified email server-side and store it; only
    // when that finds nothing does the claim fail closed below.
    const user = await store.getUserById(session.userId);
    const healed = user ? await backfillPrivyEmail(store, env, user, fetchImpl, now) : null;
    if (!healed) {
      return json(
        { error: "We can't see a verified email on this account yet. Sign out, sign in with email once, then tap \"Get your free $5\" again. Wallet-only accounts get the free $5 automatically when they sign in with their wallet." },
        403,
      );
    }
  }
  const cents = trialCents(env);
  if (cents <= 0) return json({ error: "The trial is not enabled." }, 503);
  const granted = await store.grantTrial(session.userId, cents, now);
  if (!granted) {
    return json({ error: "This account already claimed the free $5 — top up below to keep chatting." }, 409);
  }
  const account = await store.getCreditAccount(session.userId);
  return json({ ok: true, grantedCents: cents, balanceCents: account?.balanceCents ?? cents });
}
