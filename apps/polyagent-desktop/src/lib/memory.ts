/**
 * Local memory. The store is SQLite (sql.js, which is SQLite compiled to
 * WASM). The desktop app persists the bytes in the app data directory.
 * Memories are user-visible and editable; nothing here is hidden.
 */

import type { FileAttachment } from "./files";
import { isFileAttachment } from "./files";
import { isImageAttachment, type ImageAttachment } from "./images";
import type { ResearchStep } from "./research";

export interface SqlStatement {
  bind(values: Array<string | number | null>): void;
  step(): boolean;
  getAsObject(): Record<string, string | number | Uint8Array | null>;
  free(): void;
}

export interface SqlDatabase {
  run(sql: string, params?: Array<string | number | null>): void;
  exec(sql: string): void;
  prepare(sql: string): SqlStatement;
  export(): Uint8Array;
}

export interface MemoryRecord {
  id: string;
  title: string;
  body: string;
  projectId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ConversationRecord {
  id: string;
  title: string;
  projectId?: string | null;
  /** Model picked for this chat in the header; null means the global default. */
  model?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectRecord {
  id: string;
  name: string;
  instructions: string;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectFileRecord {
  id: string;
  projectId: string;
  name: string;
  text: string;
  bytes: number;
  createdAt: number;
}

export type TaskKind = "background" | "once" | "cron";
export type TaskStatus = "queued" | "running" | "waiting" | "done" | "failed";
export type TaskRunnerKind = "local" | "cloud";

export interface TaskRecord {
  id: string;
  projectId: string | null;
  name: string;
  prompt: string;
  kind: TaskKind;
  cron: string | null;
  runAt: number | null;
  status: TaskStatus;
  conversationId: string | null;
  result: string | null;
  enabled: boolean;
  lastRunAt: number | null;
  /** local runs in this app. cloud is reserved for a future runner on the cloud computer. */
  runner: TaskRunnerKind;
  createdAt: number;
  updatedAt: number;
}

export interface StoredCitation {
  url: string;
  title: string;
}

export interface StoredMessage {
  id: string;
  conversationId: string;
  role: "user" | "assistant" | "tool";
  content: string;
  toolCalls: string | null;
  toolCallId: string | null;
  createdAt: number;
  promptTokens: number;
  completionTokens: number;
  images?: ImageAttachment[];
  citations?: StoredCitation[];
  files?: FileAttachment[];
  generatedImages?: ImageAttachment[];
  research?: ResearchStep[];
  stopped: boolean;
}

export interface RoutineRecord {
  id: string;
  name: string;
  cron: string;
  prompt: string;
  enabled: boolean;
  lastRunAt: number | null;
  createdAt: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  project_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  project_id TEXT,
  model TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  tool_calls TEXT,
  tool_call_id TEXT,
  created_at INTEGER NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  images TEXT,
  citations TEXT,
  stopped INTEGER NOT NULL DEFAULT 0,
  files TEXT,
  generated_images TEXT,
  research TEXT
);
CREATE TABLE IF NOT EXISTS routines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  cron TEXT NOT NULL,
  prompt TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  last_run_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  transport TEXT NOT NULL,
  config TEXT NOT NULL,
  enabled INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  instructions TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS project_files (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  text TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  kind TEXT NOT NULL,
  cron TEXT,
  run_at INTEGER,
  status TEXT NOT NULL,
  conversation_id TEXT,
  result TEXT,
  enabled INTEGER NOT NULL,
  last_run_at INTEGER,
  runner TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tombstones (
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (collection, id)
);
`;

function rows(db: SqlDatabase, sql: string, params: Array<string | number | null> = []): Record<string, string | number | null>[] {
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  const out: Record<string, string | number | null>[] = [];
  while (stmt.step()) {
    const raw = stmt.getAsObject();
    const record: Record<string, string | number | null> = {};
    for (const [key, value] of Object.entries(raw)) {
      record[key] = value instanceof Uint8Array ? null : value;
    }
    out.push(record);
  }
  stmt.free();
  return out;
}

function text(value: string | number | null | undefined): string {
  return value == null ? "" : String(value);
}

function num(value: string | number | null | undefined): number {
  return typeof value === "number" ? value : Number(value ?? 0);
}

export class MemoryStore {
  private constructor(private readonly db: SqlDatabase) {}

  static open(db: SqlDatabase): MemoryStore {
    db.exec(SCHEMA);
    migrate(db);
    return new MemoryStore(db);
  }

  export(): Uint8Array {
    return this.db.export();
  }

  listMemories(): MemoryRecord[] {
    return rows(this.db, "SELECT * FROM memories ORDER BY updated_at DESC").map(mapMemory);
  }

  searchMemories(query: string): MemoryRecord[] {
    const needle = `%${query.trim().toLowerCase()}%`;
    return rows(
      this.db,
      "SELECT * FROM memories WHERE lower(title) LIKE ? OR lower(body) LIKE ? ORDER BY updated_at DESC",
      [needle, needle],
    ).map(mapMemory);
  }

  createMemory(input: { title: string; body: string; projectId?: string | null; now?: number; id?: string }): MemoryRecord {
    const title = cleanTitle(input.title);
    const body = cleanBody(input.body);
    const now = input.now ?? Date.now();
    const id = input.id ?? newId();
    const projectId = input.projectId || null;
    this.db.run("INSERT INTO memories (id, title, body, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", [
      id,
      title,
      body,
      projectId,
      now,
      now,
    ]);
    return { id, title, body, projectId, createdAt: now, updatedAt: now };
  }

  updateMemory(id: string, patch: { title?: string; body?: string; projectId?: string | null }, now = Date.now()): MemoryRecord {
    const current = this.listMemories().find((memory) => memory.id === id);
    if (!current) throw new Error("Memory not found.");
    const title = patch.title === undefined ? current.title : cleanTitle(patch.title);
    const body = patch.body === undefined ? current.body : cleanBody(patch.body);
    const projectId = patch.projectId === undefined ? current.projectId ?? null : patch.projectId || null;
    this.db.run("UPDATE memories SET title = ?, body = ?, project_id = ?, updated_at = ? WHERE id = ?", [title, body, projectId, now, id]);
    return { ...current, title, body, projectId, updatedAt: now };
  }

  deleteMemory(id: string): void {
    this.noteTombstone("memories", id);
    this.db.run("DELETE FROM memories WHERE id = ?", [id]);
  }

  listConversations(): ConversationRecord[] {
    return rows(this.db, "SELECT * FROM conversations ORDER BY updated_at DESC").map((row) => ({
      id: text(row.id),
      title: text(row.title),
      projectId: optionalId(row.project_id),
      model: optionalId(row.model),
      createdAt: num(row.created_at),
      updatedAt: num(row.updated_at),
    }));
  }

  createConversation(title: string, now = Date.now(), id = newId(), projectId: string | null = null, model?: string | null): ConversationRecord {
    const clean = cleanTitle(title || "New chat");
    const scope = projectId || null;
    const chosen = model?.trim() || null;
    this.db.run("INSERT INTO conversations (id, title, project_id, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", [
      id,
      clean,
      scope,
      chosen,
      now,
      now,
    ]);
    return { id, title: clean, projectId: scope, model: chosen, createdAt: now, updatedAt: now };
  }

  /** The header model picker: per-chat, never cleared by a provider switch. */
  setConversationModel(id: string, model: string | null, now = Date.now()): void {
    this.db.run("UPDATE conversations SET model = ?, updated_at = ? WHERE id = ?", [model?.trim() || null, now, id]);
  }

  moveConversation(id: string, projectId: string | null, now = Date.now()): void {
    this.db.run("UPDATE conversations SET project_id = ?, updated_at = ? WHERE id = ?", [projectId || null, now, id]);
  }

  renameConversation(id: string, title: string, now = Date.now()): void {
    this.db.run("UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?", [cleanTitle(title), now, id]);
  }

  touchConversation(id: string, now = Date.now()): void {
    this.db.run("UPDATE conversations SET updated_at = ? WHERE id = ?", [now, id]);
  }

  deleteConversation(id: string): void {
    for (const message of this.listMessages(id)) this.noteTombstone("messages", message.id);
    this.noteTombstone("conversations", id);
    this.db.run("DELETE FROM messages WHERE conversation_id = ?", [id]);
    this.db.run("DELETE FROM conversations WHERE id = ?", [id]);
  }

  listProjects(): ProjectRecord[] {
    return rows(this.db, "SELECT * FROM projects ORDER BY updated_at DESC").map((row) => ({
      id: text(row.id),
      name: text(row.name),
      instructions: text(row.instructions),
      createdAt: num(row.created_at),
      updatedAt: num(row.updated_at),
    }));
  }

  createProject(input: { name: string; instructions?: string; now?: number; id?: string }): ProjectRecord {
    const now = input.now ?? Date.now();
    const record: ProjectRecord = {
      id: input.id ?? newId(),
      name: cleanTitle(input.name),
      instructions: cleanInstructions(input.instructions ?? ""),
      createdAt: now,
      updatedAt: now,
    };
    this.db.run("INSERT INTO projects (id, name, instructions, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", [
      record.id,
      record.name,
      record.instructions,
      record.createdAt,
      record.updatedAt,
    ]);
    return record;
  }

  updateProject(id: string, patch: { name?: string; instructions?: string }, now = Date.now()): ProjectRecord {
    const current = this.listProjects().find((project) => project.id === id);
    if (!current) throw new Error("Project not found.");
    const next: ProjectRecord = {
      ...current,
      name: patch.name === undefined ? current.name : cleanTitle(patch.name),
      instructions: patch.instructions === undefined ? current.instructions : cleanInstructions(patch.instructions),
      updatedAt: now,
    };
    this.db.run("UPDATE projects SET name = ?, instructions = ?, updated_at = ? WHERE id = ?", [
      next.name,
      next.instructions,
      now,
      id,
    ]);
    return next;
  }

  deleteProject(id: string): void {
    for (const file of this.listProjectFiles(id)) this.noteTombstone("project_files", file.id);
    this.db.run("DELETE FROM project_files WHERE project_id = ?", [id]);
    this.db.run("UPDATE conversations SET project_id = NULL WHERE project_id = ?", [id]);
    this.db.run("UPDATE tasks SET project_id = NULL WHERE project_id = ?", [id]);
    this.noteTombstone("projects", id);
    this.db.run("DELETE FROM projects WHERE id = ?", [id]);
  }

  listProjectFiles(projectId: string): ProjectFileRecord[] {
    return rows(this.db, "SELECT * FROM project_files WHERE project_id = ? ORDER BY created_at ASC", [projectId]).map((row) => ({
      id: text(row.id),
      projectId: text(row.project_id),
      name: text(row.name),
      text: text(row.text),
      bytes: num(row.bytes),
      createdAt: num(row.created_at),
    }));
  }

  addProjectFile(input: { projectId: string; name: string; text: string; bytes: number; now?: number; id?: string }): ProjectFileRecord {
    if (!this.listProjects().some((project) => project.id === input.projectId)) throw new Error("Project not found.");
    if (this.listProjectFiles(input.projectId).length >= 8) throw new Error("A project can pin up to 8 files.");
    const name = cleanTitle(input.name || "file.txt");
    const body = cleanBody(input.text).slice(0, 20_000);
    const now = input.now ?? Date.now();
    const record: ProjectFileRecord = {
      id: input.id ?? newId(),
      projectId: input.projectId,
      name,
      text: body,
      bytes: input.bytes,
      createdAt: now,
    };
    this.db.run("INSERT INTO project_files (id, project_id, name, text, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)", [
      record.id,
      record.projectId,
      record.name,
      record.text,
      record.bytes,
      record.createdAt,
    ]);
    return record;
  }

  deleteProjectFile(id: string): void {
    this.noteTombstone("project_files", id);
    this.db.run("DELETE FROM project_files WHERE id = ?", [id]);
  }

  listTasks(): TaskRecord[] {
    return rows(this.db, "SELECT * FROM tasks ORDER BY created_at DESC").map(mapTask);
  }

  createTask(input: {
    name: string;
    prompt: string;
    kind: TaskKind;
    cron?: string | null;
    runAt?: number | null;
    projectId?: string | null;
    runner?: TaskRunnerKind;
    now?: number;
    id?: string;
  }): TaskRecord {
    if (input.kind !== "background" && input.kind !== "once" && input.kind !== "cron") throw new Error("Unknown task kind.");
    if (!input.prompt.trim()) throw new Error("Prompt is required.");
    if (input.kind === "cron" && !input.cron?.trim()) throw new Error("Cron is required.");
    const now = input.now ?? Date.now();
    const record: TaskRecord = {
      id: input.id ?? newId(),
      projectId: input.projectId || null,
      name: cleanTitle(input.name || "Task"),
      prompt: cleanBody(input.prompt),
      kind: input.kind,
      cron: input.kind === "cron" ? input.cron!.trim() : null,
      runAt: input.kind === "once" ? input.runAt ?? now : null,
      status: "queued",
      conversationId: null,
      result: null,
      enabled: true,
      lastRunAt: null,
      runner: input.runner === "cloud" ? "cloud" : "local",
      createdAt: now,
      updatedAt: now,
    };
    this.db.run(
      `INSERT INTO tasks (id, project_id, name, prompt, kind, cron, run_at, status, conversation_id, result, enabled, last_run_at, runner, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 1, NULL, ?, ?, ?)`,
      [record.id, record.projectId, record.name, record.prompt, record.kind, record.cron, record.runAt, record.status, record.runner, record.createdAt, record.updatedAt],
    );
    return record;
  }

  updateTask(id: string, patch: Partial<Pick<TaskRecord, "name" | "prompt" | "status" | "conversationId" | "result" | "enabled" | "lastRunAt" | "projectId">>): void {
    const current = this.listTasks().find((task) => task.id === id);
    if (!current) throw new Error("Task not found.");
    const next: TaskRecord = {
      ...current,
      ...patch,
      name: patch.name === undefined ? current.name : cleanTitle(patch.name),
      prompt: patch.prompt === undefined ? current.prompt : cleanBody(patch.prompt),
      projectId: patch.projectId === undefined ? current.projectId : patch.projectId || null,
      result: patch.result === undefined ? current.result : patch.result?.slice(0, 20_000) ?? null,
      updatedAt: Date.now(),
    };
    this.db.run(
      `UPDATE tasks SET name = ?, prompt = ?, status = ?, conversation_id = ?, result = ?, enabled = ?, last_run_at = ?, project_id = ?, updated_at = ? WHERE id = ?`,
      [next.name, next.prompt, next.status, next.conversationId, next.result, next.enabled ? 1 : 0, next.lastRunAt, next.projectId, next.updatedAt, id],
    );
  }

  deleteTask(id: string): void {
    this.noteTombstone("tasks", id);
    this.db.run("DELETE FROM tasks WHERE id = ?", [id]);
  }

  listMessages(conversationId: string): StoredMessage[] {
    return rows(this.db, "SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC", [
      conversationId,
    ]).map(mapMessage);
  }

  appendMessage(input: {
    conversationId: string;
    role: StoredMessage["role"];
    content: string;
    toolCalls?: string | null;
    toolCallId?: string | null;
    promptTokens?: number;
    completionTokens?: number;
    images?: ImageAttachment[];
    citations?: StoredCitation[];
    files?: FileAttachment[];
    generatedImages?: ImageAttachment[];
    research?: ResearchStep[];
    stopped?: boolean;
    now?: number;
    id?: string;
  }): StoredMessage {
    const now = input.now ?? Date.now();
    const id = input.id ?? newId();
    const images = (input.images ?? []).filter(isImageAttachment);
    const citations = (input.citations ?? []).filter((citation) => citation.url.startsWith("https://") || citation.url.startsWith("http://"));
    const files = (input.files ?? []).filter(isFileAttachment);
    const generatedImages = (input.generatedImages ?? []).filter(isImageAttachment);
    const research = (input.research ?? []).filter(isResearchStep);
    const record: StoredMessage = {
      id,
      conversationId: input.conversationId,
      role: input.role,
      content: input.content,
      toolCalls: input.toolCalls ?? null,
      toolCallId: input.toolCallId ?? null,
      createdAt: now,
      promptTokens: input.promptTokens ?? 0,
      completionTokens: input.completionTokens ?? 0,
      images: images.length ? images : undefined,
      citations: citations.length ? citations : undefined,
      files: files.length ? files : undefined,
      generatedImages: generatedImages.length ? generatedImages : undefined,
      research: research.length ? research : undefined,
      stopped: input.stopped === true,
    };
    this.db.run(
      `INSERT INTO messages
        (id, conversation_id, role, content, tool_calls, tool_call_id, created_at, prompt_tokens, completion_tokens, images, citations, stopped, files, generated_images, research)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        record.conversationId,
        record.role,
        record.content,
        record.toolCalls,
        record.toolCallId,
        record.createdAt,
        record.promptTokens,
        record.completionTokens,
        record.images ? JSON.stringify(record.images) : null,
        record.citations ? JSON.stringify(record.citations) : null,
        record.stopped ? 1 : 0,
        record.files ? JSON.stringify(record.files) : null,
        record.generatedImages ? JSON.stringify(record.generatedImages) : null,
        record.research ? JSON.stringify(record.research) : null,
      ],
    );
    this.touchConversation(input.conversationId, now);
    return record;
  }

