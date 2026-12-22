import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveBlobWrite, type CipherRow } from "./account-store.ts";
import {
  applyPulledRecords,
  base64ToBytes,
  bytesToBase64,
  decryptChatRecord,
  deriveChatSyncKey,
  describeConflict,
  encryptChatRecord,
  exportChatSyncKeyHex,
  mergeSyncRecords,
  messageBody,
  reassembleConversations,
  recordsToBlobs,
  splitConversationsForSync,
  syncChatHistory,
  validateSyncPassphrase,
  type ChatSyncConversation,
  type ChatTombstone,
  type SyncBlob,
  type SyncConflict,
  type SyncRecord,
} from "./chat-sync.ts";
import { buildPayCard } from "./broker-cards.ts";

/**
 * Cross-implementation vectors, produced by the noble implementation in
 * apps/polyagent-sync (PBKDF2-SHA256, 210,000 iterations; AES-256-GCM,
 * 12-byte nonce). If these fail, the web and desktop sync keys no
 * longer agree and the two sides cannot read each other's history.
 */
const VECTOR_PASSPHRASE = "correct horse battery staple";
const VECTOR_SALT_B64 = "AQIDBAUGBwgJCgsMDQ4PEA==";
const VECTOR_KEY_HEX = "53a3945f332e928bd4b44983a3e1660d9d5f761e4d94c1e9d5309f5daa613f42";
const VECTOR_NONCE_B64 = "FRYXGBkaGxwdHh8g";
const VECTOR_CIPHERTEXT_B64 = "SWTYZg2pRQ0pREYHb45In4K+IHOPtNEbPZ/nLLJFo40Rue6+eww/voZMEmyK9qeH+t8JutHkuDQOWPNddOCUcGHzJS00USUFc5/nT0GJ9A==";
const VECTOR_PLAINTEXT = { id: "conv_1", title: "Hello", createdAt: 100, updatedAt: 200 };

function conv(id: string, updatedAt: number, messages: ChatSyncConversation["messages"] = []): ChatSyncConversation {
  return { id, title: `Chat ${id}`, createdAt: 100, updatedAt, messages };
}

function msg(id: string, content: string, createdAt: number): ChatSyncConversation["messages"][number] {
  return { id, role: "user", content, createdAt };
}

describe("chat sync crypto", () => {
  it("derives the same key bytes as the desktop (noble) implementation", async () => {
    const key = await deriveChatSyncKey(VECTOR_PASSPHRASE, VECTOR_SALT_B64);
    assert.equal(await exportChatSyncKeyHex(key), VECTOR_KEY_HEX);
  });

  it("decrypts a ciphertext produced by the desktop (noble) implementation", async () => {
    const key = await deriveChatSyncKey(VECTOR_PASSPHRASE, VECTOR_SALT_B64);
    assert.deepEqual(await decryptChatRecord(key, VECTOR_NONCE_B64, VECTOR_CIPHERTEXT_B64), VECTOR_PLAINTEXT);
  });

  it("round-trips a record and rejects a different passphrase", async () => {
    const key = await deriveChatSyncKey("correct horse battery staple", VECTOR_SALT_B64);
    const sealed = await encryptChatRecord(key, { title: "Name", body: "Call me Ada" });
    assert.equal(sealed.ciphertext.includes("Call me Ada"), false);
    assert.equal(sealed.nonce.length > 10, true);
    assert.deepEqual(await decryptChatRecord(key, sealed.nonce, sealed.ciphertext), { title: "Name", body: "Call me Ada" });
    const other = await deriveChatSyncKey("other passphrase", VECTOR_SALT_B64);
    await assert.rejects(decryptChatRecord(other, sealed.nonce, sealed.ciphertext));
  });

  it("requires a passphrase of at least 8 characters", () => {
    assert.equal(validateSyncPassphrase("short"), "Use a sync passphrase of at least 8 characters.");
    assert.equal(validateSyncPassphrase("long enough"), null);
  });

  it("base64 helpers round-trip arbitrary bytes", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    assert.deepEqual(base64ToBytes(bytesToBase64(bytes)), bytes);
  });
});

