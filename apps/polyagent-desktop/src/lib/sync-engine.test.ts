import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { decryptJson, deriveSyncKey, randomBytes } from "polyagent-sync";
import { MemoryStore } from "./memory";
import { requestMagicCode, verifyMagicCode } from "./account-client";
import { syncEncrypted, type SyncConflict } from "./sync-engine";

const require = createRequire(import.meta.url);
let SQL: Awaited<ReturnType<typeof initSqlJs>>;

beforeAll(async () => {
  const wasmPath = require.resolve("sql.js/dist/sql-wasm.wasm");
  SQL = await initSqlJs({ wasmBinary: readFileSync(wasmPath) });
});

function openStore(): MemoryStore {
  return MemoryStore.open(new SQL.Database() as never);
}

interface BlobWire {
  collection: string;
  id: string;
  nonce: string;
  ciphertext: string;
  updatedAt: number;
}

/**
 * A fake of the hosted sync routes that implements the real server rule
 * (apps/polyagent-web/lib/account-store.ts `resolveBlobWrite`): last
 * write wins by updatedAt, and the losing version is kept as a conflict
 * row and returned on pull — never silently discarded.
 */
function createFakeServer() {
  const blobs: BlobWire[] = [];
  const conflicts: SyncConflict[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = init?.body ? String(init.body) : "";
    expect(body.includes("Call me Ada")).toBe(false);
    expect(body.includes("Call me Bob")).toBe(false);
    expect(body.includes("sk-secret")).toBe(false);
    if (url.endsWith("/api/sync/push")) {
      const parsed = JSON.parse(body) as { blobs: BlobWire[] };
      const created: Array<{ collection: string; id: string; updatedAt: number; supersededByUpdatedAt: number }> = [];
      for (const blob of parsed.blobs) {
        const index = blobs.findIndex((item) => item.collection === blob.collection && item.id === blob.id);
        const existing = index >= 0 ? blobs[index] : null;
        if (!existing) {
          blobs.push(blob);
        } else if (existing.nonce === blob.nonce && existing.ciphertext === blob.ciphertext) {
          // Identical re-push: same content, no conflict.
        } else if (blob.updatedAt === existing.updatedAt) {
          // Same-timestamp re-push (freshly re-encrypted): not a conflict.
          blobs[index] = blob;
        } else if (blob.updatedAt > existing.updatedAt) {
          conflicts.push({ ...existing, supersededByUpdatedAt: blob.updatedAt, recordedAt: Date.now() });
          created.push({ collection: existing.collection, id: existing.id, updatedAt: existing.updatedAt, supersededByUpdatedAt: blob.updatedAt });
          blobs[index] = blob;
        } else {
          conflicts.push({ ...blob, supersededByUpdatedAt: existing.updatedAt, recordedAt: Date.now() });
          created.push({ collection: blob.collection, id: blob.id, updatedAt: blob.updatedAt, supersededByUpdatedAt: existing.updatedAt });
        }
      }
      return new Response(JSON.stringify({ ok: true, stored: parsed.blobs.length, conflicts: created }), { status: 200 });
    }
    const since = Number(new URL(url).searchParams.get("since") ?? "0");
    return new Response(JSON.stringify({
      ok: true,
      blobs: blobs.filter((blob) => blob.updatedAt > since),
      conflicts,
    }), { status: 200 });
  };
  return { fetchImpl, blobs, conflicts };
}

