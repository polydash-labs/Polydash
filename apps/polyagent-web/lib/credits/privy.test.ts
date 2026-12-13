import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { MemoryAccountStore } from "../account-store.ts";
import { privySignIn, verifyPrivyToken } from "./privy.ts";
import { claimTrial } from "./trial.ts";

// Privy signs access tokens with ES256 (EC P-256) and issues them with
// iss "privy.io" — see docs.privy.io access tokens. These tests mint tokens
// locally against a generated keypair and a mocked JWKS fetch, so they
// prove the verifier accepts a genuine Privy-shaped token and still
// rejects everything else. The live JWKS for the real app publishes EC
// P-256 ES256 keys only (checked 2026-12-07).

const APP_ID = "cmtestapp1234567890";
const SECRET = "test-app-secret";
const ENV = { NEXT_PUBLIC_PRIVY_APP_ID: APP_ID, PRIVY_APP_SECRET: SECRET };
const DID = "did:privy:cmtestuser1";
const NOW = 1_700_000_000_000;

function b64url(input: Buffer): string {
  return input.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function claims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: "privy.io",
    aud: APP_ID,
    sub: DID,
    sid: "test-session-1",
    iat: Math.floor(Date.now() / 1000) - 60,
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...overrides,
  };
}

function jwt(header: Record<string, unknown>, payload: Record<string, unknown>, signature: Buffer): string {
  return [
    b64url(Buffer.from(JSON.stringify(header), "utf8")),
    b64url(Buffer.from(JSON.stringify(payload), "utf8")),
    b64url(signature),
  ].join(".");
}

