/**
 * Privy sign-in (server) for Polyagent credits v1.
 *
 * Privy is off until configured, same pattern as Polypad: if
 * NEXT_PUBLIC_PRIVY_APP_ID or PRIVY_APP_SECRET is unset, Privy endpoints
 * return 503. When configured, the server verifies the Privy access token
 * (ES256 via Privy's JWKS — Privy signs access tokens with EC P-256 keys;
 * RS256 is accepted too — issuer + audience + expiry) and, when Privy's
 * API confirms linked accounts, attaches privy_user_id to the matching
 * polyagent_users row. A verified Privy email matching an existing email
 * attaches to that row — it never creates a second user. A wallet with no
 * email creates a wallet-only user (email nullable). Merging a wallet-only
 * user into an email account later is a manual admin action; this code
 * never auto-merges.
 */

import { randomBytes, createPublicKey, verify as cryptoVerify } from "node:crypto";
import type { AccountStore, AccountUser } from "../account-store.ts";
import { createSession } from "../account.ts";

type Env = Record<string, string | undefined>;

function b64urlDecode(input: string): Buffer {
  return Buffer.from(input.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

interface Jwk {
  kty: string;
  kid?: string;
  n?: string;
  e?: string;
  crv?: string;
  x?: string;
  y?: string;
}

/**
 * JWT ES256 signatures are raw R||S (64 bytes for P-256); Node's
 * crypto.verify expects a DER-encoded ECDSA signature. Convert, following
 * DER INTEGER rules (strip leading zeroes, prepend one when the high bit
 * is set so the value stays positive).
 */
function rawEcdsaSigToDer(raw: Buffer): Buffer {
  if (raw.length !== 64) throw new Error("That Privy token did not verify.");
  const encodeInt = (value: Buffer): Buffer => {
    let start = 0;
    while (start < value.length - 1 && value[start] === 0) start++;
    let body = value.subarray(start);
    if (body[0] & 0x80) body = Buffer.concat([Buffer.from([0]), body]);
    return Buffer.concat([Buffer.from([0x02, body.length]), body]);
  };
  const r = encodeInt(raw.subarray(0, 32));
  const s = encodeInt(raw.subarray(32));
  return Buffer.concat([Buffer.from([0x30, r.length + s.length]), r, s]);
}

export interface PrivyIdentity {
  privyUserId: string;
  email: string | null;
  wallets: string[];
}

/** Verify a Privy access token and return the identity it proves. */
export async function verifyPrivyToken(
  env: Env,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PrivyIdentity> {
  const appId = env.NEXT_PUBLIC_PRIVY_APP_ID;
  const secret = env.PRIVY_APP_SECRET;
  if (!appId || !secret) throw new Error("Privy sign-in is not configured. Set NEXT_PUBLIC_PRIVY_APP_ID and PRIVY_APP_SECRET.");
  const parts = accessToken.split(".");
  if (parts.length !== 3) throw new Error("That Privy token is not a signed token.");
  let header: { kid?: string; alg?: string };
  try {
    header = JSON.parse(b64urlDecode(parts[0]).toString("utf8")) as { kid?: string; alg?: string };
  } catch {
    throw new Error("That Privy token is not a signed token.");
  }
  // Privy signs access tokens with ES256 (EC P-256). RS256 is accepted too
  // for forward compatibility; anything else is not a Privy token.
  if (header.alg !== "ES256" && header.alg !== "RS256") throw new Error("That Privy token uses an unexpected signature.");
  const jwksRes = await fetchImpl(`https://auth.privy.io/api/v1/apps/${appId}/jwks.json`);
  if (!jwksRes.ok) throw new Error("Could not check the Privy token. Try again.");
  const jwks = (await jwksRes.json()) as { keys?: Jwk[] };
  const jwk = jwks.keys?.find((k) => k.kid === header.kid) ?? jwks.keys?.[0];
  if (!jwk) throw new Error("Could not check the Privy token. Try again.");
  const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
  const signature = b64urlDecode(parts[2]);
  let ok: boolean;
  if (header.alg === "ES256") {
    if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.x || !jwk.y) throw new Error("Could not check the Privy token. Try again.");
    const key = createPublicKey({ key: jwk as never, format: "jwk" });
    ok = cryptoVerify("SHA256", signed, key, rawEcdsaSigToDer(signature));
  } else {
    if (jwk.kty !== "RSA" || !jwk.n || !jwk.e) throw new Error("Could not check the Privy token. Try again.");
    const key = createPublicKey({ key: jwk as never, format: "jwk" });
    ok = cryptoVerify("RSA-SHA256", signed, key, signature);
  }
  if (!ok) throw new Error("That Privy token did not verify.");
  let claims: { iss?: string; aud?: string; sub?: string; exp?: number; email?: string };
  try {
    claims = JSON.parse(b64urlDecode(parts[1]).toString("utf8")) as {
      iss?: string; aud?: string; sub?: string; exp?: number; email?: string;
    };
  } catch {
    throw new Error("That Privy token is not a signed token.");
  }
  // Privy issues tokens with iss exactly "privy.io" (bare, not a URL).
  if (claims.iss !== "privy.io") throw new Error("That Privy token is from the wrong issuer.");
  if (claims.aud !== appId) throw new Error("That Privy token is for a different app.");
  if (!claims.sub) throw new Error("That Privy token names no user.");
  if (typeof claims.exp === "number" && claims.exp * 1000 <= Date.now()) throw new Error("That Privy token expired. Sign in again.");
  const privyUserId = claims.sub;

  // Confirm linked accounts with Privy's API (email + embedded wallet).
  let email: string | null = typeof claims.email === "string" ? claims.email.toLowerCase() : null;
  const wallets: string[] = [];
  try {
    const basic = Buffer.from(`${appId}:${secret}`).toString("base64");
    const userRes = await fetchImpl(`https://api.privy.io/v1/users/${encodeURIComponent(privyUserId)}`, {
      headers: { authorization: `Basic ${basic}` },
    });
    if (userRes.ok) {
      const user = (await userRes.json()) as { linked_accounts?: Array<{ type?: string; address?: string; email?: string }> };
      for (const account of user.linked_accounts ?? []) {
        // Privy's EmailAccount carries the address in `address`, NOT
        // `email` ({type:"email", address:"ada@example.com"} — Privy
        // docs, "the user object"). Reading `account.email` here meant
        // identity.email was always null in production: email sign-in
        // created/backfilled no email, the balance API returned
        // email:null, and the chat hid "Get your free $5" (
        // Dec 8 + Dec 12). OAuth accounts (google_oauth, …) do carry
        // an `email` field, so accept that as a fallback. The "@"
        // check keeps a wallet address from ever posing as an email.
        const candidate =
          account.type === "email" ? (account.address ?? account.email) : account.email;
        if (candidate && candidate.includes("@")) email = candidate.toLowerCase();
        if (account.type === "wallet" && account.address) wallets.push(account.address.toLowerCase());
      }
    }
  } catch {
    // API lookup is a confirmation, not the proof — the verified token stands.
  }
  return { privyUserId, email, wallets };
}

/**
 * Look up the Privy user's verified email server-side, by Privy user id,
 * with the app secret. Returns the lowercased email only when Privy
 * reports a linked account carrying that email AND a verification
 * timestamp (verified_at / latest_verified_at / first_verified_at —
 * Privy's user object carries all three on linked accounts). Anything
 * else — Privy unconfigured, lookup error, no email linked, email
 * linked but never verified — returns null so callers fail closed.
 * Never takes an email from the client.
 */
export async function fetchPrivyVerifiedEmail(
  env: Env,
  privyUserId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const appId = env.NEXT_PUBLIC_PRIVY_APP_ID;
  const secret = env.PRIVY_APP_SECRET;
  if (!appId || !secret || !privyUserId) return null;
  try {
    const basic = Buffer.from(`${appId}:${secret}`).toString("base64");
    const userRes = await fetchImpl(`https://api.privy.io/v1/users/${encodeURIComponent(privyUserId)}`, {
      headers: { authorization: `Basic ${basic}`, "privy-app-id": appId },
    });
    if (!userRes.ok) return null;
    const user = (await userRes.json()) as {
      linked_accounts?: Array<{
        type?: string;
        address?: string;
        email?: string;
        verified_at?: number | null;
        first_verified_at?: number | null;
        latest_verified_at?: number | null;
      }>;
    };
    for (const account of user.linked_accounts ?? []) {
      const candidate =
        account.type === "email" ? (account.address ?? account.email) : account.email;
      if (!candidate || !candidate.includes("@")) continue;
      const verifiedAt =
        account.verified_at ?? account.latest_verified_at ?? account.first_verified_at;
      if (typeof verifiedAt !== "number" || verifiedAt <= 0) continue;
      return candidate.toLowerCase();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Negative-cache for self-heal lookups: a claim tap that finds no
 * verified email (wallet-only Privy account, Privy outage, email held
 * by another row) must not re-hit Privy on every tap. One lookup per
 * Privy user per window per instance; a successful backfill needs no
 * cache because the row carries the email from then on.
 */
const SELF_HEAL_RETRY_MS = 5 * 60 * 1000;
const selfHealMisses = new Map<string, number>();

/**
 * Self-heal an account row whose email is missing (rows created before
 * the Dec 12 parser fix keep email null under a persisted session, so
 * the sign-in backfill never re-runs and the trial claim 403s telling
 * the user to sign out and back in). Asks Privy for the verified email
 * and stores it — only fills a missing email, never overwrites, never
 * takes an email another account already holds. Returns the email now
 * on the row, or null when it stays missing (caller fails closed with
 * the existing message). Wallet-only accounts are unchanged: no
 * verified email at Privy means null, same as before.
 */
export async function backfillPrivyEmail(
  store: AccountStore,
  env: Env,
  user: AccountUser,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<string | null> {
  if (user.email) return user.email;
  if (!user.privyUserId) return null;
  const lastMiss = selfHealMisses.get(user.privyUserId);
  if (lastMiss !== undefined && now - lastMiss < SELF_HEAL_RETRY_MS) return null;
  const email = await fetchPrivyVerifiedEmail(env, user.privyUserId, fetchImpl);
  if (!email) {
    selfHealMisses.set(user.privyUserId, now);
    return null;
  }
  const clash = await store.getUserByEmail(email);
  if (clash && clash.id !== user.id) {
    selfHealMisses.set(user.privyUserId, now);
    return null;
  }
  await store.putUser({ ...user, email });
  selfHealMisses.delete(user.privyUserId);
  return email;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export async function privySignIn(
  store: AccountStore,
  env: Env,
  request: Request,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<Response> {
  if (!env.NEXT_PUBLIC_PRIVY_APP_ID || !env.PRIVY_APP_SECRET) {
    return json({ error: "Privy sign-in is not configured. Set NEXT_PUBLIC_PRIVY_APP_ID and PRIVY_APP_SECRET." }, 503);
  }
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  const accessToken = typeof body.accessToken === "string" ? body.accessToken : "";
  if (!accessToken) return json({ error: "Send the Privy access token." }, 400);
  let identity: PrivyIdentity;
  try {
    identity = await verifyPrivyToken(env, accessToken, fetchImpl);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "That Privy token did not verify." }, 401);
  }

  let user: AccountUser | null = await store.getUserByPrivy(identity.privyUserId);
  if (!user && identity.email) {
    user = await store.getUserByEmail(identity.email);
    if (user) {
      if (user.privyUserId && user.privyUserId !== identity.privyUserId) {
        return json({ error: "That email is already linked to a different Privy account." }, 409);
      }
      await store.setUserPrivyId(user.id, identity.privyUserId);
    }
  }
  if (!user) {
    user = {
      id: randomBytes(16).toString("hex"),
      email: identity.email,
      syncSalt: randomBytes(16).toString("base64"),
      createdAt: now,
      privyUserId: identity.privyUserId,
    };
    await store.putUser(user);
  }
  // Backfill the verified email on a returning Privy account whose row
  // has none. An account created when the identity carried no email
  // keeps email null forever otherwise: Privy access tokens carry no
  // email claim, and the API lookup above fails closed and is swallowed,
  // so a failed lookup at creation poisons the row. The trial claim
  // then 403s for a signed-in email user (Dec 8 — balance $0.00,
  // "Get your free $5" answered "needs a verified email"), and the
  // wallet auto-grant never runs for an email account. Only fill a
  // missing email, never overwrite one, and never take an email
  // another account already holds — in that case sign-in still
  // succeeds and the email stays missing.
  if (!user.email && identity.email) {
    const clash = await store.getUserByEmail(identity.email);
    if (!clash) {
      user = { ...user, email: identity.email };
      await store.putUser(user);
    }
  }
  // The Privy embedded wallet auto-links when Privy reports it for this user.
  for (const address of identity.wallets) {
    await store.linkWallet(user.id, address, now);
  }
  const session = await createSession(store, user, now);
  return json({ ok: true, ...session, privyUserId: identity.privyUserId, wallets: identity.wallets });
}