  listRoutines(): RoutineRecord[] {
    return rows(this.db, "SELECT * FROM routines ORDER BY created_at ASC").map(mapRoutine);
  }

  createRoutine(input: { name: string; cron: string; prompt: string; now?: number; id?: string }): RoutineRecord {
    const now = input.now ?? Date.now();
    const record: RoutineRecord = {
      id: input.id ?? newId(),
      name: cleanTitle(input.name),
      cron: input.cron.trim(),
      prompt: cleanBody(input.prompt),
      enabled: true,
      lastRunAt: null,
      createdAt: now,
    };
    this.db.run(
      "INSERT INTO routines (id, name, cron, prompt, enabled, last_run_at, created_at) VALUES (?, ?, ?, ?, 1, NULL, ?)",
      [record.id, record.name, record.cron, record.prompt, record.createdAt],
    );
    return record;
  }

  updateRoutine(id: string, patch: Partial<Pick<RoutineRecord, "name" | "cron" | "prompt" | "enabled" | "lastRunAt">>): void {
    const current = this.listRoutines().find((routine) => routine.id === id);
    if (!current) throw new Error("Routine not found.");
    const next = {
      ...current,
      ...patch,
      name: patch.name === undefined ? current.name : cleanTitle(patch.name),
      cron: patch.cron === undefined ? current.cron : patch.cron.trim(),
      prompt: patch.prompt === undefined ? current.prompt : cleanBody(patch.prompt),
    };
    this.db.run("UPDATE routines SET name = ?, cron = ?, prompt = ?, enabled = ?, last_run_at = ? WHERE id = ?", [
      next.name,
      next.cron,
      next.prompt,
      next.enabled ? 1 : 0,
      next.lastRunAt,
      id,
    ]);
  }