const ecKeys = generateKeyPairSync("ec", { namedCurve: "P-256" });
const ecJwk = {
  ...(ecKeys.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
  kid: "ec-key-1",
  use: "sig",
  alg: "ES256",
};
const ecKeys2 = generateKeyPairSync("ec", { namedCurve: "P-256" });
const ecJwk2 = {
  ...(ecKeys2.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
  kid: "ec-key-2",
  use: "sig",
  alg: "ES256",
};

const rsaKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const rsaJwk = {
  ...(rsaKeys.publicKey.export({ format: "jwk" }) as Record<string, unknown>),
  kid: "rsa-key-1",
  use: "sig",
  alg: "RS256",
};

function es256Token(payload: Record<string, unknown> = {}, kid = "ec-key-1"): string {
  const header = { alg: "ES256", kid, typ: "JWT" };
  const signingInput = `${b64url(Buffer.from(JSON.stringify(header), "utf8"))}.${b64url(Buffer.from(JSON.stringify(claims(payload)), "utf8"))}`;
  const signature = cryptoSign("SHA256", Buffer.from(signingInput, "utf8"), {
    key: kid === "ec-key-2" ? ecKeys2.privateKey : ecKeys.privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${b64url(signature)}`;
}

function rs256Token(payload: Record<string, unknown> = {}): string {
  const header = { alg: "RS256", kid: "rsa-key-1", typ: "JWT" };
  const signingInput = `${b64url(Buffer.from(JSON.stringify(header), "utf8"))}.${b64url(Buffer.from(JSON.stringify(claims(payload)), "utf8"))}`;
  const signature = cryptoSign("RSA-SHA256", Buffer.from(signingInput, "utf8"), rsaKeys.privateKey);
  return `${signingInput}.${b64url(signature)}`;
}

function mockFetch(jwks: unknown, user: unknown = null) {
  return (async (url: unknown) => {
    const u = String(url);
    if (u.includes("/jwks.json")) {
      return { ok: true, json: async () => jwks } as never;
    }
    if (u.includes("/v1/users/")) {
      if (user) return { ok: true, json: async () => user } as never;
      return { ok: false, json: async () => ({}) } as never;
    }
    throw new Error(`unexpected fetch ${u}`);
  }) as typeof fetch;
}

// Privy's REAL linked-account shape (docs.privy.io, "the user object"):
// an EmailAccount is {type:"email", address:"…"} — there is no `email`
// field. This mock used to say {type:"email", email:"…"}, so every
// backfill test passed while production never saw an email and the
// "Get your free $5" button stayed hidden (Jon, Dec 8 + Dec 12, 2026).
const LINKED_USER = {
  linked_accounts: [
    { type: "email", address: "Jon@Example.com" },
    { type: "wallet", address: "0xAbCDEF1234567890abcdef1234567890ABCDEF12" },
  ],
};

describe("verifyPrivyToken", () => {
  it("accepts a genuine ES256 Privy token and reads the linked accounts", async () => {
    const identity = await verifyPrivyToken(
      ENV,
      es256Token(),
      mockFetch({ keys: [ecJwk, ecJwk2] }, LINKED_USER),
    );
    assert.equal(identity.privyUserId, DID);
    assert.equal(identity.email, "jon@example.com");
    assert.deepEqual(identity.wallets, ["0xabcdef1234567890abcdef1234567890abcdef12"]);
  });

  it("selects the JWKS key by kid, not the first key", async () => {
    const identity = await verifyPrivyToken(
      ENV,
      es256Token({}, "ec-key-2"),
      mockFetch({ keys: [ecJwk, ecJwk2] }, LINKED_USER),
    );
    assert.equal(identity.privyUserId, DID);
  });

  it("still accepts an RS256 token", async () => {
    const identity = await verifyPrivyToken(ENV, rs256Token(), mockFetch({ keys: [rsaJwk] }, LINKED_USER));
    assert.equal(identity.privyUserId, DID);
  });

  it("rejects a non-Privy algorithm before any verification", async () => {
    const header = { alg: "HS256", kid: "ec-key-1", typ: "JWT" };
    const token = jwt(header, claims(), Buffer.from("fakesig"));
    await assert.rejects(
      verifyPrivyToken(ENV, token, mockFetch({ keys: [ecJwk] })),
      /unexpected signature/,
    );
  });

  it("rejects a token whose payload was tampered with after signing", async () => {
    const good = es256Token().split(".");
    const tampered = jwt({ alg: "ES256", kid: "ec-key-1", typ: "JWT" }, claims({ sub: "did:privy:attacker" }), Buffer.from(good[2], "base64url"));
    await assert.rejects(
      verifyPrivyToken(ENV, tampered, mockFetch({ keys: [ecJwk] })),
      /did not verify/,
    );
  });

  it("rejects a token signed by a different key than the JWKS publishes", async () => {
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const header = { alg: "ES256", kid: "ec-key-1", typ: "JWT" };
    const signingInput = `${b64url(Buffer.from(JSON.stringify(header), "utf8"))}.${b64url(Buffer.from(JSON.stringify(claims()), "utf8"))}`;
    const signature = cryptoSign("SHA256", Buffer.from(signingInput, "utf8"), {
      key: other.privateKey,
      dsaEncoding: "ieee-p1363",
    });
    const token = `${signingInput}.${b64url(signature)}`;
    await assert.rejects(
      verifyPrivyToken(ENV, token, mockFetch({ keys: [ecJwk] })),
      /did not verify/,
    );
  });

  it("rejects the old https issuer — Privy issues iss privy.io", async () => {
    await assert.rejects(
      verifyPrivyToken(ENV, es256Token({ iss: "https://auth.privy.io" }), mockFetch({ keys: [ecJwk] })),
      /wrong issuer/,
    );
  });

  it("rejects a token for a different app", async () => {
    await assert.rejects(
      verifyPrivyToken(ENV, es256Token({ aud: "cmotherapp" }), mockFetch({ keys: [ecJwk] })),
      /different app/,
    );
  });

  it("rejects an expired token", async () => {
    await assert.rejects(
      verifyPrivyToken(
        ENV,
        es256Token({ exp: Math.floor(Date.now() / 1000) - 60 }),
        mockFetch({ keys: [ecJwk] }),
      ),
      /expired/,
    );
  });

  it("rejects a value that is not a three-part JWT", async () => {
    await assert.rejects(verifyPrivyToken(ENV, "not-a-token", mockFetch({ keys: [ecJwk] })), /not a signed token/);
  });

  it("rejects an ES256 token when the JWKS has no EC key", async () => {
    await assert.rejects(
      verifyPrivyToken(ENV, es256Token(), mockFetch({ keys: [rsaJwk] })),
      /Could not check/,
    );
  });

  it("fails closed when the JWKS cannot be fetched", async () => {
    const failing = (async () => ({ ok: false, json: async () => ({}) }) as unknown) as typeof fetch;
    await assert.rejects(verifyPrivyToken(ENV, es256Token(), failing), /Could not check/);
  });

  it("throws when Privy is not configured", async () => {
    await assert.rejects(verifyPrivyToken({}, es256Token(), mockFetch({ keys: [ecJwk] })), /not configured/);
  });
});

function sessionRequest(accessToken?: string): Request {
  return new Request("https://polyagent.cloud/api/credits/privy/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(accessToken === undefined ? {} : { accessToken }),
  });
}

describe("privySignIn", () => {
  it("exchanges a valid ES256 token for a session and links the Privy wallet", async () => {
    const store = new MemoryAccountStore();
    const res = await privySignIn(store, ENV, sessionRequest(es256Token()), mockFetch({ keys: [ecJwk] }, LINKED_USER), NOW);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok?: boolean; sessionToken?: string; privyUserId?: string; wallets?: string[] };
    assert.equal(body.ok, true);
    assert.equal(typeof body.sessionToken, "string");
    assert.equal(body.privyUserId, DID);
    assert.deepEqual(body.wallets, ["0xabcdef1234567890abcdef1234567890abcdef12"]);
    const user = await store.getUserByPrivy(DID);
    assert.ok(user);
    assert.equal(user.email, "jon@example.com");
  });

  it("attaches to the existing user when the Privy email already has an account", async () => {
    const store = new MemoryAccountStore();
    await store.putUser({ id: "user-1", email: "jon@example.com", syncSalt: "salt", createdAt: NOW });
    const res = await privySignIn(store, ENV, sessionRequest(es256Token()), mockFetch({ keys: [ecJwk] }, LINKED_USER), NOW);
    assert.equal(res.status, 200);
    const user = await store.getUserById("user-1");
    assert.equal(user?.privyUserId, DID);
    assert.equal(store.users.size, 1);
  });

  it("returns 401 for a token that does not verify", async () => {
    const store = new MemoryAccountStore();
    const parts = es256Token().split(".");
    // Flip the FIRST base64url char (six real bits of R), not the last:
    // the last char of a 64-byte raw ES256 signature carries only two real
    // bits, so flipping it can leave the decoded bytes unchanged and the
    // signature still verifies — that made this test flaky (~1 in 4 runs).
    const badSig = (parts[2].startsWith("A") ? "B" : "A") + parts[2].slice(1);
    const res = await privySignIn(store, ENV, sessionRequest(`${parts[0]}.${parts[1]}.${badSig}`), mockFetch({ keys: [ecJwk] }), NOW);
    assert.equal(res.status, 401);
    const body = (await res.json()) as { error?: string };
    assert.match(body.error ?? "", /did not verify/);
    const garbage = await privySignIn(store, ENV, sessionRequest("bad.token.here"), mockFetch({ keys: [ecJwk] }), NOW);
    assert.equal(garbage.status, 401);
    const garbageBody = (await garbage.json()) as { error?: string };
    assert.equal(garbageBody.error, "That Privy token is not a signed token.");
  });

  it("returns 400 with no access token and 503 when Privy is not configured", async () => {
    const store = new MemoryAccountStore();
    const noToken = await privySignIn(store, ENV, sessionRequest(), mockFetch({ keys: [ecJwk] }), NOW);
    assert.equal(noToken.status, 400);
    const noEnv = await privySignIn(store, {}, sessionRequest(es256Token()), mockFetch({ keys: [ecJwk] }), NOW);
    assert.equal(noEnv.status, 503);
  });
});

describe("privySignIn email backfill (Dec 8, 2026: trial 403 for a signed-in email user)", () => {
  it("fills a missing email on a returning Privy account, so the trial claim can see it", async () => {
    const store = new MemoryAccountStore();
    await store.putUser({ id: "user-1", email: null, syncSalt: "salt", createdAt: NOW, privyUserId: DID });
    const res = await privySignIn(store, ENV, sessionRequest(es256Token()), mockFetch({ keys: [ecJwk] }, LINKED_USER), NOW);
    assert.equal(res.status, 200);
    const user = await store.getUserById("user-1");
    assert.equal(user?.email, "jon@example.com");
    assert.equal(user?.privyUserId, DID);
    assert.equal(store.users.size, 1);
  });

  it("creates a brand-new email sign-in WITH its email (address field, Dec 12 regression)", async () => {
    // The Dec 12 bug end to end: Privy returns the email in `address`,
    // the parser read `email`, so a fresh email account was stored with
    // email null and chat hid the trial button. A new sign-in must land
    // with the email on the row.
    const store = new MemoryAccountStore();
    const res = await privySignIn(store, ENV, sessionRequest(es256Token()), mockFetch({ keys: [ecJwk] }, LINKED_USER), NOW);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { email?: string | null };
    assert.equal(body.email, "jon@example.com");
    assert.equal((await store.getUserByEmail("jon@example.com"))?.privyUserId, DID);
  });

  it("never overwrites an email the account already has", async () => {
    const store = new MemoryAccountStore();
    await store.putUser({ id: "user-1", email: "old@example.com", syncSalt: "salt", createdAt: NOW, privyUserId: DID });
    const res = await privySignIn(store, ENV, sessionRequest(es256Token()), mockFetch({ keys: [ecJwk] }, LINKED_USER), NOW);
    assert.equal(res.status, 200);
    assert.equal((await store.getUserById("user-1"))?.email, "old@example.com");
  });

  it("leaves the email missing when the identity carries none, and still signs in", async () => {
    const store = new MemoryAccountStore();
    await store.putUser({ id: "user-1", email: null, syncSalt: "salt", createdAt: NOW, privyUserId: DID });
    const walletOnly = { linked_accounts: [{ type: "wallet", address: "0xAbCDEF1234567890abcdef1234567890ABCDEF12" }] };
    const res = await privySignIn(store, ENV, sessionRequest(es256Token()), mockFetch({ keys: [ecJwk] }, walletOnly), NOW);
    assert.equal(res.status, 200);
    assert.equal((await store.getUserById("user-1"))?.email, null);
  });

  it("never takes an email another account already holds, and still signs in", async () => {
    const store = new MemoryAccountStore();
    await store.putUser({ id: "user-1", email: null, syncSalt: "salt", createdAt: NOW, privyUserId: DID });
    await store.putUser({ id: "user-2", email: "jon@example.com", syncSalt: "salt", createdAt: NOW });
    const res = await privySignIn(store, ENV, sessionRequest(es256Token()), mockFetch({ keys: [ecJwk] }, LINKED_USER), NOW);
    assert.equal(res.status, 200);
    assert.equal((await store.getUserById("user-1"))?.email, null);
    assert.equal((await store.getUserById("user-2"))?.email, "jon@example.com");
  });

  it("a backfilled account can then claim the $5 — the full Dec 8 chain", async () => {
    const store = new MemoryAccountStore();
    await store.putUser({ id: "user-1", email: null, syncSalt: "salt", createdAt: NOW, privyUserId: DID });
    const signIn = await privySignIn(store, ENV, sessionRequest(es256Token()), mockFetch({ keys: [ecJwk] }, LINKED_USER), NOW);
    assert.equal(signIn.status, 200);
    const { sessionToken } = (await signIn.json()) as { sessionToken?: string };
    assert.equal(typeof sessionToken, "string");
    const claim = await claimTrial(
      store,
      { POLYAGENT_CREDITS_TRIAL_CENTS: "500" },
      new Request("https://polyagent.cloud/api/credits/trial", {
        method: "POST",
        headers: { authorization: `Bearer ${sessionToken}` },
      }),
      NOW,
    );
    assert.equal(claim.status, 200);
    assert.deepEqual(await claim.json(), { ok: true, grantedCents: 500, balanceCents: 500 });
  });
});
