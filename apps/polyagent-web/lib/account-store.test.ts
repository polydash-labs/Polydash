import assert from "node:assert/strict";
import { describe, it } from "node:test";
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

interface HostedRequestRow {
  requestId: string;
  userId: string;
  reserveCents: number;
  settled: boolean;
  createdAt: number;
  kind: string | null;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  searchCalls: number | null;
  costCents: number | null;
  status: string | null;
}

interface FakeState {
  blobs: Map<string, CipherRow & { userId: string }>;
  conflicts: Array<ConflictRow & { userId: string }>;
  accounts?: Map<string, { balanceCents: number; trialGrantedAt: number | null }>;
  ledger?: Array<{ id: string; userId: string; kind: string; amountCents: number; balanceAfterCents: number; paymentId: string | null; requestId: string | null; createdAt: number }>;
  hostedRequests?: Map<string, HostedRequestRow>;
  schemaSeen: string[];
  calls: string[];
  lastOptions: Record<string, unknown> | null;
}

function createFakePostgres(state: FakeState) {
  const accounts = () => (state.accounts ??= new Map());
  const ledger = () => (state.ledger ??= []);
  const hostedRequests = () => (state.hostedRequests ??= new Map());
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
    if (text.includes("DELETE FROM polyagent_blob_conflicts c")) {
      // cleanupStaleConflicts: values are (userId, olderThanMs, cutoff).
      const [userId, olderThanMs, cutoff] = values as [string, number, number];
      const before = state.conflicts.length;
      state.conflicts = state.conflicts.filter((row) => {
        if (row.userId !== userId) return true;
        if (olderThanMs > 0 && row.recordedAt < cutoff) return false;
        const live = state.blobs.get(`${userId}\n${row.collection}\n${row.id}`);
        if (live && live.updatedAt > row.supersededByUpdatedAt) return false;
        return true;
      });
      const removed = before - state.conflicts.length;
      return Promise.resolve(Array.from({ length: removed }, () => ({ n: 1 })));
    }
    if (text.includes("DELETE FROM polyagent_blob_conflicts")) {
      // deleteConflict (with RETURNING) and restoreConflict's final
      // delete (without): values are (userId, collection, id, updatedAt).
      const [userId, collection, id, updatedAt] = values as [string, string, string, number];
      const before = state.conflicts.length;
      state.conflicts = state.conflicts.filter((row) => !(row.userId === userId && row.collection === collection && row.id === id && row.updatedAt === updatedAt));
      const removed = before - state.conflicts.length;
      return Promise.resolve(text.includes("RETURNING") ? Array.from({ length: removed }, () => ({ n: 1 })) : []);
    }
    if (text.includes("FROM polyagent_blobs") && text.includes("updated_at >")) {
      const [userId, since] = values as [string, number];
      return Promise.resolve(
        [...state.blobs.values()]
          .filter((row) => row.userId === userId && row.updatedAt > since)
          .map(({ userId: _userId, ...row }) => ({ ...row })),
      );
    }
    if (text.includes("FROM polyagent_blob_conflicts") && text.includes("FOR UPDATE")) {
      // restoreConflict's load: values are (userId, collection, id, updatedAt).
      const [userId, collection, id, updatedAt] = values as [string, string, string, number];
      const row = state.conflicts.find((item) => item.userId === userId && item.collection === collection && item.id === id && item.updatedAt === updatedAt);
      return Promise.resolve(row ? [{ nonce: row.nonce, ciphertext: row.ciphertext }] : []);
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
    // --- Credits accounts (reserve/settle/adminStats) ---
    if (text.includes("FROM polyagent_credit_accounts") && text.includes("WHERE user_id =")) {
      const [userId] = values as [string];
      const account = accounts().get(userId);
      return Promise.resolve(account ? [{ userId, balanceCents: account.balanceCents, trialGrantedAt: account.trialGrantedAt }] : []);
    }
    if (text.includes("FROM polyagent_credit_accounts") && text.includes("SUM(balance_cents)")) {
      const total = [...accounts().values()].reduce((sum, a) => sum + a.balanceCents, 0);
      return Promise.resolve([{ total }]);
    }
    if (text.includes("INSERT INTO polyagent_credit_accounts")) {
      const [userId, balance] = values as [string, number];
      if (!accounts().has(userId)) accounts().set(userId, { balanceCents: balance, trialGrantedAt: null });
      return Promise.resolve([]);
    }
    if (text.includes("UPDATE polyagent_credit_accounts SET balance_cents = balance_cents -")) {
      const [amount, userId] = values as [number, string, number];
      const account = accounts().get(userId);
      if (!account || account.balanceCents < amount) return Promise.resolve([]);
      account.balanceCents -= amount;
      return Promise.resolve([{ balanceCents: account.balanceCents }]);
    }
    if (text.includes("UPDATE polyagent_credit_accounts SET balance_cents = balance_cents +")) {
      const [amount, userId] = values as [number, string];
      const account = accounts().get(userId);
      if (!account) return Promise.resolve([]);
      account.balanceCents += amount;
      return Promise.resolve([{ balanceCents: account.balanceCents }]);
    }
    // --- Credits ledger ---
    if (text.includes("INSERT INTO polyagent_credit_ledger")) {
      // The kind ('reserve' / 'release' / 'spend' / ...) and payment_id
      // are literals in the SQL, not parameters — only six values are
      // interpolated, in this order.
      const kindMatch = text.match(/'(reserve|release|spend|topup|bonus|trial)'/);
      const [id, userId, amountCents, balanceAfterCents, requestId, createdAt] = values as
        [string, string, number, number, string | null, number];
      ledger().push({ id, userId, kind: kindMatch?.[1] ?? "", amountCents, balanceAfterCents, paymentId: null, requestId, createdAt });
      return Promise.resolve([]);
    }
    if (text.includes("FROM polyagent_credit_ledger") && text.includes("kind = 'spend'")) {
      const total = ledger().filter((r) => r.kind === "spend").reduce((sum, r) => sum + -r.amountCents, 0);
      return Promise.resolve([{ total }]);
    }
    if (text.includes("FROM polyagent_credit_ledger") && text.includes("WHERE kind IN")) {
      const byKind = new Map<string, number>();
      for (const row of ledger()) {
        if (row.kind === "topup" || row.kind === "bonus" || row.kind === "trial") {
          byKind.set(row.kind, (byKind.get(row.kind) ?? 0) + row.amountCents);
        }
      }
      return Promise.resolve([...byKind.entries()].map(([kind, total]) => ({ kind, total })));
    }
    // --- Hosted requests (API-call usage) ---
    if (text.includes("FROM polyagent_hosted_requests") && text.includes('reserve_cents AS "reserveCents"')) {
      const [requestId] = values as [string];
      const row = hostedRequests().get(requestId);
      return Promise.resolve(row ? [{ userId: row.userId, reserveCents: row.reserveCents, settled: row.settled }] : []);
    }
    if (text.includes("FROM polyagent_hosted_requests") && text.includes('SELECT user_id AS "userId", settled FROM')) {
      const [requestId] = values as [string];
      const row = hostedRequests().get(requestId);
      return Promise.resolve(row ? [{ userId: row.userId, settled: row.settled }] : []);
    }
    if (text.includes("INSERT INTO polyagent_hosted_requests (request_id, user_id, reserve_cents, settled, created_at, kind, model, cost_cents, status)")) {
      const [requestId, userId, createdAt, toolName] = values as [string, string, number, string];
      hostedRequests().set(requestId, {
        requestId, userId, reserveCents: 0, settled: true, createdAt,
        kind: "tool", model: toolName, inputTokens: null, outputTokens: null, cachedTokens: null,
        searchCalls: null, costCents: 0, status: "settled",
      });
      return Promise.resolve([]);
    }
    if (text.includes("INSERT INTO polyagent_hosted_requests")) {
      const [requestId, userId, reserveCents, createdAt] = values as [string, string, number, number];
      hostedRequests().set(requestId, {
        requestId, userId, reserveCents, settled: false, createdAt,
        kind: null, model: null, inputTokens: null, outputTokens: null, cachedTokens: null,
        searchCalls: null, costCents: null, status: null,
      });
      return Promise.resolve([]);
    }
    if (text.includes("UPDATE polyagent_hosted_requests") && text.includes("SET settled = TRUE, kind =")) {
      const [kind, model, inputTokens, outputTokens, cachedTokens, searchCalls, costCents, requestId] = values as
        [string | null, string | null, number | null, number | null, number | null, number | null, number, string];
      const row = hostedRequests().get(requestId);
      if (row) Object.assign(row, { settled: true, kind, model, inputTokens, outputTokens, cachedTokens, searchCalls, costCents, status: "settled" });
      return Promise.resolve([]);
    }
    if (text.includes("FROM polyagent_hosted_requests") && text.includes("ORDER BY created_at DESC")) {
      const [userId, limit] = values as [string, number];
      const rows = [...hostedRequests().values()]
        .filter((row) => row.userId === userId && row.settled && row.kind !== null)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, limit)
        .map((row) => ({
          requestId: row.requestId, userId: row.userId, kind: row.kind, model: row.model,
          inputTokens: row.inputTokens, outputTokens: row.outputTokens, cachedTokens: row.cachedTokens,
          searchCalls: row.searchCalls, costCents: row.costCents, status: row.status, createdAt: row.createdAt,
        }));
      return Promise.resolve(rows);
    }
    if (text.includes("FROM polyagent_hosted_requests") && text.includes("GROUP BY model")) {
      const byModel = new Map<string, { calls: number; costCents: number }>();
      for (const row of hostedRequests().values()) {
        if (!row.settled || row.kind === null || row.model === null) continue;
        const entry = byModel.get(row.model) ?? { calls: 0, costCents: 0 };
        entry.calls += 1;
        entry.costCents += row.costCents ?? 0;
        byModel.set(row.model, entry);
      }
      return Promise.resolve([...byModel.entries()].map(([model, v]) => ({ model, ...v })).sort((a, b) => b.costCents - a.costCents));
    }
    if (text.includes("FROM polyagent_hosted_requests") && text.includes("GROUP BY kind")) {
      const byKind = new Map<string, { calls: number; costCents: number }>();
      for (const row of hostedRequests().values()) {
        if (!row.settled || row.kind === null) continue;
        const entry = byKind.get(row.kind) ?? { calls: 0, costCents: 0 };
        entry.calls += 1;
        entry.costCents += row.costCents ?? 0;
        byKind.set(row.kind, entry);
      }
      return Promise.resolve([...byKind.entries()].map(([kind, v]) => ({ kind, ...v })).sort((a, b) => b.costCents - a.costCents));
    }
    if (text.includes("FROM polyagent_hosted_requests") && text.includes("COUNT(*)") && text.includes("WHERE user_id =")) {
      const [userId] = values as [string];
      const rows = [...hostedRequests().values()].filter((row) => row.userId === userId && row.settled && row.kind !== null);
      return Promise.resolve([{
        calls: rows.length,
        costCents: rows.reduce((sum, r) => sum + (r.costCents ?? 0), 0),
        inputTokens: rows.reduce((sum, r) => sum + (r.inputTokens ?? 0), 0),
        outputTokens: rows.reduce((sum, r) => sum + (r.outputTokens ?? 0), 0),
      }]);
    }
    if (text.includes("FROM polyagent_hosted_requests") && text.includes("COUNT(*)")) {
      const rows = [...hostedRequests().values()].filter((row) => row.settled && row.kind !== null);
      return Promise.resolve([{
        calls: rows.length,
        costCents: rows.reduce((sum, r) => sum + (r.costCents ?? 0), 0),
        inputTokens: rows.reduce((sum, r) => sum + (r.inputTokens ?? 0), 0),
        outputTokens: rows.reduce((sum, r) => sum + (r.outputTokens ?? 0), 0),
      }]);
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
    const store = await createPostgresStore("postgres://user:pass@db.example.com:5432/polyagent", createFakePostgres(state) as never);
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
  });

  it("scopes blobs and conflicts per user", async () => {
    const state: FakeState = { blobs: new Map(), conflicts: [], schemaSeen: [], calls: [], lastOptions: null };
    const store = await createPostgresStore("postgres://user:pass@db.example.com:5432/polyagent", createFakePostgres(state) as never);
    await store.putBlob("user-a", { collection: "memories", id: "n", nonce: "bm9uY2Ux", ciphertext: "Y2lwaGVyLWE", updatedAt: 10 }, 100);
    await store.putBlob("user-b", { collection: "memories", id: "n", nonce: "bm9uY2Uy", ciphertext: "Y2lwaGVyLWI", updatedAt: 5 }, 200);
    await store.putBlob("user-b", { collection: "memories", id: "n", nonce: "bm9uY2Uz", ciphertext: "Y2lwaGVyLWIy", updatedAt: 20 }, 300);
    assert.equal((await store.listBlobs("user-a", 0)).length, 1);
    assert.equal((await store.listBlobs("user-a", 0))[0].ciphertext, "Y2lwaGVyLWE");
    assert.equal((await store.listConflicts("user-a")).length, 0);
    // user-b's older write lost to its own newer write, not to user-a's.
    assert.equal((await store.listConflicts("user-b")).length, 1);
    assert.equal((await store.listConflicts("user-b"))[0].ciphertext, "Y2lwaGVyLWI");
  });

  it("resolves and stale-cleans conflicts on the Postgres path", async () => {
    const state: FakeState = { blobs: new Map(), conflicts: [], schemaSeen: [], calls: [], lastOptions: null };
    const store = await createPostgresStore("postgres://user:pass@db.example.com:5432/polyagent", createFakePostgres(state) as never);
    const userId = "user-1";
    const note = (nonce: string, ciphertext: string, updatedAt: number): CipherRow => (
      { collection: "memories", id: "note-1", nonce, ciphertext, updatedAt }
    );
    await store.putBlob(userId, note("bm9uY2Ux", "Y2lwaGVyLXYxMA", 10), 100);
    await store.putBlob(userId, note("bm9uY2Uy", "Y2lwaGVyLXY1", 5), 200);
    await store.putBlob(userId, note("bm9uY2Uz", "Y2lwaGVyLXYyMA", 20), 300);
    assert.equal((await store.listConflicts(userId)).length, 2);

    // Restore the v5 loser: it becomes live, and the displaced v20 is
    // kept as a conflict row of its own.
    assert.equal(await store.restoreConflict(userId, "memories", "note-1", 5, 400), true);
    assert.equal((await store.listBlobs(userId, 0))[0].ciphertext, "Y2lwaGVyLXY1");
    assert.equal((await store.listConflicts(userId)).length, 2);
    assert.deepEqual((await store.listConflicts(userId)).map((row) => row.ciphertext).sort(), ["Y2lwaGVyLXYxMA", "Y2lwaGVyLXYyMA"]);
    assert.equal(await store.restoreConflict(userId, "memories", "note-1", 99, 400), false);

    // Keep-live drops one conflict row; a second delete is a no-op.
    assert.equal(await store.deleteConflict(userId, "memories", "note-1", 10), true);
    assert.equal(await store.deleteConflict(userId, "memories", "note-1", 10), false);
    assert.equal((await store.listConflicts(userId)).length, 1);

    // The remaining conflict is v20 (superseded by 5, recorded at 400).
    // Live is v5, so it is not superseded, and age 0 disables the age rule.
    assert.equal(await store.cleanupStaleConflicts(userId, 0, 1_000), 0);
    // A newer write displaces v5; now v20 is superseded (live v30 is
    // past its supersededBy 5) and the superseded rule removes it.
    await store.putBlob(userId, note("bm9uY2U0", "Y2lwaGVyLXYzMA", 30), 500);
    assert.equal(await store.cleanupStaleConflicts(userId, 0, 600), 1);
    assert.equal((await store.listConflicts(userId)).length, 1);
    // The v5 conflict was recorded at 500; the age rule removes it once
    // the cutoff passes it.
    assert.equal(await store.cleanupStaleConflicts(userId, 50, 600), 1);
    assert.equal((await store.listConflicts(userId)).length, 0);

    assert.equal(state.calls.some((call) => call.includes("DELETE FROM polyagent_blob_conflicts")), true);
    assert.equal(state.calls.some((call) => call.includes("FROM polyagent_blob_conflicts") && call.includes("FOR UPDATE")), true);
  });

  it("records API-call usage on the Postgres settle path and reads it back", async () => {
    const now = 1_700_000_000_000;
    const state: FakeState = { blobs: new Map(), conflicts: [], schemaSeen: [], calls: [], lastOptions: null };
    state.accounts = new Map([["user-1", { balanceCents: 10_000, trialGrantedAt: null }]]);
    const store = await createPostgresStore("postgres://user:pass@db.example.com:5432/polyagent", createFakePostgres(state) as never);
    // The migration travelled with the schema: the usage columns and the
    // per-user index are in the SCHEMA the store applies on boot.
    assert.match(state.schemaSeen.join("\n"), /ADD COLUMN IF NOT EXISTS kind/);
    assert.match(state.schemaSeen.join("\n"), /ADD COLUMN IF NOT EXISTS cost_cents/);
    assert.match(state.schemaSeen.join("\n"), /polyagent_hosted_requests_user_idx/);

    const reserved = await store.reserveCredits("user-1", "req-pg-1", 100, now);
    assert.equal(reserved.ok, true);
    assert.equal(reserved.balanceAfterCents, 9_900);
    const settled = await store.settleCredits("user-1", "req-pg-1", 2, 100, now, {
      kind: "chat", model: "gpt-5.2", inputTokens: 100, outputTokens: 50, cachedTokens: 40, searchCalls: 1,
    });
    assert.equal(settled.ok, true);
    assert.equal(settled.balanceAfterCents, 9_998);

    const calls = await store.listHostedCalls("user-1");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      requestId: "req-pg-1", userId: "user-1", kind: "chat", model: "gpt-5.2",
      inputTokens: 100, outputTokens: 50, cachedTokens: 40, searchCalls: 1,
      costCents: 2, status: "settled", createdAt: now,
    });
    assert.deepEqual(await store.hostedUsageTotals("user-1"), { calls: 1, costCents: 2, inputTokens: 100, outputTokens: 50 });

    await store.recordHostedToolCall("user-1", "polypad_what_can_i_do", now + 1);
    assert.equal((await store.listHostedCalls("user-1")).length, 2);

    const stats = await store.adminStats();
    assert.equal(stats.outstandingCents, 9_998);
    assert.equal(stats.spentCents, 2);
    assert.equal(stats.usage.calls, 2);
    assert.equal(stats.usage.costCents, 2);
    assert.equal(stats.usage.inputTokens, 100);
    assert.equal(stats.usage.outputTokens, 50);
    assert.deepEqual(stats.usage.byModel, [
      { model: "gpt-5.2", calls: 1, costCents: 2 },
      { model: "polypad_what_can_i_do", calls: 1, costCents: 0 },
    ]);
    assert.deepEqual(stats.usage.byKind, [
      { kind: "chat", calls: 1, costCents: 2 },
      { kind: "tool", calls: 1, costCents: 0 },
    ]);
  });
});