describe("chat sync records", () => {
  it("splits a conversation into a header plus one record per message", () => {
    const conversations = [conv("conv_1", 200, [msg("m1", "hi", 150), msg("m2", "hello", 160)])];
    const records = splitConversationsForSync(conversations, []);
    assert.equal(records.length, 3);
    assert.deepEqual(records[0], {
      collection: "conversations", id: "conv_1", updatedAt: 200,
      body: { id: "conv_1", title: "Chat conv_1", createdAt: 100, updatedAt: 200 },
    });
    assert.equal(records[1].collection, "messages");
    assert.deepEqual(records[1].body, {
      id: "m1", conversationId: "conv_1", role: "user", content: "hi",
      toolCalls: null, toolCallId: null, createdAt: 150,
      promptTokens: 0, completionTokens: 0, stopped: false,
    });
  });

  it("keeps message costs but never the generated image bytes", () => {
    const body = messageBody("conv_1", {
      id: "m1", role: "assistant", content: "Here's your image.", createdAt: 150,
      imageCents: 25, costCents: 3,
      usage: { inputTokens: 10, outputTokens: 20 },
    });
    assert.equal(body.imageCents, 25);
    assert.equal(body.costCents, 3);
    assert.equal("image" in body, false);
    assert.equal(JSON.stringify(body).includes("data:image"), false);
  });

  it("merges by updatedAt with the remote record winning ties", () => {
    const local: SyncRecord[] = [
      { collection: "conversations", id: "a", updatedAt: 2, body: { title: "old" } },
      { collection: "conversations", id: "b", updatedAt: 20, body: { title: "local-newer" } },
    ];
    const remote: SyncRecord[] = [
      { collection: "conversations", id: "a", updatedAt: 4, body: { title: "new" } },
      { collection: "conversations", id: "b", updatedAt: 10, body: { title: "remote-older" } },
      { collection: "conversations", id: "c", updatedAt: 10, body: { title: "remote-only" } },
    ];
    const merged = mergeSyncRecords(local, remote);
    assert.deepEqual(merged.find((r) => r.id === "a")?.body, { title: "new" });
    assert.deepEqual(merged.find((r) => r.id === "b")?.body, { title: "local-newer" });
    assert.deepEqual(merged.find((r) => r.id === "c")?.body, { title: "remote-only" });
    const tie = mergeSyncRecords(
      [{ collection: "conversations", id: "a", updatedAt: 10, body: { title: "local" } }],
      [{ collection: "conversations", id: "a", updatedAt: 10, body: { title: "remote" } }],
    );
    assert.deepEqual(tie[0].body, { title: "remote" });
  });

  it("reassembles headers and messages, drops orphans, and honors tombstones", () => {
    const records: SyncRecord[] = [
      { collection: "conversations", id: "c1", updatedAt: 200, body: { id: "c1", title: "One", createdAt: 100, updatedAt: 200 } },
      { collection: "messages", id: "m1", updatedAt: 150, body: { id: "m1", conversationId: "c1", role: "user", content: "hi", createdAt: 150 } },
      { collection: "messages", id: "m2", updatedAt: 160, body: { id: "m2", conversationId: "c1", role: "assistant", content: "hello", createdAt: 160 } },
      // Orphan: no header for c2.
      { collection: "messages", id: "m9", updatedAt: 170, body: { id: "m9", conversationId: "c2", role: "user", content: "lost", createdAt: 170 } },
      // Deleted conversation: header + messages all gone.
      { collection: "conversations", id: "c3", updatedAt: 300, deleted: true },
      { collection: "messages", id: "m3", updatedAt: 180, body: { id: "m3", conversationId: "c3", role: "user", content: "gone", createdAt: 180 } },
    ];
    const out = reassembleConversations(records);
    assert.equal(out.length, 1);
    assert.equal(out[0].id, "c1");
    assert.deepEqual(out[0].messages.map((m) => m.id), ["m1", "m2"]);
  });

  it("keeps remote tombstones so a later push cannot resurrect the record", () => {
    const local = [conv("c1", 200, [msg("m1", "hi", 150)])];
    const pulled: SyncRecord[] = [{ collection: "conversations", id: "c1", updatedAt: 300, deleted: true }];
    const merged = applyPulledRecords(local, [], pulled);
    assert.deepEqual(merged.conversations, []);
    assert.deepEqual(merged.tombstones, [{ collection: "conversations", id: "c1", updatedAt: 300 }]);
    // A stale local edit does not beat a newer remote tombstone.
    const stale = applyPulledRecords([conv("c1", 250, [msg("m1", "hi", 150)])], [], pulled);
    assert.deepEqual(stale.conversations, []);
  });

  it("skips a record whose ciphertext exceeds the server cap", async () => {
    const key = await deriveChatSyncKey(VECTOR_PASSPHRASE, VECTOR_SALT_B64);
    const huge = "x".repeat(600_000);
    const { blobs, skipped } = await recordsToBlobs(key, [
      { collection: "messages", id: "m1", updatedAt: 1, body: { content: huge } },
      { collection: "messages", id: "m2", updatedAt: 2, body: { content: "small" } },
    ]);
    assert.equal(blobs.length, 1);
    assert.equal(blobs[0].id, "m2");
    assert.equal(skipped.length, 1);
    assert.equal(skipped[0].id, "m1");
  });

  it("describes a kept conflict from its decrypted body", async () => {
    const key = await deriveChatSyncKey(VECTOR_PASSPHRASE, VECTOR_SALT_B64);
    const sealed = await encryptChatRecord(key, { id: "c1", title: "Lost title", createdAt: 100, updatedAt: 5 });
    const conflict: SyncConflict = {
      collection: "conversations", id: "c1", nonce: sealed.nonce, ciphertext: sealed.ciphertext,
      updatedAt: 5, supersededByUpdatedAt: 10, recordedAt: 1000,
    };
    assert.deepEqual(await describeConflict(key, conflict), { title: "Lost title", snippet: "" });
    const other = await deriveChatSyncKey("other passphrase", VECTOR_SALT_B64);
    assert.equal(await describeConflict(other, conflict), null);
  });
});