  deleteRoutine(id: string): void {
    this.db.run("DELETE FROM routines WHERE id = ?", [id]);
  }

  getSetting(key: string): string | null {
    const found = rows(this.db, "SELECT value FROM settings WHERE key = ?", [key]);
    if (!found.length) return null;
    return text(found[0].value);
  }

  setSetting(key: string, value: string): void {
    this.db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [
      key,
      value,
    ]);
  }

  listMcpServers(): Array<{ id: string; name: string; transport: string; config: string; enabled: boolean }> {
    return rows(this.db, "SELECT * FROM mcp_servers ORDER BY name ASC").map((row) => ({
      id: text(row.id),
      name: text(row.name),
      transport: text(row.transport),
      config: text(row.config),
      enabled: num(row.enabled) === 1,
    }));
  }

  upsertMcpServer(input: { id: string; name: string; transport: string; config: string; enabled: boolean }): void {
    this.db.run(
      `INSERT INTO mcp_servers (id, name, transport, config, enabled) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, transport = excluded.transport, config = excluded.config, enabled = excluded.enabled`,
      [input.id, input.name, input.transport, input.config, input.enabled ? 1 : 0],
    );
  }

  deleteMcpServer(id: string): void {
    this.db.run("DELETE FROM mcp_servers WHERE id = ?", [id]);
  }

  noteTombstone(collection: string, id: string, now = Date.now()): void {
    this.db.run(
      `INSERT INTO tombstones (collection, id, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(collection, id) DO UPDATE SET updated_at = excluded.updated_at`,
      [collection, id, now],
    );
  }

  listTombstones(): Array<{ collection: string; id: string; updatedAt: number }> {
    return rows(this.db, "SELECT * FROM tombstones").map((row) => ({
      collection: text(row.collection),
      id: text(row.id),
      updatedAt: num(row.updated_at),
    }));
  }

  listAllMessages(): StoredMessage[] {
    return rows(this.db, "SELECT * FROM messages ORDER BY created_at ASC, rowid ASC").map(mapMessage);
  }

  /** Sidebar history search: SQLite LIKE over message text, newest first. */
  searchMessages(query: string, limit = 20): MessageSearchHit[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const escaped = needle.replace(/[%_\\]/g, (char) => `\\${char}`);
    const pattern = `%${escaped}%`;
    const found = rows(
      this.db,
      `SELECT m.id AS message_id, m.conversation_id, m.content, m.created_at, c.title
       FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE lower(m.content) LIKE ? ESCAPE '\\'
       ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`,
      [pattern, Math.max(1, Math.min(50, limit))],
    );
    return found.map((row) => ({
      messageId: text(row.message_id),
      conversationId: text(row.conversation_id),
      title: text(row.title),
      snippet: messageSnippet(text(row.content), needle),
      createdAt: num(row.created_at),
    }));
  }

  /**
   * Delete a message and everything after it in the conversation
   * (Regenerate: drop the last assistant reply, then re-run the turn).
   */
  deleteMessagesFrom(conversationId: string, messageId: string): void {
    const messages = this.listMessages(conversationId);
    const index = messages.findIndex((message) => message.id === messageId);
    if (index < 0) return;
    for (const message of messages.slice(index)) {
      this.noteTombstone("messages", message.id);
      this.db.run("DELETE FROM messages WHERE id = ?", [message.id]);
    }
  }

  forget(collection: string, id: string): void {
    if (collection === "conversations") {
      this.db.run("DELETE FROM messages WHERE conversation_id = ?", [id]);
      this.db.run("DELETE FROM conversations WHERE id = ?", [id]);
      return;
    }
    const table = ({ messages: "messages", memories: "memories", projects: "projects", project_files: "project_files", tasks: "tasks" } as Record<string, string>)[collection];
    if (table) this.db.run(`DELETE FROM ${table} WHERE id = ?`, [id]);
  }

  upsertConversation(record: ConversationRecord): void {
    this.db.run(
      `INSERT INTO conversations (id, title, project_id, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, project_id = excluded.project_id, model = excluded.model, updated_at = excluded.updated_at`,
      [record.id, record.title, record.projectId ?? null, record.model ?? null, record.createdAt, record.updatedAt],
    );
  }

  upsertMemory(record: MemoryRecord): void {
    this.db.run(
      `INSERT INTO memories (id, title, body, project_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, body = excluded.body, project_id = excluded.project_id, updated_at = excluded.updated_at`,
      [record.id, record.title, record.body, record.projectId ?? null, record.createdAt, record.updatedAt],
    );
  }

  upsertProject(record: ProjectRecord): void {
    this.db.run(
      `INSERT INTO projects (id, name, instructions, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, instructions = excluded.instructions, updated_at = excluded.updated_at`,
      [record.id, record.name, record.instructions, record.createdAt, record.updatedAt],
    );
  }

  upsertProjectFile(record: ProjectFileRecord): void {
    this.db.run(
      `INSERT INTO project_files (id, project_id, name, text, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET project_id = excluded.project_id, name = excluded.name, text = excluded.text, bytes = excluded.bytes`,
      [record.id, record.projectId, record.name, record.text, record.bytes, record.createdAt],
    );
  }

  upsertTask(record: TaskRecord): void {
    this.db.run(
      `INSERT INTO tasks (id, project_id, name, prompt, kind, cron, run_at, status, conversation_id, result, enabled, last_run_at, runner, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         project_id = excluded.project_id, name = excluded.name, prompt = excluded.prompt, kind = excluded.kind,
         cron = excluded.cron, run_at = excluded.run_at, status = excluded.status, conversation_id = excluded.conversation_id,
         result = excluded.result, enabled = excluded.enabled, last_run_at = excluded.last_run_at, runner = excluded.runner, updated_at = excluded.updated_at`,
      [
        record.id, record.projectId, record.name, record.prompt, record.kind, record.cron, record.runAt, record.status,
        record.conversationId, record.result, record.enabled ? 1 : 0, record.lastRunAt, record.runner, record.createdAt, record.updatedAt,
      ],
    );
  }

  replaceMessage(message: StoredMessage): void {
    this.db.run("DELETE FROM messages WHERE id = ?", [message.id]);
    this.appendMessage({ ...message, now: message.createdAt, id: message.id });
  }
}

