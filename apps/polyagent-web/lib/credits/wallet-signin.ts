/**
 * Wallet-first sign-in for Polyagent credits (Polypad-style multi-wallet
 * sign-in, built into the site itself).
 *
 * The site's Privy app cannot be reconfigured right now — Privy will not
 * send dashboard sign-in codes to the operator (Dec 7, "Something went
 * wrong sending your code", then rate-limited, across 3 browsers), and
 * the decision was to leave the Privy side as is — so wallet sign-in lives here, not
 * in Privy dashboard settings. The existing Privy email sign-in is
 * untouched; this is a second door into the same session system.
 *
 * Flow: connect a wallet in the Reown AppKit modal -> fetch a one-time
 * nonce for the address -> personal_sign over the sign-in message ->
 * verify server-side -> session. The message is deliberately different
 * from the wallet-LINK message (lib/credits/wallets.ts) so a signature
 * for one can never be replayed as the other. The signature asks for
 * nothing more than proof of control — never a transaction.
 *
 * Account rules (same as the Privy flow in lib/credits/privy.ts):
 * - A wallet already linked to an account signs into THAT account.
 *   Linking is unique per address (store.linkWallet), so a wallet can
 *   never claim or merge into an account it has not proven ownership of.
 * - A wallet with no owner creates a new wallet-only user (email null).
 *   Accounts are never auto-merged.
 * - A brand-new wallet-only account gets the same $5 trial as a new
 *   email account, once, at sign-in (store.grantTrial is idempotent).
 *   The manual trial-claim endpoint stays email-only; wallet accounts
 *   already received theirs here, so they never need it.
 */

import { randomBytes } from "node:crypto";
import { isAddress, verifyMessage } from "viem";
import type { AccountStore, AccountUser } from "../account-store.ts";
import { createSession } from "../account.ts";
import { trialCents } from "./constants.ts";

export const WALLET_SIGNIN_NONCE_TTL_MS = 15 * 60 * 1000;

export function walletSignInMessage(address: string, nonce: string): string {
  return `Sign in to Polyagent (polyagent.cloud).\n\nAddress: ${address.toLowerCase()}\nNonce: ${nonce}\n\nThis signature only proves you control the wallet. It does not move funds.`;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function readAddress(body: Record<string, unknown>): string {
  return typeof body.address === "string" ? body.address.toLowerCase() : "";
}

/**
 * POST /api/credits/wallet-signin/nonce — unauthenticated on purpose:
 * a nonce is not a secret, the signature is the proof. One row per
 * address (putWalletNonce upserts), 15-minute expiry, consumed on use.
 */
export async function walletSignInNonce(store: AccountStore, request: Request, now = Date.now()): Promise<Response> {
  const address = readAddress(await readJson(request));
  if (!isAddress(address)) return json({ error: "Send a valid wallet address." }, 400);
  const nonce = randomBytes(16).toString("hex");
  await store.putWalletNonce(address, nonce, now + WALLET_SIGNIN_NONCE_TTL_MS);
  return json({ ok: true, address, nonce, message: walletSignInMessage(address, nonce) });
}

export async function walletSignIn(
  store: AccountStore,
  env: Record<string, string | undefined>,
  request: Request,
  now = Date.now(),
): Promise<Response> {
  const body = await readJson(request);
  const address = readAddress(body);
  const signature = typeof body.signature === "string" ? body.signature : "";
  if (!isAddress(address) || !signature) {
    return json({ error: "Send the wallet address and its signature." }, 400);
  }
  // Consume the nonce first: a failed verify still burns it, so a
  // harvested nonce can never be retried.
  const nonce = await store.takeWalletNonce(address, now);
  if (!nonce) return json({ error: "That sign-in request expired. Ask for a new one." }, 400);
  let valid: boolean;
  try {
    valid = await verifyMessage({
      address: address as `0x${string}`,
      message: walletSignInMessage(address, nonce),
      signature: signature as `0x${string}`,
    });
  } catch {
    return json({ error: "That signature did not verify." }, 401);
  }
  if (!valid) return json({ error: "That signature is for a different wallet." }, 401);

  let user: AccountUser | null = null;
  let isNewAccount = false;
  const ownerId = await store.getWalletOwner(address);
  if (ownerId) {
    user = await store.getUserById(ownerId);
    if (!user) {
      return json({ error: "That wallet's account is missing. Contact the Polyagent team." }, 500);
    }
  } else {
    user = {
      id: randomBytes(16).toString("hex"),
      email: null,
      syncSalt: randomBytes(16).toString("base64"),
      createdAt: now,
    };
    await store.putUser(user);
    const linked = await store.linkWallet(user.id, address, now);
    if (!linked) {
      // Lost a race: another account claimed this wallet between the
      // owner check and the link. The signature still proves control,
      // so sign into the owner — never create a second account.
      const retryOwner = await store.getWalletOwner(address);
      user = retryOwner ? await store.getUserById(retryOwner) : null;
      if (!user) return json({ error: "That wallet is already linked to another account." }, 409);
    } else {
      isNewAccount = true;
    }
  }

  // The trial is once per account and grantTrial is idempotent, so attempt
  // it on EVERY wallet sign-in, not only for brand-new accounts. A wallet
  // that signed in before the trial was enabled, or was linked before its
  // first sign-in, would otherwise never receive the $5 — and the chat
  // claim button 403s for a wallet-only account, so the tap could never
  // succeed (Dec 8). A second grant is impossible: grantTrial
  // returns false once trialGrantedAt is set.
  let trialGrantedCents = 0;
  const cents = trialCents(env);
  if (cents > 0 && (await store.grantTrial(user.id, cents, now))) trialGrantedCents = cents;
  const session = await createSession(store, user, now);
  return json({ ok: true, ...session, address, isNewAccount, trialGrantedCents });
}
