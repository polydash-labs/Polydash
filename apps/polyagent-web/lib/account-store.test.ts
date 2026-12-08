import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import type { CipherRow, ConflictRow } from "./account-store.ts";
import { createPostgresStore } from "./account-store.ts";

/**
 * The Postgres store, proved against a fake `postgres` client — no live
 * database exists on this machine, and this test must not create one.
 * The fake implements just enough of the postgres.js surface the store
 * uses (tagged-template `sql`, `sql.begin`, `sql.unsafe`) to run the real
 * store code, including the exact SQL text it sends, and keeps blobs and
 * conflict rows in memory with the same keying as the real tables.
 */

interface FakeState {
  blobs: Map<string, CipherRow & { userId: string }>;
  conflicts: Array<ConflictRow & { userId: string }>;
  schemaSeen: string[];
  calls: string[];
  lastOptions: Record<string, unknown> | null;
}

function createFakePostgres(state: FakeState) {
  const tag = (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]> => {
    const text = strings.join("?");
    state.calls.push(text);
    if (text.includes("FROM polyagent_blobs") && text.includes("FOR UPDATE")) {
      const [userId, collection, id] = values as [string, string, string];
      const row = state.blobs.get(`${userId}\n${collection}\n${id}`);
      return Promise.resolve(row ? [{ ...row }] : []);
    }
    if (text.includes("INSERT INTO polyagent_blobs")) {
      const [userId, collection, id, nonce, ciphertext, updatedAt] = values as [string, string, string, string, string, number];
      state.blobs.set(`${userId}\n${collection}\n${id}`, { userId, collection, id, nonce, ciphertext, updatedAt });
      return Promise.resolve([]);
    }
    if (text.includes("INSERT INTO polyagent_blob_conflicts")) {
      const [userId, collection, id, nonce, ciphertext, updatedAt, supersededByUpdatedAt, recordedAt] = values as
        [string, string, string, string, string, number, number, number];
      const key = `${userId}\n${collection}\n${id}\n${updatedAt}`;
      const exists = state.conflicts.some((row) => `${row.userId}\n${row.collection}\n${row.id}\n${row.updatedAt}` === key);
      if (!exists) {
        state.conflicts.push({ userId, collection, id, nonce, ciphertext, updatedAt, supersededByUpdatedAt, recordedAt });
      }
      return Promise.resolve([]);
    }
    if (text.includes("FROM polyagent_blobs") && text.includes("updated_at >")) {
      const [userId, since] = values as [string, number];
      return Promise.resolve(
        [...state.blobs.values()]
          .filter((row) => row.userId === userId && row.updatedAt > since)
          .map(({ userId: _userId, ...row }) => ({ ...row })),
      );
    }
    if (text.includes("FROM polyagent_blob_conflicts")) {
      const [userId] = values as [string];
      return Promise.resolve(
        state.conflicts
          .filter((row) => row.userId === userId)
          .sort((a, b) => b.recordedAt - a.recordedAt)
          .slice(0, 100)
          .map(({ userId: _userId, ...row }) => ({ ...row })),
      );
    }
    return Promise.reject(new Error(`Unexpected SQL in fake postgres client: ${text}`));
  };
  const sql = Object.assign(tag, {
    unsafe: (text: string): Promise<unknown[]> => {
      state.schemaSeen.push(text);
      return Promise.resolve([]);
    },
    begin: <T>(callback: (tx: typeof tag) => Promise<T>): Promise<T> => callback(tag),
  });
  return (_url: string, options: Record<string, unknown>) => {
    state.lastOptions = options;
    return sql;
  };
}