function mapMemory(row: Record<string, string | number | null>): MemoryRecord {
  return {
    id: text(row.id),
    title: text(row.title),
    body: text(row.body),
    projectId: optionalId(row.project_id),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  };
}

function mapTask(row: Record<string, string | number | null>): TaskRecord {
  const kind = text(row.kind);
  const runner = text(row.runner);
  const status = text(row.status);
  return {
    id: text(row.id),
    projectId: optionalId(row.project_id),
    name: text(row.name),
    prompt: text(row.prompt),
    kind: kind === "once" || kind === "cron" || kind === "background" ? kind : "background",
    cron: row.cron == null || row.cron === "" ? null : text(row.cron),
    runAt: row.run_at == null ? null : num(row.run_at),
    status: status === "running" || status === "waiting" || status === "done" || status === "failed" || status === "queued" ? status : "queued",
    conversationId: optionalId(row.conversation_id),
    result: row.result == null ? null : text(row.result),
    enabled: num(row.enabled) === 1,
    lastRunAt: row.last_run_at == null ? null : num(row.last_run_at),
    runner: runner === "cloud" ? "cloud" : "local",
    createdAt: num(row.created_at),
    updatedAt: row.updated_at == null ? num(row.created_at) : num(row.updated_at),
  };
}

function optionalId(value: string | number | null | undefined): string | null {
  if (value == null || value === "") return null;
  return String(value);
}

