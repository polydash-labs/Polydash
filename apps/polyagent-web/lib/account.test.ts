import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MemoryAccountStore, getAccountStore, resetAccountStoreForTests, resolveBlobWrite } from "./account-store.ts";
import { cleanupConflicts, deleteSyncedSecrets, githubCallback, githubStart, pullBlobs, pushBlobs, issueDesktopCode, requestMagicLink, verifyCode } from "./account.ts";

// Dev delivery needs BOTH the flag AND a non-production NODE_ENV.
const env = { POLYAGENT_AUTH_DEV: "1", NODE_ENV: "development" };

function post(body: unknown, token?: string): Request {
  return new Request("https://polyagent.cloud/api/account/verify", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
}

async function signIn(store: MemoryAccountStore, email: string, now: number): Promise<string> {
  const requested = await requestMagicLink(store, env, post({ email }), now);
  const { devCode } = await requested.json() as { devCode: string };
  const verified = await verifyCode(store, post({ email, code: devCode }), now + 1_000);
  const { sessionToken } = await verified.json() as { sessionToken: string };
  return sessionToken;
}

interface BlobBody {
  collection: string;
  id: string;
  nonce: string;
  ciphertext: string;
  updatedAt: number;
}

interface PushBody {
  ok: boolean;
  stored: number;
  conflicts: Array<{ collection: string; id: string; updatedAt: number; supersededByUpdatedAt: number }>;
}

interface PullBody {
  ok: boolean;
  blobs: BlobBody[];
  conflicts: Array<BlobBody & { supersededByUpdatedAt: number; recordedAt: number }>;
}

async function push(store: MemoryAccountStore, token: string, blobs: BlobBody[], now: number): Promise<PushBody> {
  const response = await pushBlobs(store, post({ blobs }, token), now);
  assert.equal(response.status, 200);
  return response.json() as Promise<PushBody>;
}

async function pull(store: MemoryAccountStore, token: string, since = 0, now = 8_000): Promise<PullBody> {
  const response = await pullBlobs(store, new Request(`https://polyagent.cloud/api/sync/pull?since=${since}`, {
    headers: { authorization: `Bearer ${token}` },
  }), now);
  assert.equal(response.status, 200);
  return response.json() as Promise<PullBody>;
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

  it("issues a desktop code from a web session without email delivery", async () => {
    const store = new MemoryAccountStore();
    const token = await signIn(store, "ada@example.com", 1_000);
    const issued = await issueDesktopCode(store, post({}, token), 3_000);
    assert.equal(issued.status, 200);
    const body = await issued.json() as { email: string; code: string };
    assert.equal(body.email, "ada@example.com");
    const verified = await verifyCode(store, post({ email: body.email, code: body.code }), 4_000);
    assert.equal(verified.status, 200);
    const anon = await issueDesktopCode(store, post({}), 5_000);
    assert.equal(anon.status, 401);
  });

  it("issues a desktop code for a wallet-only session with no email", async () => {
    const store = new MemoryAccountStore();
    await store.putUser({ id: "wallet-user-1", email: null, syncSalt: "salt", createdAt: 1_000 });
    const { createSession } = await import("./account.ts");
    const session = await createSession(store, { id: "wallet-user-1", email: null, syncSalt: "salt" }, 1_000);
    const issued = await issueDesktopCode(store, post({}, session.sessionToken), 3_000);
    assert.equal(issued.status, 200);
    const body = await issued.json() as { email: string; code: string };
    assert.equal(body.email, "user:wallet-user-1");
    const verified = await verifyCode(store, post({ email: body.email, code: body.code }), 4_000);
    assert.equal(verified.status, 200);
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
    const env = process.env as Record<string, string | undefined>;
    const savedNodeEnv = env.NODE_ENV;
    const savedPoly = env.POLYAGENT_DATABASE_URL;
    const savedDb = env.DATABASE_URL;
    try {
      env.NODE_ENV = "production";
      delete env.POLYAGENT_DATABASE_URL;
      delete env.DATABASE_URL;
      resetAccountStoreForTests();
      await assert.rejects(getAccountStore(), /not configured/);
    } finally {
      if (savedNodeEnv === undefined) delete env.NODE_ENV; else env.NODE_ENV = savedNodeEnv;
      if (savedPoly === undefined) delete env.POLYAGENT_DATABASE_URL; else env.POLYAGENT_DATABASE_URL = savedPoly;
      if (savedDb === undefined) delete env.DATABASE_URL; else env.DATABASE_URL = savedDb;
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

  it("round-trips a record from one session to another, ciphertext only", async () => {
    const store = new MemoryAccountStore();
    // Two sessions for the same account: device A pushes, device B pulls.
    const tokenA = await signIn(store, "a@b.co", 1_000);
    const tokenB = await signIn(store, "a@b.co", 5_000);
    const pushed = await push(store, tokenA, [
      { collection: "memories", id: "note-1", nonce: "bm9uY2UtMTIzNDU2", ciphertext: "Y2lwaGVyLW5vdC10aGUgbm90ZQ", updatedAt: 10 },
      { collection: "conversations", id: "conv-1", nonce: "bm9uY2UtMTIzNDU3", ciphertext: "Y29udmVyc2F0aW9uLWNpcGhlcg", updatedAt: 11 },
    ], 6_000);
    assert.equal(pushed.stored, 2);
    assert.deepEqual(pushed.conflicts, []);
    const pulled = await pull(store, tokenB, 0);
    assert.equal(pulled.blobs.length, 2);
    assert.deepEqual(pulled.conflicts, []);
    assert.equal(pulled.blobs.find((blob) => blob.id === "note-1")?.ciphertext, "Y2lwaGVyLW5vdC10aGUgbm90ZQ");
    // Only records newer than `since` come back.
    assert.equal((await pull(store, tokenB, 10)).blobs.length, 1);
    // Another user's session sees nothing.
    const tokenOther = await signIn(store, "other@b.co", 7_000);
    assert.deepEqual((await pull(store, tokenOther, 0)).blobs, []);
  });

  it("keeps the losing version as a conflict instead of silently dropping it", async () => {
    const store = new MemoryAccountStore();
    const token = await signIn(store, "a@b.co", 1_000);
    const note = (ciphertext: string, updatedAt: number): BlobBody => (
      { collection: "memories", id: "note-1", nonce: "bm9uY2UtMTIzNDU2", ciphertext, updatedAt }
    );
    // Device A writes v10; device B's older v5 arrives after.
    assert.deepEqual((await push(store, token, [note("Y2lwaGVyLXYxMA", 10)], 2_000)).conflicts, []);
    const losing = await push(store, token, [note("Y2lwaGVyLXY1", 5)], 3_000);
    assert.equal(losing.conflicts.length, 1);
    assert.deepEqual(losing.conflicts[0], { collection: "memories", id: "note-1", updatedAt: 5, supersededByUpdatedAt: 10 });
    // The live row is still v10, and the loser is kept, encrypted.
    const pulled = await pull(store, token, 0);
    assert.equal(pulled.blobs.length, 1);
    assert.equal(pulled.blobs[0].ciphertext, "Y2lwaGVyLXYxMA");
    assert.equal(pulled.conflicts.length, 1);
    assert.equal(pulled.conflicts[0].ciphertext, "Y2lwaGVyLXY1");
    // A newer v20 displaces v10 — v10 is now kept as a conflict too.
    const displacing = await push(store, token, [note("Y2lwaGVyLXYyMA", 20)], 4_000);
    assert.deepEqual(displacing.conflicts[0], { collection: "memories", id: "note-1", updatedAt: 10, supersededByUpdatedAt: 20 });
    const after = await pull(store, token, 0);
    assert.equal(after.blobs[0].ciphertext, "Y2lwaGVyLXYyMA");
    assert.equal(after.conflicts.length, 2);
    assert.deepEqual(after.conflicts.map((row) => row.ciphertext).sort(), ["Y2lwaGVyLXY1", "Y2lwaGVyLXYxMA"]);
  });

  it("does not call a same-timestamp re-push or an identical re-push a conflict", async () => {
    const store = new MemoryAccountStore();
    const token = await signIn(store, "a@b.co", 1_000);
    const note = (ciphertext: string, updatedAt: number): BlobBody => (
      { collection: "memories", id: "note-1", nonce: "bm9uY2UtMTIzNDU2", ciphertext, updatedAt }
    );
    await push(store, token, [note("Y2lwaGVyLXYxMA", 10)], 2_000);
    // Same updatedAt, freshly re-encrypted: a re-push, not a new edit.
    // (Mobile re-pushes everything on every sync; recording one conflict
    // per record per sync would flood the log.)
    const retried = await push(store, token, [note("cmUtZW5jcnlwdGVk", 10)], 3_000);
    assert.deepEqual(retried.conflicts, []);
    assert.equal((await pull(store, token, 0)).blobs[0].ciphertext, "cmUtZW5jcnlwdGVk");
    // The identical blob again, at a later timestamp: same content, no loss.
    const identical = await push(store, token, [note("cmUtZW5jcnlwdGVk", 99)], 4_000);
    assert.deepEqual(identical.conflicts, []);
    assert.equal((await pull(store, token, 0)).conflicts.length, 0);
  });

  it("stores exactly the ciphertext the client sent, in blobs and conflicts", async () => {
    const store = new MemoryAccountStore();
    const token = await signIn(store, "a@b.co", 1_000);
    await push(store, token, [
      { collection: "memories", id: "note-1", nonce: "bm9uY2UtMTIzNDU2", ciphertext: "ZW5jcnlwdGVkLW9uZQ", updatedAt: 10 },
    ], 2_000);
    await push(store, token, [
      { collection: "memories", id: "note-1", nonce: "bm9uY2UtMTIzNDU3", ciphertext: "ZW5jcnlwdGVkLXR3bw", updatedAt: 5 },
    ], 3_000);
    // The server stores opaque blobs only: no plaintext field exists on
    // a stored row, and the conflict keeps the loser's exact ciphertext.
    assert.deepEqual([...store.blobs.values()].map((row) => ({ ...row, userId: undefined })), [
      { collection: "memories", id: "note-1", nonce: "bm9uY2UtMTIzNDU2", ciphertext: "ZW5jcnlwdGVkLW9uZQ", updatedAt: 10, userId: undefined },
    ]);
    assert.equal(store.conflicts.length, 1);
    assert.equal(store.conflicts[0].ciphertext, "ZW5jcnlwdGVkLXR3bw");
    assert.equal(store.conflicts[0].nonce, "bm9uY2UtMTIzNDU3");
    assert.equal("body" in store.conflicts[0], false);
    assert.equal("title" in store.conflicts[0], false);
  });

  it("resolves writes by updatedAt: newer wins, older is kept, ties go to the incoming write", () => {
    const existing = { collection: "memories", id: "n", nonce: "bm9uY2Ux", ciphertext: "Y2lwaGVyMQ", updatedAt: 10 };
    assert.equal(resolveBlobWrite(null, existing).outcome, "stored");
    const newer = resolveBlobWrite(existing, { ...existing, nonce: "bm9uY2Uy", ciphertext: "Y2lwaGVyMg", updatedAt: 20 }, 100);
    assert.equal(newer.outcome, "stored");
    assert.equal(newer.conflict?.updatedAt, 10);
    assert.equal(newer.conflict?.supersededByUpdatedAt, 20);
    const older = resolveBlobWrite(existing, { ...existing, nonce: "bm9uY2Uz", ciphertext: "Y2lwaGVyMw", updatedAt: 5 }, 100);
    assert.equal(older.outcome, "kept-newer");
    assert.equal(older.conflict?.updatedAt, 5);
    assert.equal(older.conflict?.supersededByUpdatedAt, 10);
    const tie = resolveBlobWrite(existing, { ...existing, nonce: "bm9uY2U0", ciphertext: "Y2lwaGVyNA", updatedAt: 10 }, 100);
    assert.equal(tie.outcome, "stored");
    assert.equal(tie.conflict, undefined);
    const identical = resolveBlobWrite(existing, { ...existing, updatedAt: 99 }, 100);
    assert.equal(identical.conflict, undefined);
  });
});

describe("sync conflict cleanup", () => {
  const note = (ciphertext: string, updatedAt: number): BlobBody => (
    { collection: "memories", id: "note-1", nonce: "bm9uY2UtMTIzNDU2", ciphertext, updatedAt }
  );

  /** Live v20, with v5 (superseded by 10) and v10 (superseded by 20) kept as conflicts. */
  async function conflictedStore() {
    const store = new MemoryAccountStore();
    const token = await signIn(store, "a@b.co", 1_000);
    await push(store, token, [note("Y2lwaGVyLXYxMA", 10)], 2_000);
    await push(store, token, [note("Y2lwaGVyLXY1", 5)], 3_000);
    await push(store, token, [note("Y2lwaGVyLXYyMA", 20)], 4_000);
    assert.equal((await pull(store, token, 0)).conflicts.length, 2);
    return { store, token };
  }

  async function cleanup(store: MemoryAccountStore, token: string | undefined, body: unknown, now = 5_000) {
    const response = await cleanupConflicts(store, post(body, token), now);
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  }

  it("requires a session", async () => {
    const { store } = await conflictedStore();
    const { status } = await cleanup(store, undefined, { resolutions: [] });
    assert.equal(status, 401);
  });

  it("rejects an empty cleanup and bad resolutions", async () => {
    const { store, token } = await conflictedStore();
    assert.equal((await cleanup(store, token, {})).status, 400);
    assert.equal((await cleanup(store, token, { resolutions: [{ collection: "memories", id: "note-1", updatedAt: 5, action: "delete" }] })).status, 400);
    assert.equal((await cleanup(store, token, { resolutions: [{ collection: "wallet_keys", id: "note-1", updatedAt: 5, action: "keep-live" }] })).status, 400);
    assert.equal((await cleanup(store, token, { resolutions: [{ collection: "memories", id: "note-1", updatedAt: 5 }] })).status, 400);
    assert.equal((await cleanup(store, token, { staleOlderThanMs: -1 })).status, 400);
    assert.equal((await cleanup(store, token, { staleOlderThanMs: 366 * 24 * 60 * 60 * 1000 })).status, 400);
    assert.equal((await cleanup(store, token, { resolutions: Array.from({ length: 101 }, () => ({ collection: "memories", id: "note-1", updatedAt: 5, action: "keep-live" as const })) })).status, 400);
  });

  it("keep-live discards the losing version and leaves the live blob alone", async () => {
    const { store, token } = await conflictedStore();
    const { status, body } = await cleanup(store, token, {
      resolutions: [{ collection: "memories", id: "note-1", updatedAt: 5, action: "keep-live" }],
    });
    assert.equal(status, 200);
    assert.deepEqual(body, { ok: true, keptLive: 1, restored: 0, staleRemoved: 0, notFound: [] });
    const after = await pull(store, token, 0);
    assert.equal(after.blobs[0].ciphertext, "Y2lwaGVyLXYyMA");
    assert.equal(after.conflicts.length, 1);
    assert.equal(after.conflicts[0].ciphertext, "Y2lwaGVyLXYxMA");
    // A resolution naming a conflict that is already gone is reported, not an error.
    const again = await cleanup(store, token, {
      resolutions: [{ collection: "memories", id: "note-1", updatedAt: 5, action: "keep-live" }],
    });
    assert.equal(again.status, 200);
    assert.deepEqual(again.body.notFound, [{ collection: "memories", id: "note-1", updatedAt: 5 }]);
  });

  it("restore promotes the losing version and keeps the displaced live version", async () => {
    const { store, token } = await conflictedStore();
    const { status, body } = await cleanup(store, token, {
      resolutions: [{ collection: "memories", id: "note-1", updatedAt: 5, action: "restore" }],
    });
    assert.equal(status, 200);
    assert.deepEqual(body, { ok: true, keptLive: 0, restored: 1, staleRemoved: 0, notFound: [] });
    const after = await pull(store, token, 0);
    assert.equal(after.blobs[0].ciphertext, "Y2lwaGVyLXY1");
    // v10 is still kept, and the displaced v20 is kept too — a restore
    // never silently drops a version either.
    assert.equal(after.conflicts.length, 2);
    assert.deepEqual(after.conflicts.map((row) => row.ciphertext).sort(), ["Y2lwaGVyLXYxMA", "Y2lwaGVyLXYyMA"]);
    const displaced = after.conflicts.find((row) => row.ciphertext === "Y2lwaGVyLXYyMA");
    assert.equal(displaced?.supersededByUpdatedAt, 5);
  });

  it("stale-clean removes old conflicts and superseded ones, never the live blob", async () => {
    const { store, token } = await conflictedStore();
    // v5 was recorded at 3,000, v10 at 4,000; live is v20.
    const aged = await cleanup(store, token, { staleOlderThanMs: 1_500 }, 5_000);
    assert.equal(aged.status, 200);
    assert.equal(aged.body.staleRemoved, 1);
    let after = await pull(store, token, 0);
    assert.equal(after.blobs[0].ciphertext, "Y2lwaGVyLXYyMA");
    assert.deepEqual(after.conflicts.map((row) => row.ciphertext), ["Y2lwaGVyLXYxMA"]);
    // Age 0 disables the age rule; the superseded rule alone keeps v10
    // (live v20 is not past its supersededBy 20).
    const none = await cleanup(store, token, { staleOlderThanMs: 0 }, 5_000);
    assert.equal(none.body.staleRemoved, 0);
    // A newer write displaces v20 — now v10 is superseded (live v30 is
    // past its supersededBy 20) and the superseded rule removes it.
    await push(store, token, [note("Y2lwaGVyLXYzMA", 30)], 6_000);
    const superseded = await cleanup(store, token, { staleOlderThanMs: 0 }, 6_000);
    assert.equal(superseded.body.staleRemoved, 1);
    after = await pull(store, token, 0);
    assert.equal(after.blobs[0].ciphertext, "Y2lwaGVyLXYzMA");
    assert.deepEqual(after.conflicts.map((row) => row.ciphertext), ["Y2lwaGVyLXYyMA"]);
  });

  it("does not touch another user's conflicts", async () => {
    const { store, token } = await conflictedStore();
    const other = await signIn(store, "other@b.co", 7_000);
    const { status, body } = await cleanup(store, other, {
      resolutions: [{ collection: "memories", id: "note-1", updatedAt: 5, action: "keep-live" }],
      staleOlderThanMs: 0,
    });
    assert.equal(status, 200);
    assert.equal(body.keptLive, 0);
    assert.equal(body.staleRemoved, 0);
    assert.deepEqual(body.notFound, [{ collection: "memories", id: "note-1", updatedAt: 5 }]);
    assert.equal((await pull(store, token, 0)).conflicts.length, 2);
  });
});

describe("account GitHub sign-in when unconfigured", () => {
  it("answers setup-needed, not a 503 naming env vars", async () => {
    const store = new MemoryAccountStore();
    const page = await githubStart(store, {}, new Request("https://polyagent.cloud/api/account/oauth/github/start"));
    assert.equal(page.status, 200);
    const text = await page.text();
    assert.match(text, /not set up yet/i);
    assert.doesNotMatch(text, /POLYAGENT_ACCOUNT_GITHUB/);
    const api = await githubStart(store, {}, new Request("https://polyagent.cloud/api/account/oauth/github/start", { headers: { accept: "application/json" } }));
    assert.equal(api.status, 200);
    assert.equal((await api.json()).status, "setup_needed");
  });
});

describe("github sign-in desktop return", () => {
  const ghEnv = { POLYAGENT_ACCOUNT_GITHUB_CLIENT_ID: "cid", POLYAGENT_ACCOUNT_GITHUB_CLIENT_SECRET: "secret" };
  const fetchImpl = (async (url: string) => {
    if (String(url).includes("access_token")) return Response.json({ access_token: "gh-token" });
    return Response.json([{ email: "ada@example.com", primary: true, verified: true }]);
  }) as typeof fetch;

  it("returns the sign-in code to the desktop loopback listener", async () => {
    const store = new MemoryAccountStore();
    const start = await githubStart(store, ghEnv, new Request(
      "https://polyagent.cloud/api/account/oauth/github/start?desktop_redirect=http%3A%2F%2F127.0.0.1%3A43123%2Fcallback&desktop_state=desktop-state-1",
    ), 1_000);
    assert.equal(start.status, 302);
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
    assert.ok(state.endsWith(".43123.desktop-state-1"));
    const callback = await githubCallback(store, ghEnv, new Request(
      `https://polyagent.cloud/api/account/oauth/github/callback?code=gh-code&state=${encodeURIComponent(state)}`,
    ), fetchImpl, 2_000);
    assert.equal(callback.status, 302);
    const back = new URL(callback.headers.get("location") ?? "");
    assert.equal(back.origin, "http://127.0.0.1:43123");
    assert.equal(back.searchParams.get("state"), "desktop-state-1");
    assert.equal(back.searchParams.get("email"), "ada@example.com");
    const code = back.searchParams.get("code") ?? "";
    assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    // The returned code actually signs the desktop in.
    const verified = await verifyCode(store, post({ email: "ada@example.com", code }), 3_000);
    assert.equal(verified.status, 200);
  });

  it("refuses a non-loopback desktop redirect and falls back to the manual code page", async () => {
    const store = new MemoryAccountStore();
    const start = await githubStart(store, ghEnv, new Request(
      "https://polyagent.cloud/api/account/oauth/github/start?desktop_redirect=https%3A%2F%2Fevil.example%2Fcallback&desktop_state=desktop-state-1",
    ), 1_000);
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
    assert.equal(state.includes("evil"), false);
    assert.equal(state.split(".").length, 1);
    const callback = await githubCallback(store, ghEnv, new Request(
      `https://polyagent.cloud/api/account/oauth/github/callback?code=gh-code&state=${encodeURIComponent(state)}`,
    ), fetchImpl, 2_000);
    assert.equal(callback.status, 200);
    assert.match(await callback.text(), /Enter this code in Polyagent/);
  });

  it("explains in plain words when GitHub sign-in is not configured", async () => {
    const store = new MemoryAccountStore();
    const start = await githubStart(store, {}, new Request("https://polyagent.cloud/api/account/oauth/github/start"), 1_000);
    assert.equal(start.status, 200);
    assert.match(await start.text(), /not set up/);
  });
});
