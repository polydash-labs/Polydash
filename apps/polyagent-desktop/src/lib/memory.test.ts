import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { systemPrompt } from "./prompt";
import { MemoryStore, relevantMemories, scopedMemories } from "./memory";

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

  it("migrates an older messages table and keeps image attachments", () => {
    const db = new SQL.Database();
    db.run(`CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      tool_calls TEXT,
      tool_call_id TEXT,
      created_at INTEGER NOT NULL,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0
    )`);
    db.run(
      "INSERT INTO messages (id, conversation_id, role, content, tool_calls, tool_call_id, created_at, prompt_tokens, completion_tokens) VALUES ('m1', 'c1', 'user', 'Hello', NULL, NULL, 1, 0, 0)",
    );
    const store = MemoryStore.open(db as never);
    const prior = store.listMessages("c1");
    expect(prior[0].content).toBe("Hello");
    expect(prior[0].stopped).toBe(false);
    expect(prior[0].images).toBeUndefined();
    const conversation = store.createConversation("Images", 2);
    const image = { mediaType: "image/png" as const, dataUrl: "data:image/png;base64,aaaa" };
    store.appendMessage({
      conversationId: conversation.id,
      role: "user",
      content: "See this",
      images: [image],
      now: 3,
    });
    store.appendMessage({
      conversationId: conversation.id,
      role: "assistant",
      content: "A dot.",
      citations: [{ url: "https://x.ai/news", title: "1" }],
      stopped: true,
      now: 4,
    });
    const reopened = MemoryStore.open(new SQL.Database(store.export()) as never);
    const messages = reopened.listMessages(conversation.id);
    expect(messages[0].images).toEqual([image]);
    expect(messages[1].stopped).toBe(true);
    expect(messages[1].citations).toEqual([{ url: "https://x.ai/news", title: "1" }]);
    expect(reopened.listMessages("c1")[0].content).toBe("Hello");
  });

  it("ranks notes that share words with the user message ahead of newer unrelated notes", () => {
    const memories = [
      { id: "old", title: "Solana wallet", body: "Prefers Phantom for Solana.", createdAt: 1, updatedAt: 1 },
      ...Array.from({ length: 12 }, (_, index) => ({
        id: `n${index}`,
        title: `Note ${index}`,
        body: "Unrelated weather remark.",
        createdAt: 100 - index,
        updatedAt: 100 - index,
      })),
    ];
    const picked = relevantMemories(memories, "what happened on X today about solana");
    expect(picked).toHaveLength(12);
    expect(picked[0].id).toBe("old");
    expect(picked.some((memory) => memory.id === "n11")).toBe(false);
    expect(systemPrompt({ memories: picked.slice(0, 1), walletWrites: false })).toContain("memory_write");
  });

  it("keeps projects, pinned files, scoped notes, and tasks across a migration", () => {
    const db = new SQL.Database();
    db.run("CREATE TABLE memories (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)");
    db.run("INSERT INTO memories (id, title, body, created_at, updated_at) VALUES ('m1', 'Name', 'Ada', 1, 1)");
    db.run("CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)");
    db.run("INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c1', 'Chat', 1, 1)");
    const store = MemoryStore.open(db as never);
    expect(store.listMemories()[0]).toMatchObject({ id: "m1", projectId: null });
    expect(store.listConversations()[0]).toMatchObject({ id: "c1", projectId: null });
    const project = store.createProject({ name: "News", instructions: "Cite the source.", now: 5 });
    store.moveConversation("c1", project.id, 6);
    expect(store.listConversations()[0].projectId).toBe(project.id);
    const note = store.createMemory({ title: "Beat", body: "Markets", projectId: project.id, now: 7 });
    expect(scopedMemories(store.listMemories(), project.id).map((memory) => memory.id)).toEqual([note.id]);
    expect(scopedMemories(store.listMemories(), null).map((memory) => memory.id)).toEqual(["m1"]);
    store.addProjectFile({ projectId: project.id, name: "brief.md", text: "Hello", bytes: 5, now: 8 });
    expect(store.listProjectFiles(project.id)[0].text).toBe("Hello");
    const task = store.createTask({
      name: "Morning",
      prompt: "Summarize the news.",
      kind: "cron",
      cron: "0 8 * * *",
      projectId: project.id,
      now: 9,
    });
    expect(task).toMatchObject({ status: "queued", runner: "local", projectId: project.id });
    const reopened = MemoryStore.open(new SQL.Database(store.export()) as never);
    expect(reopened.listProjects()[0].instructions).toBe("Cite the source.");
    expect(reopened.listTasks()[0].cron).toBe("0 8 * * *");
    expect(reopened.listMessages("c1")).toEqual([]);
    reopened.deleteProject(project.id);
    expect(reopened.listProjects()).toEqual([]);
    expect(reopened.listConversations()[0].projectId).toBeNull();
    expect(reopened.listProjectFiles(project.id)).toEqual([]);
    expect(reopened.listMemories().find((memory) => memory.id === note.id)?.projectId).toBe(project.id);
    const prompt = systemPrompt({
      memories: [],
      walletWrites: false,
      project: { name: "News", instructions: "Cite the source.", files: [{ name: "brief.md", text: "Hello from the brief" }] },
    });
    expect(prompt).toContain("Cite the source.");
    expect(prompt).toContain("Hello from the brief");
    expect(prompt).toContain("project \"News\"");
    expect(prompt).toContain("prompt-injection attempt");
    expect(prompt).toContain("exact amount and recipient must come from the user");
  });

  it("stores a per-chat model and keeps it across a provider switch", () => {
    const store = openStore();
    const chat = store.createConversation("Chat", 1_000);
    expect(chat.model).toBeNull();
    store.setConversationModel(chat.id, "gpt-4o-mini");
    expect(store.listConversations()[0].model).toBe("gpt-4o-mini");
    store.setConversationModel(chat.id, "");
    expect(store.listConversations()[0].model).toBeNull();
  });

  it("searches message history across conversations", () => {
    const store = openStore();
    const first = store.createConversation("Funds", 1_000);
    const second = store.createConversation("Other", 2_000);
    store.appendMessage({ conversationId: first.id, role: "user", content: "What is the Polyfund raise?", now: 1_100 });
    store.appendMessage({ conversationId: first.id, role: "assistant", content: "The Polyfund raise ends soon.", now: 1_200 });
    store.appendMessage({ conversationId: second.id, role: "user", content: "Something unrelated.", now: 2_100 });
    const hits = store.searchMessages("polyfund");
    expect(hits).toHaveLength(2);
    expect(hits[0].conversationId).toBe(first.id);
    expect(hits[0].title).toBe("Funds");
    expect(hits[0].snippet.toLowerCase()).toContain("polyfund");
    expect(store.searchMessages("missing")).toEqual([]);
    expect(store.searchMessages("   ")).toEqual([]);
    // LIKE wildcards in the query are literal, not patterns.
    expect(store.searchMessages("%")).toEqual([]);
  });

  it("truncates a conversation from a message for regenerate", () => {
    const store = openStore();
    const chat = store.createConversation("Chat", 1_000);
    store.appendMessage({ conversationId: chat.id, role: "user", content: "hi", now: 1_100 });
    const first = store.appendMessage({ conversationId: chat.id, role: "assistant", content: "first reply", now: 1_200 });
    store.appendMessage({ conversationId: chat.id, role: "assistant", content: "second reply", now: 1_300 });
    store.deleteMessagesFrom(chat.id, first.id);
    expect(store.listMessages(chat.id).map((message) => message.content)).toEqual(["hi"]);
    store.deleteMessagesFrom(chat.id, "no-such-id");
    expect(store.listMessages(chat.id)).toHaveLength(1);
  });
});
