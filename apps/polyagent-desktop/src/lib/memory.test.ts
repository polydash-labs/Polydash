import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { MemoryStore } from "./memory";

const require = createRequire(import.meta.url);

let SQL: Awaited<ReturnType<typeof initSqlJs>>;

beforeAll(async () => {
  const wasmPath = require.resolve("sql.js/dist/sql-wasm.wasm");
  SQL = await initSqlJs({ wasmBinary: readFileSync(wasmPath) });
});

function openStore(): MemoryStore {
  return MemoryStore.open(new SQL.Database() as never);
}

describe("memory", () => {
  it("creates, edits, searches, and deletes user-visible memories", () => {
    const store = MemoryStore.open(new SQL.Database() as never);
    const created = store.createMemory({
      title: "Preferred name",
      body: "Call me Jon in drafts.",
      now: 1_000,
    });
    expect(created.title).toBe("Preferred name");
    expect(store.listMemories()).toHaveLength(1);
    store.updateMemory(created.id, { body: "Call me Jonathan in drafts." }, 2_000);
    expect(store.searchMemories("jonathan")).toHaveLength(1);
    expect(store.searchMemories("missing")).toHaveLength(0);
    store.deleteMemory(created.id);
    expect(store.listMemories()).toEqual([]);
    expect(() => store.createMemory({ title: "   ", body: "x" })).toThrow(/Title/);
  });

  it("keeps conversation history and settings in the same database", () => {
    const store = openStore();
    const conversation = store.createConversation("First chat", 5_000);
    store.appendMessage({
      conversationId: conversation.id,
      role: "user",
      content: "Hello",
      now: 5_100,
      promptTokens: 3,
    });
    store.appendMessage({
      conversationId: conversation.id,
      role: "assistant",
      content: "Hi",
      now: 5_200,
      completionTokens: 2,
    });
    const messages = store.listMessages(conversation.id);
    expect(messages.map((message) => message.content)).toEqual(["Hello", "Hi"]);
    expect(messages[0].promptTokens).toBe(3);
    store.setSetting("providerId", "xai");
    expect(store.getSetting("providerId")).toBe("xai");
    expect(store.getSetting("missing")).toBeNull();
    const bytes = store.export();
    const reopened = MemoryStore.open(new SQL.Database(bytes) as never);
    expect(reopened.listMessages(conversation.id)).toHaveLength(2);
    expect(reopened.getSetting("providerId")).toBe("xai");
    reopened.deleteConversation(conversation.id);
    expect(reopened.listMessages(conversation.id)).toEqual([]);
  });

  it("stores routines and MCP servers", () => {
    const store = openStore();
    const routine = store.createRoutine({
      name: "Morning note",
      cron: "0 9 * * *",
      prompt: "Summarize what you remember.",
      now: 10,
    });
    expect(store.listRoutines()[0].enabled).toBe(true);
    store.updateRoutine(routine.id, { enabled: false, lastRunAt: 20 });
    expect(store.listRoutines()[0]).toMatchObject({ enabled: false, lastRunAt: 20 });
    store.deleteRoutine(routine.id);
    expect(store.listRoutines()).toEqual([]);
    store.upsertMcpServer({
      id: "polypad",
      name: "Polypad",
      transport: "http",
      config: "{\"url\":\"https://polypad.family/api/mcp\"}",
      enabled: true,
    });
    expect(store.listMcpServers()[0].name).toBe("Polypad");
    store.deleteMcpServer("polypad");
    expect(store.listMcpServers()).toEqual([]);
  });
});
