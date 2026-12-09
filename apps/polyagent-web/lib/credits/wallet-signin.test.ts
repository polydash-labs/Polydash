import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { MemoryAccountStore } from "../account-store.ts";
import { bearerSession } from "../account.ts";
import {
  WALLET_SIGNIN_NONCE_TTL_MS,
  walletSignIn,
  walletSignInMessage,
  walletSignInNonce,
} from "./wallet-signin.ts";
import { walletNonceMessage } from "./wallets.ts";

const TRIAL_ENV = { POLYAGENT_CREDITS_TRIAL_CENTS: "500" };
const NO_TRIAL_ENV: Record<string, string | undefined> = {};

function post(path: string, body: unknown): Request {
  return new Request(`https://polyagent.cloud${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function requestNonce(store: MemoryAccountStore, address: string, now = Date.now()) {
  const res = await walletSignInNonce(store, post("/api/credits/wallet-signin/nonce", { address }), now);
  return { res, body: (await res.json()) as { ok?: boolean; address?: string; nonce?: string; message?: string; error?: string } };
}

async function verify(
  store: MemoryAccountStore,
  env: Record<string, string | undefined>,
  address: string,
  signature: string,
  now = Date.now(),
) {
  const res = await walletSignIn(store, env, post("/api/credits/wallet-signin/verify", { address, signature }), now);
  return { res, body: (await res.json()) as Record<string, unknown> };
}

/** Full nonce -> sign -> verify round trip for one wallet. */
async function signInFlow(
  store: MemoryAccountStore,
  env: Record<string, string | undefined>,
  account: ReturnType<typeof privateKeyToAccount>,
  now = Date.now(),
) {
  const { res: nonceRes, body: nonceBody } = await requestNonce(store, account.address, now);
  assert.equal(nonceRes.status, 200, `nonce failed: ${nonceBody.error}`);
  const signature = await account.signMessage({ message: nonceBody.message as string });
  return verify(store, env, account.address, signature, now);
}

describe("wallet sign-in", () => {
  it("issues a nonce without a session, with a sign-in message naming the address", async () => {
    const store = new MemoryAccountStore();
    const account = privateKeyToAccount(generatePrivateKey());
    const { res, body } = await requestNonce(store, account.address);
    assert.equal(res.status, 200);
    assert.equal(body.address, account.address.toLowerCase());
    assert.ok(body.nonce && body.nonce.length >= 16);
    assert.ok((body.message ?? "").includes("Sign in to Polyagent"));
    assert.ok((body.message ?? "").includes(account.address.toLowerCase()));
    assert.ok((body.message ?? "").includes(body.nonce as string));
    // A sign-in signature must never double as a link signature.
    assert.notEqual(walletSignInMessage(account.address, body.nonce as string), walletNonceMessage(body.nonce as string));
  });

  it("rejects an invalid address for the nonce and the verify step", async () => {
    const store = new MemoryAccountStore();
    const nonceRes = await walletSignInNonce(store, post("/api/credits/wallet-signin/nonce", { address: "nope" }));
    assert.equal(nonceRes.status, 400);
    const { res } = await verify(store, TRIAL_ENV, "nope", "0x1234");
    assert.equal(res.status, 400);
  });

  it("creates a wallet-only user, a working session, and grants the $5 trial once", async () => {
    const store = new MemoryAccountStore();
    const account = privateKeyToAccount(generatePrivateKey());
    const { res, body } = await signInFlow(store, TRIAL_ENV, account);
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.isNewAccount, true);
    assert.equal(body.email, null);
    assert.equal(body.address, account.address.toLowerCase());
    assert.equal(body.trialGrantedCents, 500);
    const session = await bearerSession(
      store,
      new Request("https://polyagent.cloud/api/credits/balance", {
        headers: { authorization: `Bearer ${body.sessionToken as string}` },
      }),
    );
    assert.ok(session);
    assert.equal(session?.userId, body.userId);
    assert.equal(session?.email, null);
    const creditAccount = await store.getCreditAccount(body.userId as string);
    assert.equal(creditAccount?.balanceCents, 500);
    assert.notEqual(creditAccount?.trialGrantedAt, null);
    const wallets = await store.getWallets(body.userId as string);
    assert.deepEqual(wallets.map((w) => w.address), [account.address.toLowerCase()]);
  });

  it("signs a returning wallet into the same account with no second trial", async () => {
    const store = new MemoryAccountStore();
    const account = privateKeyToAccount(generatePrivateKey());
    const first = await signInFlow(store, TRIAL_ENV, account);
    assert.equal(first.res.status, 200);
    const second = await signInFlow(store, TRIAL_ENV, account);
    assert.equal(second.res.status, 200);
    assert.equal(second.body.userId, first.body.userId);
    assert.equal(second.body.isNewAccount, false);
    assert.equal(second.body.trialGrantedCents, 0);
    const creditAccount = await store.getCreditAccount(first.body.userId as string);
    assert.equal(creditAccount?.balanceCents, 500);
  });

  it("grants no trial when the trial is off", async () => {
    const store = new MemoryAccountStore();
    const account = privateKeyToAccount(generatePrivateKey());
    const { res, body } = await signInFlow(store, NO_TRIAL_ENV, account);
    assert.equal(res.status, 200);
    assert.equal(body.trialGrantedCents, 0);
    // No trial, no credit yet: the credit account row is created on
    // first balance load, not at sign-in.
    assert.equal(await store.getCreditAccount(body.userId as string), null);
  });

  it("rejects a signature over a different message", async () => {
    const store = new MemoryAccountStore();
    const account = privateKeyToAccount(generatePrivateKey());
    const { body: nonceBody } = await requestNonce(store, account.address);
    const wrong = await account.signMessage({ message: "sign something else" });
    const { res } = await verify(store, TRIAL_ENV, account.address, wrong);
    assert.equal(res.status, 401);
    assert.ok(nonceBody.message);
  });

  it("rejects a signature made by a different wallet", async () => {
    const store = new MemoryAccountStore();
    const account = privateKeyToAccount(generatePrivateKey());
    const other = privateKeyToAccount(generatePrivateKey());
    const { body: nonceBody } = await requestNonce(store, account.address);
    const signature = await other.signMessage({ message: nonceBody.message as string });
    const { res } = await verify(store, TRIAL_ENV, account.address, signature);
    assert.equal(res.status, 401);
  });

  it("rejects a replayed nonce", async () => {
    const store = new MemoryAccountStore();
    const account = privateKeyToAccount(generatePrivateKey());
    const { body: nonceBody } = await requestNonce(store, account.address);
    const signature = await account.signMessage({ message: nonceBody.message as string });
    const first = await verify(store, TRIAL_ENV, account.address, signature);
    assert.equal(first.res.status, 200);
    const replay = await verify(store, TRIAL_ENV, account.address, signature);
    assert.equal(replay.res.status, 400);
    assert.match(String(replay.body.error ?? ""), /expired/);
  });

  it("rejects an expired nonce", async () => {
    const store = new MemoryAccountStore();
    const account = privateKeyToAccount(generatePrivateKey());
    const issuedAt = 1_000_000;
    const { body: nonceBody } = await requestNonce(store, account.address, issuedAt);
    const signature = await account.signMessage({ message: nonceBody.message as string });
    const { res } = await verify(store, TRIAL_ENV, account.address, signature, issuedAt + WALLET_SIGNIN_NONCE_TTL_MS + 1);
    assert.equal(res.status, 400);
  });

  it("signs a wallet linked to an email account into that account, never a second user", async () => {
    const store = new MemoryAccountStore();
    const account = privateKeyToAccount(generatePrivateKey());
    const userId = "user-email-1";
    await store.putUser({ id: userId, email: "holder@example.com", syncSalt: "salt", createdAt: 1 });
    assert.equal(await store.linkWallet(userId, account.address, 1), true);
    const { res, body } = await signInFlow(store, TRIAL_ENV, account);
    assert.equal(res.status, 200);
    assert.equal(body.userId, userId);
    assert.equal(body.email, "holder@example.com");
    assert.equal(body.isNewAccount, false);
    // Dec 8, 2026: the trial is attempted on every wallet sign-in, not
    // only for brand-new accounts — this account never got one, so the
    // first wallet sign-in grants it. A repeat sign-in grants nothing.
    assert.equal(body.trialGrantedCents, 500);
    const again = await signInFlow(store, TRIAL_ENV, account);
    assert.equal(again.res.status, 200);
    assert.equal(again.body.trialGrantedCents, 0);
    // No second user row was created for the wallet.
    assert.equal((await store.getUserByEmail("holder@example.com"))?.id, userId);
  });

  it("requires a signature", async () => {
    const store = new MemoryAccountStore();
    const account = privateKeyToAccount(generatePrivateKey());
    await requestNonce(store, account.address);
    const { res } = await verify(store, TRIAL_ENV, account.address, "");
    assert.equal(res.status, 400);
  });
});