const STOP_WORDS = new Set([
  "the", "and", "for", "you", "your", "that", "this", "with", "have", "from", "about",
  "what", "when", "where", "which", "would", "could", "should", "there", "their", "them",
  "just", "like", "into", "been", "were", "they", "will", "does", "did", "today", "please",
]);

/** Rank notes by keyword overlap with the user message, then by recency. At most `limit`. */
export function relevantMemories(memories: MemoryRecord[], query: string, limit = 12): MemoryRecord[] {
  const tokens = [...new Set(
    query.toLowerCase().split(/[^a-z0-9]+/).filter((token) => token.length >= 3 && !STOP_WORDS.has(token)),
  )];
  const ranked = memories.map((memory) => {
    const title = memory.title.toLowerCase();
    const body = memory.body.toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (title.includes(token)) score += 2;
      else if (body.includes(token)) score += 1;
    }
    return { memory, score };
  });
  ranked.sort((a, b) => b.score - a.score || b.memory.updatedAt - a.memory.updatedAt);
  return ranked.slice(0, Math.max(0, limit)).map((item) => item.memory);
}

/** Notes that belong to this chat. A project chat does not see other projects or global notes. */
export function scopedMemories(memories: MemoryRecord[], projectId: string | null): MemoryRecord[] {
  const scope = projectId || null;
  return memories.filter((memory) => (memory.projectId || null) === scope);
}

