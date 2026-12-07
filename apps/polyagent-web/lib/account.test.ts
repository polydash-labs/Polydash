import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryAccountStore, getAccountStore, resetAccountStoreForTests } from "./account-store.ts";
import { deleteSyncedSecrets, pullBlobs, pushBlobs, requestMagicLink, verifyCode } from "./account.ts";

// Dev delivery needs BOTH the flag AND a non-production NODE_ENV.
const env = { POLYAGENT_AUTH_DEV: "1", NODE_ENV: "development" };

function post(body: unknown, token?: string): Request {
  return new Request("https://polyagent.cloud/api/account/verify", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
}

describe("accounts", () => {
  it("signs in with a dev code and does not store the plaintext code", async () => {
    const store = new MemoryAccountStore();
    const requested = await requestMagicLink(store, env, post({ email: "Ada@Example.com" }), 1_000);
    const payload = await requested.json() as { devCode: string; delivery: string };
    assert.equal(payload.delivery, "dev");
    assert.match(payload.devCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    for (const row of store.codes.values()) assert.equal(row.email, "ada@example.com");
    assert.equal([...store.codes.keys()].some((hash) => hash.includes(payload.devCode)), false);
    const verified = await verifyCode(store, post({ email: "ada@example.com", code: payload.devCode.toLowerCase() }), 2_000);
    const session = await verified.json() as { sessionToken: string; syncSalt: string };
    assert.ok(session.sessionToken);
    assert.ok(session.syncSalt);
    const again = await verifyCode(store, post({ email: "ada@example.com", code: payload.devCode }), 2_000);
    assert.equal(again.status, 401);
  });

  it("refuses to send codes in production when email is not configured", async () => {
    const store = new MemoryAccountStore();
    const response = await requestMagicLink(store, { NODE_ENV: "production" }, post({ email: "a@b.co" }), 1_000);
    assert.equal(response.status, 503);
  });

  it("never returns a dev code in production, even with the flag set", async () => {
    const store = new MemoryAccountStore();
    const response = await requestMagicLink(store, { POLYAGENT_AUTH_DEV: "1", NODE_ENV: "production" }, post({ email: "a@b.co" }), 1_000);
    assert.equal(response.status, 503);
    const body = await response.json() as Record<string, unknown>;
    assert.equal("devCode" in body, false);
  });

  it("rate-limits magic-link codes at 5 per hour per email, in the store", async () => {
    const store = new MemoryAccountStore();
    let last: Response | null = null;
    for (let i = 0; i < 6; i++) {
      last = await requestMagicLink(store, env, post({ email: "spam@b.co" }), 1_000 + i * 1000);
    }
    assert.equal(last?.status, 429);
    assert.equal(await store.recordCodeRequest("spam@b.co", 2_000), false);
    // A different email is unaffected, and the window resets after an hour.
    assert.equal(await store.recordCodeRequest("other@b.co", 2_000), true);
    assert.equal(await store.recordCodeRequest("spam@b.co", 3_700_000), true);
  });

  it("fails closed in production when no database URL is set", async () => {
    const savedNodeEnv = process.env.NODE_ENV;
    const savedPoly = process.env.POLYAGENT_DATABASE_URL;
    const savedDb = process.env.DATABASE_URL;
    try {
      process.env.NODE_ENV = "production";
      delete process.env.POLYAGENT_DATABASE_URL;
      delete process.env.DATABASE_URL;
      resetAccountStoreForTests();
      await assert.rejects(getAccountStore(), /not configured/);
    } finally {
      if (savedNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = savedNodeEnv;
      if (savedPoly === undefined) delete process.env.POLYAGENT_DATABASE_URL; else process.env.POLYAGENT_DATABASE_URL = savedPoly;
      if (savedDb === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = savedDb;
      resetAccountStoreForTests();
    }
  });

  it("stores ciphertext only and keeps a newer blob", async () => {
    const store = new MemoryAccountStore();
    const requested = await requestMagicLink(store, env, post({ email: "a@b.co" }), 1_000);
    const { devCode } = await requested.json() as { devCode: string };
    const verified = await verifyCode(store, post({ email: "a@b.co", code: devCode }), 2_000);
    const { sessionToken } = await verified.json() as { sessionToken: string };
    const secretText = "Call me Ada";
    const pushed = await pushBlobs(store, post({
      blobs: [
        { collection: "memories", id: "note-1", nonce: "bm9uY2UtMTIzNDU2", ciphertext: "Y2lwaGVyLW5vdC10aGUgbm90ZQ", updatedAt: 10 },
        { collection: "memories", id: "note-1", nonce: "bm9uY2UtMTIzNDU3", ciphertext: "bmV3ZXItY2lwaGVy", updatedAt: 5 },
      ],
    }, sessionToken), 3_000);
    assert.equal(pushed.status, 200);
    const dumped = [...store.blobs.values()].map((row) => `${row.ciphertext} ${row.nonce}`).join("\n");
    assert.equal(dumped.includes(secretText), false);
    assert.equal([...store.blobs.values()][0].updatedAt, 10);
    const pulled = await pullBlobs(store, new Request("https://polyagent.cloud/api/sync/pull?since=0", {
      headers: { authorization: `Bearer ${sessionToken}` },
    }), 4_000);
    const body = await pulled.json() as { blobs: Array<{ id: string }> };
    assert.equal(body.blobs.length, 1);
    const removed = await deleteSyncedSecrets(store, new Request("https://polyagent.cloud/api/sync/api-keys", {
      method: "DELETE",
      headers: { authorization: `Bearer ${sessionToken}` },
    }), 5_000);
    assert.equal(removed.status, 200);
  });

  it("rejects a blob that is not on the allowlist", async () => {
    const store = new MemoryAccountStore();
    const requested = await requestMagicLink(store, env, post({ email: "a@b.co" }), 1_000);
    const { devCode } = await requested.json() as { devCode: string };
    const verified = await verifyCode(store, post({ email: "a@b.co", code: devCode }), 2_000);
    const { sessionToken } = await verified.json() as { sessionToken: string };
    const response = await pushBlobs(store, post({
      blobs: [{ collection: "wallet_keys", id: "k", nonce: "bm9uY2UtMTIzNDU2", ciphertext: "Y2lwaGVy", updatedAt: 1 }],
    }, sessionToken), 3_000);
    assert.equal(response.status, 400);
  });
});
