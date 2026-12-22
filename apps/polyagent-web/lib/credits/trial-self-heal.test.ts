import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryAccountStore } from "../account-store.ts";
import { createSession } from "../account.ts";
import { claimTrial } from "./trial.ts";

// Dec 13, 2026: an account created before the Privy email-parser fix
// keeps email null under its persisted 30-day session, so tapping
// "Get your free $5" 403'd with a sign-out/sign-in dance. The claim
// now self-heals: it asks Privy server-side for the verified email
// and backfills the row before refusing. These tests mock Privy's
// user lookup; the email must come from Privy, never the client.

const NOW = 1_700_000_000_000;
const ENV = {
  POLYAGENT_CREDITS_TRIAL_CENTS: "500",
  NEXT_PUBLIC_PRIVY_APP_ID: "cmtestapp1234567890",
  PRIVY_APP_SECRET: "test-app-secret",
};

function claimRequest(sessionToken: string) {
  return new Request("https://polyagent.cloud/api/credits/trial", {
    method: "POST",
    headers: { authorization: `Bearer ${sessionToken}` },
  });
}

async function strandedAccount(did: string) {
  const store = new MemoryAccountStore();
  await store.putUser({ id: "user-1", email: null, syncSalt: "salt", createdAt: NOW, privyUserId: did });
  const { sessionToken } = await createSession(store, { id: "user-1", email: null, syncSalt: "salt" }, NOW);
  return { store, sessionToken };
}

function privyFetch(linkedAccounts: unknown, counter = { calls: 0 }): typeof fetch {
  return (async (url: string) => {
    counter.calls++;
    assert.match(String(url), /^https:\/\/api\.privy\.io\/v1\/users\//);
    return new Response(JSON.stringify({ linked_accounts: linkedAccounts }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

describe("trial claim self-heal (Dec 13, 2026: no sign-out dance)", () => {
  it("backfills the verified email from Privy and the claim proceeds", async () => {
    const { store, sessionToken } = await strandedAccount("did:privy:selfheal-ok");
    const counter = { calls: 0 };
    const fetchImpl = privyFetch(
      [{ type: "email", address: "Jon@Example.com", verified_at: 1_700_000_000, first_verified_at: 1_700_000_000, latest_verified_at: 1_700_000_000 }],
      counter,
    );

    const res = await claimTrial(store, ENV, claimRequest(sessionToken), NOW, fetchImpl);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, grantedCents: 500, balanceCents: 500 });
    assert.equal((await store.getUserById("user-1"))?.email, "jon@example.com");
    assert.equal(counter.calls, 1);

    // The row carries the email now: a second tap 409s already-claimed
    // without asking Privy again.
    const second = await claimTrial(store, ENV, claimRequest(sessionToken), NOW, fetchImpl);
    assert.equal(second.status, 409);
    assert.equal(counter.calls, 1);
  });

  it("stays 403 when Privy reports the email as never verified", async () => {
    const { store, sessionToken } = await strandedAccount("did:privy:selfheal-unverified");
    const fetchImpl = privyFetch([
      { type: "email", address: "jon@example.com", verified_at: null, first_verified_at: null, latest_verified_at: null },
    ]);

    const res = await claimTrial(store, ENV, claimRequest(sessionToken), NOW, fetchImpl);
    assert.equal(res.status, 403);
    assert.match(((await res.json()) as { error?: string }).error ?? "", /verified email/);
    assert.equal((await store.getUserById("user-1"))?.email, null);
    assert.equal((await store.getCreditAccount("user-1"))?.balanceCents, undefined);
  });

  it("stays 403 when Privy has no email linked (wallet-only unchanged)", async () => {
    const { store, sessionToken } = await strandedAccount("did:privy:selfheal-wallet-only");
    const counter = { calls: 0 };
    const fetchImpl = privyFetch(
      [{ type: "wallet", address: "0xAbCDEF1234567890abcdef1234567890ABCDEF12", verified_at: 1_700_000_000 }],
      counter,
    );

    const res = await claimTrial(store, ENV, claimRequest(sessionToken), NOW, fetchImpl);
    assert.equal(res.status, 403);
    assert.equal((await store.getUserById("user-1"))?.email, null);

    // Repeated taps inside the window do not re-hit Privy.
    const again = await claimTrial(store, ENV, claimRequest(sessionToken), NOW + 60_000, fetchImpl);
    assert.equal(again.status, 403);
    assert.equal(counter.calls, 1);
  });

  it("stays 403 when the Privy lookup errors", async () => {
    const { store, sessionToken } = await strandedAccount("did:privy:selfheal-error");
    const fetchImpl = (async () => {
      throw new Error("network down");
    }) as typeof fetch;

    const res = await claimTrial(store, ENV, claimRequest(sessionToken), NOW, fetchImpl);
    assert.equal(res.status, 403);
    assert.equal((await store.getUserById("user-1"))?.email, null);
  });

  it("never takes an email another account already holds", async () => {
    const { store, sessionToken } = await strandedAccount("did:privy:selfheal-clash");
    await store.putUser({ id: "user-2", email: "jon@example.com", syncSalt: "salt", createdAt: NOW });
    const fetchImpl = privyFetch([
      { type: "email", address: "jon@example.com", verified_at: 1_700_000_000 },
    ]);

    const res = await claimTrial(store, ENV, claimRequest(sessionToken), NOW, fetchImpl);
    assert.equal(res.status, 403);
    assert.equal((await store.getUserById("user-1"))?.email, null);
    assert.equal((await store.getUserById("user-2"))?.email, "jon@example.com");
  });

  it("does not call Privy for an account with no Privy id", async () => {
    const store = new MemoryAccountStore();
    await store.putUser({ id: "user-1", email: null, syncSalt: "salt", createdAt: NOW });
    const { sessionToken } = await createSession(store, { id: "user-1", email: null, syncSalt: "salt" }, NOW);
    const counter = { calls: 0 };

    const res = await claimTrial(store, ENV, claimRequest(sessionToken), NOW, privyFetch([], counter));
    assert.equal(res.status, 403);
    assert.equal(counter.calls, 0);
  });
});