function migrate(db: SqlDatabase): void {
  const existing = new Set(rows(db, "PRAGMA table_info(messages)").map((row) => text(row.name)));
  if (!existing.has("images")) db.exec("ALTER TABLE messages ADD COLUMN images TEXT");
  if (!existing.has("citations")) db.exec("ALTER TABLE messages ADD COLUMN citations TEXT");
  if (!existing.has("stopped")) db.exec("ALTER TABLE messages ADD COLUMN stopped INTEGER NOT NULL DEFAULT 0");
  if (!existing.has("files")) db.exec("ALTER TABLE messages ADD COLUMN files TEXT");
  if (!existing.has("generated_images")) db.exec("ALTER TABLE messages ADD COLUMN generated_images TEXT");
  if (!existing.has("research")) db.exec("ALTER TABLE messages ADD COLUMN research TEXT");
  const memories = new Set(rows(db, "PRAGMA table_info(memories)").map((row) => text(row.name)));
  if (!memories.has("project_id")) db.exec("ALTER TABLE memories ADD COLUMN project_id TEXT");
  const conversations = new Set(rows(db, "PRAGMA table_info(conversations)").map((row) => text(row.name)));
  if (!conversations.has("project_id")) db.exec("ALTER TABLE conversations ADD COLUMN project_id TEXT");
  if (!conversations.has("model")) db.exec("ALTER TABLE conversations ADD COLUMN model TEXT");
  const tasks = new Set(rows(db, "PRAGMA table_info(tasks)").map((row) => text(row.name)));
  if (tasks.size > 0 && !tasks.has("updated_at")) db.exec("ALTER TABLE tasks ADD COLUMN updated_at INTEGER");
}