describe("encrypted sync", () => {
  // Flaky at the 5s default under load (passes alone in ~3s): the wasm
  // init plus three encrypted round trips need headroom.
  it("copies a note to another device and does not upload the plaintext or an API key", { timeout: 30_000 }, async () => {
    const local = openStore();
    local.createMemory({ id: "note-1", title: "Name", body: "Call me Ada", now: 50 });
    const remote = openStore();
    const { fetchImpl } = createFakeServer();
    const key = deriveSyncKey("correct horse", randomBytes(16));
    const first = await syncEncrypted({
      store: local,
      key,
      baseUrl: "https://polyagent.cloud",
      sessionToken: "session",
      since: 0,
      fetchImpl,
    });
    expect(first.pushed).toBeGreaterThan(0);
    expect(first.conflicts).toEqual([]);
    expect(first.pushedConflicts).toBe(0);
    const second = await syncEncrypted({
      store: remote,
      key,
      baseUrl: "https://polyagent.cloud",
      sessionToken: "session",
      since: 0,
      fetchImpl,
    });
    expect(second.pulled).toBe(first.pushed);
    expect(remote.listMemories().map((memory) => memory.body)).toEqual(["Call me Ada"]);

    local.deleteMemory("note-1");
    await syncEncrypted({ store: local, key, baseUrl: "https://polyagent.cloud", sessionToken: "session", since: first.since, fetchImpl });
    await syncEncrypted({ store: remote, key, baseUrl: "https://polyagent.cloud", sessionToken: "session", since: second.since, fetchImpl });
    expect(remote.listMemories()).toEqual([]);
  });

  it("keeps both versions when two devices edit the same note", { timeout: 30_000 }, async () => {
    const local = openStore();
    local.createMemory({ id: "note-1", title: "Name", body: "Call me Ada", now: 50 });
    const remote = openStore();
    remote.createMemory({ id: "note-1", title: "Name", body: "Call me Bob", now: 200 });
    const { fetchImpl } = createFakeServer();
    const key = deriveSyncKey("correct horse", randomBytes(16));

    // Device A syncs its older version first.
    const first = await syncEncrypted({
      store: local, key, baseUrl: "https://polyagent.cloud", sessionToken: "session", since: 0, fetchImpl,
    });
    expect(first.conflicts).toEqual([]);

    // Device B syncs the newer edit: it wins, and A's older version is
    // kept as a conflict — decryptable with the same passphrase.
    const second = await syncEncrypted({
      store: remote, key, baseUrl: "https://polyagent.cloud", sessionToken: "session", since: 0, fetchImpl,
    });
    expect(second.conflicts).toHaveLength(1);
    expect(second.conflicts[0].collection).toBe("memories");
    expect(second.conflicts[0].id).toBe("note-1");
    expect(second.conflicts[0].updatedAt).toBe(50);
    expect(second.conflicts[0].supersededByUpdatedAt).toBe(200);
    const loser = decryptJson(key, second.conflicts[0].nonce, second.conflicts[0].ciphertext) as { body: string };
    expect(loser.body).toBe("Call me Ada");
    expect(remote.listMemories().map((memory) => memory.body)).toEqual(["Call me Bob"]);

    // Device A syncs again: it receives the winner and the kept loser.
    const third = await syncEncrypted({
      store: local, key, baseUrl: "https://polyagent.cloud", sessionToken: "session", since: first.since, fetchImpl,
    });
    expect(third.pushedConflicts).toBe(0);
    expect(third.conflicts).toHaveLength(1);
    expect(local.listMemories().map((memory) => memory.body)).toEqual(["Call me Bob"]);
    const loserAgain = decryptJson(key, third.conflicts[0].nonce, third.conflicts[0].ciphertext) as { body: string };
    expect(loserAgain.body).toBe("Call me Ada");
  });

  it("counts a push that loses to a newer server version", { timeout: 30_000 }, async () => {
    const newer = openStore();
    newer.createMemory({ id: "note-1", title: "Name", body: "Call me Bob", now: 200 });
    const older = openStore();
    older.createMemory({ id: "note-1", title: "Name", body: "Call me Ada", now: 100 });
    const { fetchImpl } = createFakeServer();
    const key = deriveSyncKey("correct horse", randomBytes(16));
    await syncEncrypted({
      store: newer, key, baseUrl: "https://polyagent.cloud", sessionToken: "session", since: 0, fetchImpl,
    });
    // The older device pushes its edit after the newer one is live: the
    // push reports the conflict, and the pull brings the winner plus the
    // kept older copy.
    const result = await syncEncrypted({
      store: older, key, baseUrl: "https://polyagent.cloud", sessionToken: "session", since: 0, fetchImpl,
    });
    expect(result.pushedConflicts).toBe(1);
    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0].updatedAt).toBe(100);
    const loser = decryptJson(key, result.conflicts[0].nonce, result.conflicts[0].ciphertext) as { body: string };
    expect(loser.body).toBe("Call me Ada");
    expect(older.listMemories().map((memory) => memory.body)).toEqual(["Call me Bob"]);
  });

  it("does not call a same-timestamp re-push a conflict", { timeout: 30_000 }, async () => {
    const local = openStore();
    local.createMemory({ id: "note-1", title: "Name", body: "Call me Ada", now: 50 });
    const { fetchImpl } = createFakeServer();
    const key = deriveSyncKey("correct horse", randomBytes(16));
    const first = await syncEncrypted({
      store: local, key, baseUrl: "https://polyagent.cloud", sessionToken: "session", since: 0, fetchImpl,
    });
    expect(first.conflicts).toEqual([]);
    // A full re-push from scratch (what mobile does on every sync)
    // re-encrypts the same version with a fresh nonce. Same updatedAt,
    // so it replaces the row without recording a conflict.
    const again = await syncEncrypted({
      store: local, key, baseUrl: "https://polyagent.cloud", sessionToken: "session", since: 0, fetchImpl,
    });
    expect(again.pushedConflicts).toBe(0);
    expect(again.conflicts).toEqual([]);
    expect(local.listMemories().map((memory) => memory.body)).toEqual(["Call me Ada"]);
  });

  it("asks for a code and signs in without sending a session back to the magic-link route", async () => {
    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { email?: string; code?: string };
      if (!body.code) return new Response(JSON.stringify({ ok: true, delivery: "dev", devCode: "ABCD-2345" }), { status: 200 });
      return new Response(JSON.stringify({
        ok: true,
        sessionToken: "session-token",
        email: body.email,
        userId: "user-1",
        syncSalt: "salt-value-012345",
      }), { status: 200 });
    };
    const requested = await requestMagicCode("http://127.0.0.1:3000/", "ada@example.com", fetchImpl);
    expect(requested.devCode).toBe("ABCD-2345");
    const session = await verifyMagicCode("http://127.0.0.1:3000", "ada@example.com", "ABCD-2345", fetchImpl);
    expect(session.sessionToken).toBe("session-token");
    expect(session.syncSalt).toBe("salt-value-012345");
  });
});
