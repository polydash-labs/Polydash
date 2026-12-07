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
  createdAt: number;
  updatedAt: number;
}

export interface ConversationRecord {
  id: string;
  title: string;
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
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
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

  createMemory(input: { title: string; body: string; now?: number; id?: string }): MemoryRecord {
    const title = cleanTitle(input.title);
    const body = cleanBody(input.body);
    const now = input.now ?? Date.now();
    const id = input.id ?? newId();
    this.db.run("INSERT INTO memories (id, title, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", [
      id,
      title,
      body,
      now,
      now,
    ]);
    return { id, title, body, createdAt: now, updatedAt: now };
  }

  updateMemory(id: string, patch: { title?: string; body?: string }, now = Date.now()): MemoryRecord {
    const current = this.listMemories().find((memory) => memory.id === id);
    if (!current) throw new Error("Memory not found.");
    const title = patch.title === undefined ? current.title : cleanTitle(patch.title);
    const body = patch.body === undefined ? current.body : cleanBody(patch.body);
    this.db.run("UPDATE memories SET title = ?, body = ?, updated_at = ? WHERE id = ?", [title, body, now, id]);
    return { ...current, title, body, updatedAt: now };
  }

  deleteMemory(id: string): void {
    this.db.run("DELETE FROM memories WHERE id = ?", [id]);
  }

  listConversations(): ConversationRecord[] {
    return rows(this.db, "SELECT * FROM conversations ORDER BY updated_at DESC").map((row) => ({
      id: text(row.id),
      title: text(row.title),
      createdAt: num(row.created_at),
      updatedAt: num(row.updated_at),
    }));
  }

  createConversation(title: string, now = Date.now(), id = newId()): ConversationRecord {
    const clean = cleanTitle(title || "New chat");
    this.db.run("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)", [
      id,
      clean,
      now,
      now,
    ]);
    return { id, title: clean, createdAt: now, updatedAt: now };
  }

  renameConversation(id: string, title: string, now = Date.now()): void {
    this.db.run("UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?", [cleanTitle(title), now, id]);
  }

  touchConversation(id: string, now = Date.now()): void {
    this.db.run("UPDATE conversations SET updated_at = ? WHERE id = ?", [now, id]);
  }

  deleteConversation(id: string): void {
    this.db.run("DELETE FROM messages WHERE conversation_id = ?", [id]);
    this.db.run("DELETE FROM conversations WHERE id = ?", [id]);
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
}

function mapMemory(row: Record<string, string | number | null>): MemoryRecord {
  return {
    id: text(row.id),
    title: text(row.title),
    body: text(row.body),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  };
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

function migrate(db: SqlDatabase): void {
  const existing = new Set(rows(db, "PRAGMA table_info(messages)").map((row) => text(row.name)));
  if (!existing.has("images")) db.exec("ALTER TABLE messages ADD COLUMN images TEXT");
  if (!existing.has("citations")) db.exec("ALTER TABLE messages ADD COLUMN citations TEXT");
  if (!existing.has("stopped")) db.exec("ALTER TABLE messages ADD COLUMN stopped INTEGER NOT NULL DEFAULT 0");
  if (!existing.has("files")) db.exec("ALTER TABLE messages ADD COLUMN files TEXT");
  if (!existing.has("generated_images")) db.exec("ALTER TABLE messages ADD COLUMN generated_images TEXT");
  if (!existing.has("research")) db.exec("ALTER TABLE messages ADD COLUMN research TEXT");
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