function cleanInstructions(value: string): string {
  if (value.length > 8_000) throw new Error("Project instructions are too long.");
  return value;
}

function isResearchStep(value: unknown): value is ResearchStep {
  if (!value || typeof value !== "object") return false;
  const step = value as ResearchStep;
  return typeof step.title === "string" && typeof step.query === "string" && typeof step.source === "string" && typeof step.status === "string";
}

function parseFiles(raw: string | number | null | undefined): FileAttachment[] | undefined {
  return parseArray(raw, isFileAttachment);
}

function parseGenerated(raw: string | number | null | undefined): ImageAttachment[] | undefined {
  return parseArray(raw, isImageAttachment);
}

function parseResearch(raw: string | number | null | undefined): ResearchStep[] | undefined {
  return parseArray(raw, isResearchStep);
}

function parseArray<T>(raw: string | number | null | undefined, guard: (value: unknown) => value is T): T[] | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    const items = parsed.filter(guard);
    return items.length ? items : undefined;
  } catch {
    return undefined;
  }
}

function parseImages(raw: string | number | null | undefined): ImageAttachment[] | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    const images = parsed.filter(isImageAttachment);
    return images.length ? images : undefined;
  } catch {
    return undefined;
  }
}

function parseCitations(raw: string | number | null | undefined): StoredCitation[] | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return undefined;
    const citations: StoredCitation[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const url = (entry as { url?: unknown }).url;
      const title = (entry as { title?: unknown }).title;
      if (typeof url !== "string") continue;
      if (!url.startsWith("https://") && !url.startsWith("http://")) continue;
      citations.push({ url, title: typeof title === "string" ? title : "" });
    }
    return citations.length ? citations : undefined;
  } catch {
    return undefined;
  }
}

