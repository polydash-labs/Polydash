import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { deriveSyncKey, randomBytes } from "polyagent-sync";
import { MemoryStore } from "./memory";
import { requestMagicCode, verifyMagicCode } from "./account-client";
import { syncEncrypted } from "./sync-engine";

const require = createRequire(import.meta.url);
let SQL: Awaited<ReturnType<typeof initSqlJs>>;

beforeAll(async () => {
  const wasmPath = require.resolve("sql.js/dist/sql-wasm.wasm");
  SQL = await initSqlJs({ wasmBinary: readFileSync(wasmPath) });
});

function openStore(): MemoryStore {
  return MemoryStore.open(new SQL.Database() as never);
}

describe("encrypted sync", () => {
  // Flaky at the 5s default under load (passes alone in ~3s): the wasm
  // init plus three encrypted round trips need headroom.
  it("copies a note to another device and does not upload the plaintext or an API key", { timeout: 30_000 }, async () => {
    const local = openStore();
    local.createMemory({ id: "note-1", title: "Name", body: "Call me Ada", now: 50 });
    const remote = openStore();
    const blobs: Array<{ collection: string; id: string; nonce: string; ciphertext: string; updatedAt: number }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      const body = init?.body ? String(init.body) : "";
      expect(body.includes("Call me Ada")).toBe(false);
      expect(body.includes("sk-secret")).toBe(false);
      if (url.endsWith("/api/sync/push")) {
        const parsed = JSON.parse(body) as { blobs: typeof blobs };
        for (const blob of parsed.blobs) {
          const index = blobs.findIndex((item) => item.collection === blob.collection && item.id === blob.id);
          if (index >= 0 && blobs[index].updatedAt <= blob.updatedAt) blobs[index] = blob;
          else if (index < 0) blobs.push(blob);
        }
        return new Response(JSON.stringify({ ok: true, stored: parsed.blobs.length }), { status: 200 });
      }
      const since = Number(new URL(url).searchParams.get("since") ?? "0");
      return new Response(JSON.stringify({ ok: true, blobs: blobs.filter((blob) => blob.updatedAt > since) }), { status: 200 });
    };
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