/** A fake sync server: the real server conflict rule, in memory. */
function fakeSyncServer() {
  const blobs = new Map<string, CipherRow>();
  const conflicts: Array<SyncConflict & { userId: string }> = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const href = String(url);
    if (href.endsWith("/api/sync/push") && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { blobs: SyncBlob[] };
      const found: Array<{ collection: string; id: string; updatedAt: number; supersededByUpdatedAt: number }> = [];
      for (const blob of body.blobs) {
        const key = `user\n${blob.collection}\n${blob.id}`;
        const decision = resolveBlobWrite(blobs.get(key) ?? null, blob, 1_000);
        if (decision.outcome === "stored") blobs.set(key, { ...blob });
        if (decision.conflict) {
          found.push({ collection: blob.collection, id: blob.id, updatedAt: decision.conflict.updatedAt, supersededByUpdatedAt: decision.conflict.supersededByUpdatedAt });
          conflicts.push({ ...decision.conflict, userId: "user" });
        }
      }
      return new Response(JSON.stringify({ ok: true, stored: body.blobs.length, conflicts: found }), { status: 200 });
    }
    if (href.includes("/api/sync/pull")) {
      const since = Number(new URL(href, "https://polyagent.cloud").searchParams.get("since") ?? "0");
      const out = [...blobs.values()].filter((row) => row.updatedAt > since);
      return new Response(JSON.stringify({ ok: true, blobs: out, conflicts }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, blobs, conflicts };
}

describe("syncChatHistory round-trip", () => {
  it("converges two devices: A pushes, B pulls the same history", async () => {
    const server = fakeSyncServer();
    const key = await deriveChatSyncKey(VECTOR_PASSPHRASE, VECTOR_SALT_B64);
    const deviceA = [conv("c1", 200, [msg("m1", "hi", 150), msg("m2", "hello", 160)])];
    const pushed = await syncChatHistory({
      token: "token-a", key, conversations: deviceA, tombstones: [], restoredAt: {},
      lastPushAt: 0, lastPullAt: 0, fetchImpl: server.fetchImpl,
    });
    assert.equal(pushed.pushed, 3);
    assert.equal(pushed.pulled, 3);
    assert.deepEqual(pushed.conflicts, []);
    assert.equal(pushed.lastPushAt, 200);
    assert.equal(pushed.lastPullAt, 200);

    const pulled = await syncChatHistory({
      token: "token-b", key, conversations: [], tombstones: [], restoredAt: {},
      lastPushAt: 0, lastPullAt: 0, fetchImpl: server.fetchImpl,
    });
    assert.equal(pulled.conversations.length, 1);
    assert.equal(pulled.conversations[0].title, "Chat c1");
    assert.deepEqual(pulled.conversations[0].messages.map((m) => m.content), ["hi", "hello"]);
    // A second round pushes nothing new.
    const again = await syncChatHistory({
      token: "token-a", key, conversations: pushed.conversations, tombstones: [], restoredAt: {},
      lastPushAt: pushed.lastPushAt, lastPullAt: pushed.lastPullAt, fetchImpl: server.fetchImpl,
    });
    assert.equal(again.pushed, 0);
    assert.equal(again.pulled, 0);
  });

  it("surfaces the losing version as a conflict instead of dropping it", async () => {
    const server = fakeSyncServer();
    const key = await deriveChatSyncKey(VECTOR_PASSPHRASE, VECTOR_SALT_B64);
    // Device A writes the chat at updatedAt 200; device B's older copy
    // (updatedAt 100) arrives after and loses.
    await syncChatHistory({
      token: "token-a", key, conversations: [conv("c1", 200, [msg("m1", "new", 150)])],
      tombstones: [], restoredAt: {}, lastPushAt: 0, lastPullAt: 0, fetchImpl: server.fetchImpl,
    });
    const losing = await syncChatHistory({
      token: "token-b", key, conversations: [conv("c1", 100, [msg("m0", "old", 140)])],
      tombstones: [], restoredAt: {}, lastPushAt: 0, lastPullAt: 0, fetchImpl: server.fetchImpl,
    });
    assert.equal(losing.pushedConflicts, 1);
    assert.equal(losing.conflicts.length, 1);
    assert.equal(losing.conflicts[0].id, "c1");
    assert.equal(losing.conflicts[0].updatedAt, 100);
    assert.equal(losing.conflicts[0].supersededByUpdatedAt, 200);
    // The loser is still readable with the passphrase.
    const described = await describeConflict(key, losing.conflicts[0]);
    assert.equal(described?.title, "Chat c1");
    // And the winner is what a fresh pull returns: A's newer header
    // and message, plus B's own older message under its own id.
    assert.equal(losing.conversations[0].messages.find((m) => m.id === "m1")?.content, "new");
  });

  it("fails when the passphrase does not match the account", async () => {
    const server = fakeSyncServer();
    const key = await deriveChatSyncKey(VECTOR_PASSPHRASE, VECTOR_SALT_B64);
    await syncChatHistory({
      token: "token-a", key, conversations: [conv("c1", 200, [msg("m1", "hi", 150)])],
      tombstones: [], restoredAt: {}, lastPushAt: 0, lastPullAt: 0, fetchImpl: server.fetchImpl,
    });
    const wrong = await deriveChatSyncKey("other passphrase", VECTOR_SALT_B64);
    await assert.rejects(
      syncChatHistory({
        token: "token-b", key: wrong, conversations: [], tombstones: [], restoredAt: {},
        lastPushAt: 0, lastPullAt: 0, fetchImpl: server.fetchImpl,
      }),
      /passphrase does not match/,
    );
  });

  it("propagates a delete as a tombstone to the other device", async () => {
    const server = fakeSyncServer();
    const key = await deriveChatSyncKey(VECTOR_PASSPHRASE, VECTOR_SALT_B64);
    const first = await syncChatHistory({
      token: "token-a", key, conversations: [conv("c1", 200, [msg("m1", "hi", 150)])],
      tombstones: [], restoredAt: {}, lastPushAt: 0, lastPullAt: 0, fetchImpl: server.fetchImpl,
    });
    const tombstones: ChatTombstone[] = [
      { collection: "conversations", id: "c1", updatedAt: 500 },
      { collection: "messages", id: "m1", updatedAt: 500 },
    ];
    const deleted = await syncChatHistory({
      token: "token-a", key, conversations: [], tombstones,
      restoredAt: {}, lastPushAt: first.lastPushAt, lastPullAt: first.lastPullAt, fetchImpl: server.fetchImpl,
    });
    assert.equal(deleted.pushed, 2);
    const other = await syncChatHistory({
      token: "token-b", key, conversations: [conv("c1", 200, [msg("m1", "hi", 150)])],
      tombstones: [], restoredAt: {}, lastPushAt: 0, lastPullAt: 0, fetchImpl: server.fetchImpl,
    });
    assert.deepEqual(other.conversations, []);
    assert.equal(other.tombstones.length, 2);
  });
});

describe("broker cards in the encrypted sync payload", () => {
  it("round-trips a card through split + reassemble, inside the body", async () => {
    const card = buildPayCard(
      { recipientName: "Pilot Agent", amountUsd: "25.00", note: null },
      { verified: true, creditScore: 349, creditScoreBand: "New", handle: "pilot-agent", agentId: 6 },
      Date.parse("2026-12-14T16:00:00Z"),
      {},
    );
    const conversation = conv("c1", 200, [
      { id: "m1", role: "assistant", content: "Here's the payment.", createdAt: 150, cards: [card] },
    ]);
    const records = splitConversationsForSync([conversation], []);
    const messageRecord = records.find((record) => record.collection === "messages")!;
    assert.deepEqual((messageRecord.body as { cards?: unknown[] }).cards?.length, 1);
    // Encrypt + decrypt: the card is inside the ciphertext, and the
    // server-facing blob carries no readable card fields.
    const key = await deriveChatSyncKey(VECTOR_PASSPHRASE, VECTOR_SALT_B64);
    const { blobs, skipped } = await recordsToBlobs(key, records);
    assert.equal(skipped.length, 0);
    assert.ok(!JSON.stringify(blobs).includes("Pilot Agent"));
    const out = reassembleConversations(records);
    assert.equal(out[0].messages[0].cards?.[0].counterparty?.credit_score, 349);
    assert.equal(out[0].messages[0].cards?.[0].counterparty?.handle, "pilot-agent");
  });

  it("drops a malformed synced card but keeps the message", () => {
    const records: SyncRecord[] = [
      { collection: "conversations", id: "c1", updatedAt: 200, body: { id: "c1", title: "Chat", createdAt: 100, updatedAt: 200 } },
      {
        collection: "messages", id: "m1", updatedAt: 150,
        body: { id: "m1", conversationId: "c1", role: "assistant", content: "hi", createdAt: 150, cards: [{ junk: true }, "nope"] },
      },
    ];
    const out = reassembleConversations(records);
    assert.equal(out[0].messages[0].content, "hi");
    assert.equal(out[0].messages[0].cards, undefined);
  });
});