function mapMessage(row: Record<string, string | number | null>): StoredMessage {
  const role = text(row.role);
  if (role !== "user" && role !== "assistant" && role !== "tool") {
    throw new Error(`Unknown message role ${role}`);
  }
  return {
    id: text(row.id),
    conversationId: text(row.conversation_id),
    role,
    content: text(row.content),
    toolCalls: row.tool_calls == null ? null : text(row.tool_calls),
    toolCallId: row.tool_call_id == null ? null : text(row.tool_call_id),
    createdAt: num(row.created_at),
    promptTokens: num(row.prompt_tokens),
    completionTokens: num(row.completion_tokens),
    images: parseImages(row.images),
    citations: parseCitations(row.citations),
    files: parseFiles(row.files),
    generatedImages: parseGenerated(row.generated_images),
    research: parseResearch(row.research),
    stopped: num(row.stopped) === 1,
  };
}

function mapRoutine(row: Record<string, string | number | null>): RoutineRecord {
  return {
    id: text(row.id),
    name: text(row.name),
    cron: text(row.cron),
    prompt: text(row.prompt),
    enabled: num(row.enabled) === 1,
    lastRunAt: row.last_run_at == null ? null : num(row.last_run_at),
    createdAt: num(row.created_at),
  };
}

export interface MessageSearchHit {
  messageId: string;
  conversationId: string;
  title: string;
  snippet: string;
  createdAt: number;
}

/** A window of text around the first match, for the search results list. */
export function messageSnippet(content: string, needle: string, radius = 60): string {
  const flat = content.replace(/\s+/g, " ").trim();
  if (!flat) return "";
  const lower = flat.toLowerCase();
  const at = lower.indexOf(needle.toLowerCase());
  if (at < 0) return flat.length > 2 * radius ? `${flat.slice(0, 2 * radius)}…` : flat;
  const start = Math.max(0, at - radius);
  const end = Math.min(flat.length, at + needle.length + radius);
  const head = start > 0 ? "…" : "";
  const tail = end < flat.length ? "…" : "";
  return `${head}${flat.slice(start, end)}${tail}`;
}

function cleanTitle(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) throw new Error("Title is required.");
  if (trimmed.length > 200) throw new Error("Title is too long.");
  return trimmed;
}

function cleanBody(body: string): string {
  if (body.length > 100_000) throw new Error("Body is too long.");
  return body;
}

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `id_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}
