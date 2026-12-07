/**
 * Privy sign-in (server) for Polyagent credits v1.
 *
 * Privy is off until configured, same pattern as Polypad: if
 * NEXT_PUBLIC_PRIVY_APP_ID or PRIVY_APP_SECRET is unset, Privy endpoints
 * return 503. When configured, the server verifies the Privy access token
 * (RS256 via Privy's JWKS, issuer + audience + expiry) and, when Privy's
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
  const header = JSON.parse(b64urlDecode(parts[0]).toString("utf8")) as { kid?: string; alg?: string };
  if (header.alg !== "RS256") throw new Error("That Privy token uses an unexpected signature.");
  const jwksRes = await fetchImpl(`https://auth.privy.io/api/v1/apps/${appId}/jwks.json`);
  if (!jwksRes.ok) throw new Error("Could not check the Privy token. Try again.");
  const jwks = (await jwksRes.json()) as { keys?: Jwk[] };
  const jwk = jwks.keys?.find((k) => k.kid === header.kid) ?? jwks.keys?.[0];
  if (!jwk || jwk.kty !== "RSA" || !jwk.n || !jwk.e) throw new Error("Could not check the Privy token. Try again.");
  const key = createPublicKey({ key: jwk as never, format: "jwk" });
  const signed = Buffer.from(`${parts[0]}.${parts[1]}`);
  const ok = cryptoVerify("RSA-SHA256", signed, key, b64urlDecode(parts[2]));
  if (!ok) throw new Error("That Privy token did not verify.");
  const claims = JSON.parse(b64urlDecode(parts[1]).toString("utf8")) as {
    iss?: string; aud?: string; sub?: string; exp?: number; email?: string;
  };
  if (claims.iss !== "https://auth.privy.io") throw new Error("That Privy token is from the wrong issuer.");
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
        if (account.type === "email" && account.email) email = account.email.toLowerCase();
        if (account.type === "wallet" && account.address) wallets.push(account.address.toLowerCase());
      }
    }
  } catch {
    // API lookup is a confirmation, not the proof — the verified token stands.
  }
  return { privyUserId, email, wallets };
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
  // The Privy embedded wallet auto-links when Privy reports it for this user.
  for (const address of identity.wallets) {
    await store.linkWallet(user.id, address, now);
  }
  const session = await createSession(store, user, now);
  return json({ ok: true, ...session, privyUserId: identity.privyUserId, wallets: identity.wallets });
}