describe("Postgres account store (mocked database)", () => {
  it("round-trips blobs and keeps losing versions as conflicts", async () => {
    const state: FakeState = { blobs: new Map(), conflicts: [], schemaSeen: [], calls: [], lastOptions: null };
    mock.module("postgres", { exports: { default: createFakePostgres(state) } } as never);
    const store = await createPostgresStore("postgres://user:pass@db.example.com:5432/polyagent");
    assert.equal(state.lastOptions?.ssl, "require");
    assert.match(state.schemaSeen.join("\n"), /CREATE TABLE IF NOT EXISTS polyagent_blob_conflicts/);

    const userId = "user-1";
    const note = (nonce: string, ciphertext: string, updatedAt: number): CipherRow => (
      { collection: "memories", id: "note-1", nonce, ciphertext, updatedAt }
    );
    const first = await store.putBlob(userId, note("bm9uY2Ux", "Y2lwaGVyLTEw", 10), 100);
    assert.deepEqual(first, { outcome: "stored", conflict: undefined });
    assert.equal((await store.listBlobs(userId, 0)).length, 1);

    // An older write loses but is kept.
    const losing = await store.putBlob(userId, note("bm9uY2Uy", "Y2lwaGVyLTU", 5), 200);
    assert.equal(losing.outcome, "kept-newer");
    assert.deepEqual(losing.conflict, { collection: "memories", id: "note-1", updatedAt: 5, supersededByUpdatedAt: 10 });
    assert.equal((await store.listBlobs(userId, 0))[0].ciphertext, "Y2lwaGVyLTEw");
    const conflicts = await store.listConflicts(userId);
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].ciphertext, "Y2lwaGVyLTU");
    assert.equal(conflicts[0].supersededByUpdatedAt, 10);
    assert.equal(conflicts[0].recordedAt, 200);

    // A newer write displaces the live row — the displaced row is kept too.
    const displacing = await store.putBlob(userId, note("bm9uY2Uz", "Y2lwaGVyLTIw", 20), 300);
    assert.equal(displacing.outcome, "stored");
    assert.equal(displacing.conflict?.updatedAt, 10);
    assert.equal((await store.listBlobs(userId, 0))[0].ciphertext, "Y2lwaGVyLTIw");
    assert.equal((await store.listConflicts(userId)).length, 2);

    // A same-timestamp re-push is not a conflict.
    const retried = await store.putBlob(userId, note("bm9uY2U0", "cmUtZW5jcnlwdGVk", 20), 400);
    assert.equal(retried.outcome, "stored");
    assert.equal(retried.conflict, undefined);
    assert.equal((await store.listConflicts(userId)).length, 2);

    // The conflict path really ran SQL against the conflicts table.
    assert.equal(state.calls.some((call) => call.includes("INSERT INTO polyagent_blob_conflicts")), true);
    assert.equal(state.calls.some((call) => call.includes("FOR UPDATE")), true);
    mock.reset();
  });

  it("scopes blobs and conflicts per user", async () => {
    const state: FakeState = { blobs: new Map(), conflicts: [], schemaSeen: [], calls: [], lastOptions: null };
    mock.module("postgres", { exports: { default: createFakePostgres(state) } } as never);
    const store = await createPostgresStore("postgres://user:pass@db.example.com:5432/polyagent");
    await store.putBlob("user-a", { collection: "memories", id: "n", nonce: "bm9uY2Ux", ciphertext: "Y2lwaGVyLWE", updatedAt: 10 }, 100);
    await store.putBlob("user-b", { collection: "memories", id: "n", nonce: "bm9uY2Uy", ciphertext: "Y2lwaGVyLWI", updatedAt: 5 }, 200);
    await store.putBlob("user-b", { collection: "memories", id: "n", nonce: "bm9uY2Uz", ciphertext: "Y2lwaGVyLWIy", updatedAt: 20 }, 300);
    assert.equal((await store.listBlobs("user-a", 0)).length, 1);
    assert.equal((await store.listBlobs("user-a", 0))[0].ciphertext, "Y2lwaGVyLWE");
    assert.equal((await store.listConflicts("user-a")).length, 0);
    // user-b's older write lost to its own newer write, not to user-a's.
    assert.equal((await store.listConflicts("user-b")).length, 1);
    assert.equal((await store.listConflicts("user-b"))[0].ciphertext, "Y2lwaGVyLWI");
    mock.reset();
  });
});
