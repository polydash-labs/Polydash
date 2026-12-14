/**
 * Web /chat history sync — client-side encrypted, server-opaque.
 *
 * The web chat keeps its history in localStorage. This module syncs it
 * to the server through the same generic blob endpoints the desktop app
 * uses (POST /api/sync/push, GET /api/sync/pull), in the same two
 * collections and the same record shapes, so a web chat and a desktop
 * chat on one account converge instead of corrupting each other:
 *
 * - `conversations`: one blob per chat, body { id, title, createdAt,
 *   updatedAt } — the desktop ConversationRecord shape, no messages.
 * - `messages`: one blob per message, body { id, conversationId, role,
 *   content, createdAt, promptTokens, completionTokens, citations,
 *   stopped, ... } — the desktop StoredMessage shape, plus the web's
 *   cost fields (costCents, searchCents, imageCents) and broker
 *   transaction cards (cards), which the desktop ignores on read —
 *   additive fields inside the encrypted body, so old clients keep
 *   working and the server still only sees ciphertext. A generated
 *   image's bytes are NOT synced
 *   (they can exceed the server's per-blob cap); the image stays on
 *   the device that made it, and the cost still syncs.
 *
 * Encryption is the same scheme as the `polyagent-sync` package the
 * desktop uses (PBKDF2-SHA256, 210,000 iterations → 32-byte key;
 * AES-256-GCM, 12-byte random nonce, 16-byte tag), implemented here
 * with WebCrypto so the web app needs no new dependency. The
 * parameters are byte-identical — lib/chat-sync.test.ts proves it
 * against vectors produced by the noble implementation — so a web
 * passphrase and a desktop passphrase derive the same key from the
 * account's syncSalt, and either side can decrypt the other's blobs.
 * The server only ever sees base64 nonce + ciphertext.
 *
 * Merge rule (mirrors polyagent-sync `mergeRecords` and the server's
 * `resolveBlobWrite`): last write wins by envelope updatedAt, and on
 * an exact tie the remote record wins. A deleted record (tombstone)
 * wins the same way when it is newer. The envelope updatedAt of a
 * message is its createdAt, except for a restored conflict (see
 * `restoredAt`): restoring adopts the losing version and re-pushes it
 * as the newest envelope, so every device converges on it.
 */

import { parseBrokerCard, type BrokerCard } from "./broker-cards.ts";

export const PBKDF2_ITERATIONS = 210_000;
export const SYNC_KEY_BYTES = 32;
export const SYNC_NONCE_BYTES = 12;
/** Under the server's 400,000-char per-blob cap, with headroom. */
export const MAX_SYNC_CIPHERTEXT = 380_000;
/** Push at most the server's batch size per request. */
export const MAX_PUSH_BATCH = 100;
/** Cards ride inside the message body; cap their JSON so one card can
 *  never push the whole message over the per-blob sync cap (the text
 *  still syncs; the card stays on the device that made it). */
export const MAX_SYNC_CARDS_JSON = 100_000;

export interface ChatSyncMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  costCents?: number;
  usage?: { inputTokens: number; outputTokens: number; cachedTokens?: number };
  citations?: { url: string; title: string }[];
  search?: { webCalls: number };
  searchCents?: number;
  /** Cost of a generated image on this reply; the image bytes do not sync. */
  imageCents?: number;
  /** Broker transaction cards on this reply (encrypted with the body). */
  cards?: BrokerCard[];
}

export interface ChatSyncConversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatSyncMessage[];
}

export interface ChatTombstone {
  collection: "conversations" | "messages";
  id: string;
  updatedAt: number;
}

export interface SyncRecord {
  collection: "conversations" | "messages";
  id: string;
  updatedAt: number;
  deleted?: boolean;
  body?: unknown;
}

export interface SyncBlob {
  collection: string;
  id: string;
  nonce: string;
  ciphertext: string;
  updatedAt: number;
}

export interface SyncConflict {
  collection: string;
  id: string;
  nonce: string;
  ciphertext: string;
  updatedAt: number;
  supersededByUpdatedAt: number;
  recordedAt: number;
}

/** Envelope updatedAt overrides for restored conflicts, by `collection:id`. */
export type RestoredAtMap = Record<string, number>;

function restoredKey(collection: string, id: string): string {
  return `${collection}:${id}`;
}

// --- base64 (pure JS: same alphabet/padding as polyagent-sync) ---

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += B64[(triple >> 18) & 63];
    out += B64[(triple >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(triple >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? B64[triple & 63] : "=";
  }
  return out;
}

export function base64ToBytes(value: string): Uint8Array {
  const clean = String(value).replace(/\s/g, "");
  if (clean.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(clean)) throw new Error("Invalid base64.");
  const pad = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const length = (clean.length / 4) * 3 - pad;
  const out = new Uint8Array(length);
  let offset = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n = (B64.indexOf(clean[i]) << 18) | (B64.indexOf(clean[i + 1]) << 12) | ((clean[i + 2] === "=" ? 0 : B64.indexOf(clean[i + 2])) << 6) | (clean[i + 3] === "=" ? 0 : B64.indexOf(clean[i + 3]));
    if (B64.indexOf(clean[i]) < 0 || B64.indexOf(clean[i + 1]) < 0) throw new Error("Invalid base64.");
    out[offset++] = (n >> 16) & 255;
    if (clean[i + 2] !== "=") out[offset++] = (n >> 8) & 255;
    if (clean[i + 3] !== "=") out[offset++] = n & 255;
  }
  return out;
}

// --- crypto (WebCrypto, byte-identical parameters to polyagent-sync) ---

export function validateSyncPassphrase(passphrase: string): string | null {
  if (typeof passphrase !== "string" || passphrase.length < 8) return "Use a sync passphrase of at least 8 characters.";
  return null;
}

/**
 * Derive the sync key: PBKDF2-SHA256, 210,000 iterations, 32-byte key.
 * The salt is the account's syncSalt (base64, public); the passphrase
 * never leaves the device. The returned CryptoKey is kept in memory
 * only — never in localStorage, never sent to the server.
 */
export async function deriveChatSyncKey(passphrase: string, syncSaltBase64: string): Promise<CryptoKey> {
  const problem = validateSyncPassphrase(passphrase);
  if (problem) throw new Error(problem);
  const salt = base64ToBytes(syncSaltBase64);
  if (salt.length < 16) throw new Error("Sync salt is missing.");
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  );
}

/** Raw key bytes (hex) — test seam for the cross-implementation vector. */
export async function exportChatSyncKeyHex(key: CryptoKey): Promise<string> {
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
  return [...raw].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function encryptChatRecord(key: CryptoKey, value: unknown): Promise<{ nonce: string; ciphertext: string }> {
  const nonce = new Uint8Array(SYNC_NONCE_BYTES);
  crypto.getRandomValues(nonce);
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce as BufferSource },
    key,
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return { nonce: bytesToBase64(nonce), ciphertext: bytesToBase64(new Uint8Array(sealed)) };
}

export async function decryptChatRecord(key: CryptoKey, nonce: string, ciphertext: string): Promise<unknown> {
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(nonce) as BufferSource },
    key,
    base64ToBytes(ciphertext) as BufferSource,
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

// --- records: split a local history into sync records ---

export function conversationHeaderBody(conv: ChatSyncConversation): Record<string, unknown> {
  return { id: conv.id, title: conv.title, createdAt: conv.createdAt, updatedAt: conv.updatedAt };
}

export function messageBody(conversationId: string, message: ChatSyncMessage): Record<string, unknown> {
  const body: Record<string, unknown> = {
    id: message.id,
    conversationId,
    role: message.role,
    content: message.content,
    toolCalls: null,
    toolCallId: null,
    createdAt: message.createdAt,
    promptTokens: message.usage?.inputTokens ?? 0,
    completionTokens: message.usage?.outputTokens ?? 0,
    stopped: false,
  };
  if (message.citations && message.citations.length > 0) body.citations = message.citations;
  if (message.costCents !== undefined) body.costCents = message.costCents;
  if (message.searchCents !== undefined) body.searchCents = message.searchCents;
  if (message.search) body.search = message.search;
  if (message.imageCents !== undefined) body.imageCents = message.imageCents;
  if (message.cards && message.cards.length > 0) {
    const cardsJson = JSON.stringify(message.cards);
    if (cardsJson.length <= MAX_SYNC_CARDS_JSON) body.cards = message.cards;
  }
  return body;
}

/**
 * Split local conversations + tombstones into sync records. A
 * conversation becomes one header record plus one record per message;
 * a tombstone becomes a deleted record in its collection. `restoredAt`
 * overrides a record's envelope updatedAt (restore path only).
 */
export function splitConversationsForSync(
  conversations: ChatSyncConversation[],
  tombstones: ChatTombstone[],
  restoredAt: RestoredAtMap = {},
): SyncRecord[] {
  const records: SyncRecord[] = [];
  for (const conv of conversations) {
    const headerAt = Math.max(conv.updatedAt, restoredAt[restoredKey("conversations", conv.id)] ?? 0);
    records.push({ collection: "conversations", id: conv.id, updatedAt: headerAt, body: conversationHeaderBody(conv) });
    for (const message of conv.messages) {
      const messageAt = Math.max(message.createdAt, restoredAt[restoredKey("messages", message.id)] ?? 0);
      records.push({ collection: "messages", id: message.id, updatedAt: messageAt, body: messageBody(conv.id, message) });
    }
  }
  for (const tombstone of tombstones) {
    records.push({ collection: tombstone.collection, id: tombstone.id, updatedAt: tombstone.updatedAt, deleted: true });
  }
  return records;
}

// --- merge: last write wins by updatedAt, remote wins ties ---

export function mergeSyncRecords(local: SyncRecord[], remote: SyncRecord[]): SyncRecord[] {
  const map = new Map<string, SyncRecord>();
  const keyOf = (record: SyncRecord): string => `${record.collection}:${record.id}`;
  for (const record of local) map.set(keyOf(record), record);
  for (const record of remote) {
    const previous = map.get(keyOf(record));
    if (!previous || Number(record.updatedAt) >= Number(previous.updatedAt)) map.set(keyOf(record), record);
  }
  return [...map.values()];
}

function isHeaderBody(body: unknown): body is { id: string; title: string; createdAt: number; updatedAt: number } {
  return Boolean(body) && typeof body === "object"
    && typeof (body as Record<string, unknown>).id === "string"
    && typeof (body as Record<string, unknown>).title === "string"
    && typeof (body as Record<string, unknown>).createdAt === "number"
    && typeof (body as Record<string, unknown>).updatedAt === "number";
}

function messageFromBody(body: unknown): ChatSyncMessage | null {
  if (!body || typeof body !== "object") return null;
  const item = body as Record<string, unknown>;
  if (typeof item.id !== "string" || (item.role !== "user" && item.role !== "assistant")) return null;
  if (typeof item.content !== "string" || typeof item.createdAt !== "number") return null;
  const message: ChatSyncMessage = {
    id: item.id,
    role: item.role,
    content: item.content,
    createdAt: item.createdAt,
  };
  if (typeof item.costCents === "number") message.costCents = item.costCents;
  if (typeof item.searchCents === "number") message.searchCents = item.searchCents;
  if (item.search && typeof item.search === "object") {
    const webCalls = (item.search as Record<string, unknown>).webCalls;
    if (typeof webCalls === "number") message.search = { webCalls };
  }
  if (typeof item.imageCents === "number") message.imageCents = item.imageCents;
  if (Array.isArray(item.cards)) {
    // Validate each card's shape; a malformed card is dropped, the
    // message itself still loads. Terminal states stay as stored —
    // a synced pending card renders expired once its time passes,
    // it never resurrects as approvable (expiry is checked live).
    const cards = item.cards
      .map((card) => parseBrokerCard(card))
      .filter((card): card is BrokerCard => card !== null);
    if (cards.length > 0) message.cards = cards;
  }
  const promptTokens = typeof item.promptTokens === "number" ? item.promptTokens : 0;
  const completionTokens = typeof item.completionTokens === "number" ? item.completionTokens : 0;
  if (promptTokens !== 0 || completionTokens !== 0) {
    message.usage = { inputTokens: promptTokens, outputTokens: completionTokens };
  }
  if (Array.isArray(item.citations)) {
    const citations = item.citations
      .filter((c): c is { url: string; title: string } =>
        Boolean(c) && typeof c === "object" && typeof (c as Record<string, unknown>).url === "string")
      .map((c) => ({ url: (c as { url: string }).url, title: typeof (c as { title?: unknown }).title === "string" ? (c as { title: string }).title : "" }));
    if (citations.length > 0) message.citations = citations;
  }
  return message;
}

/**
 * Reassemble conversations from merged records. A deleted header drops
 * the conversation and its messages (mirrors the desktop's forget);
 * a deleted message drops that message; messages without a header are
 * orphans and are dropped from the local view (they stay on the server
 * and reappear when their header arrives). Conversations come back
 * newest first.
 */
export function reassembleConversations(records: SyncRecord[]): ChatSyncConversation[] {
  const deletedHeaders = new Set<string>();
  const deletedMessages = new Set<string>();
  const headers = new Map<string, { id: string; title: string; createdAt: number; updatedAt: number }>();
  const messages = new Map<string, ChatSyncMessage[]>();
  for (const record of records) {
    if (record.collection === "conversations") {
      if (record.deleted) {
        deletedHeaders.add(record.id);
        headers.delete(record.id);
      } else if (isHeaderBody(record.body)) {
        headers.set(record.id, { id: record.body.id, title: record.body.title, createdAt: record.body.createdAt, updatedAt: record.body.updatedAt });
      }
    } else if (record.collection === "messages") {
      if (record.deleted) {
        deletedMessages.add(record.id);
      } else {
        const message = messageFromBody(record.body);
        if (!message) continue;
        const conversationId = (record.body as Record<string, unknown>).conversationId;
        if (typeof conversationId !== "string") continue;
        const list = messages.get(conversationId) ?? [];
        if (!list.some((item) => item.id === message.id)) list.push(message);
        messages.set(conversationId, list);
      }
    }
  }
  const out: ChatSyncConversation[] = [];
  for (const header of headers.values()) {
    if (deletedHeaders.has(header.id)) continue;
    const list = (messages.get(header.id) ?? [])
      .filter((message) => !deletedMessages.has(message.id))
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    out.push({ ...header, messages: list });
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  return out;
}

/**
 * Merge pulled records into the local history. Returns the new
 * conversations plus the tombstones to keep (local ones, plus any the
 * remote side deleted — keeping them stops a later push resurrecting
 * the record). Records that fail to parse are ignored.
 */
export function applyPulledRecords(
  local: ChatSyncConversation[],
  localTombstones: ChatTombstone[],
  pulled: SyncRecord[],
): { conversations: ChatSyncConversation[]; tombstones: ChatTombstone[] } {
  const localRecords = splitConversationsForSync(local, localTombstones);
  const merged = mergeSyncRecords(localRecords, pulled);
  const tombstones = new Map<string, ChatTombstone>();
  for (const tombstone of localTombstones) tombstones.set(`${tombstone.collection}:${tombstone.id}`, tombstone);
  for (const record of merged) {
    if (!record.deleted) continue;
    const key = `${record.collection}:${record.id}`;
    const existing = tombstones.get(key);
    if (!existing || record.updatedAt > existing.updatedAt) {
      tombstones.set(key, { collection: record.collection, id: record.id, updatedAt: record.updatedAt });
    }
  }
  return { conversations: reassembleConversations(merged), tombstones: [...tombstones.values()] };
}

// --- wire: encrypt records into blobs, skipping oversize ones ---

export async function recordsToBlobs(
  key: CryptoKey,
  records: SyncRecord[],
): Promise<{ blobs: SyncBlob[]; skipped: SyncRecord[] }> {
  const blobs: SyncBlob[] = [];
  const skipped: SyncRecord[] = [];
  for (const record of records) {
    const sealed = await encryptChatRecord(key, record.deleted ? { deleted: true } : record.body);
    if (sealed.ciphertext.length > MAX_SYNC_CIPHERTEXT) {
      skipped.push(record);
      continue;
    }
    blobs.push({ collection: record.collection, id: record.id, nonce: sealed.nonce, ciphertext: sealed.ciphertext, updatedAt: record.updatedAt });
  }
  return { blobs, skipped };
}

export async function blobsToRecords(key: CryptoKey, blobs: SyncBlob[]): Promise<SyncRecord[]> {
  const records: SyncRecord[] = [];
  for (const blob of blobs) {
    if (blob.collection !== "conversations" && blob.collection !== "messages") continue;
    const decoded = await decryptChatRecord(key, blob.nonce, blob.ciphertext);
    const record: SyncRecord = { collection: blob.collection as "conversations" | "messages", id: blob.id, updatedAt: blob.updatedAt };
    if (decoded && typeof decoded === "object" && (decoded as { deleted?: unknown }).deleted === true) {
      record.deleted = true;
    } else {
      record.body = decoded;
    }
    records.push(record);
  }
  return records;
}

/** Best-effort human-readable form of a kept conflict, for the UI. */
export async function describeConflict(
  key: CryptoKey,
  conflict: SyncConflict,
): Promise<{ title: string; snippet: string } | null> {
  let decoded: unknown;
  try {
    decoded = await decryptChatRecord(key, conflict.nonce, conflict.ciphertext);
  } catch {
    return null;
  }
  if (!decoded || typeof decoded !== "object") return null;
  const body = decoded as Record<string, unknown>;
  if (conflict.collection === "conversations" && typeof body.title === "string") {
    return { title: body.title, snippet: "" };
  }
  if (conflict.collection === "messages" && typeof body.content === "string") {
    const snippet = body.content.slice(0, 80);
    return { title: "A message", snippet };
  }
  return null;
}

// --- orchestration: one push + pull round ---

export interface ChatSyncInput {
  token: string;
  key: CryptoKey;
  conversations: ChatSyncConversation[];
  tombstones: ChatTombstone[];
  restoredAt: RestoredAtMap;
  /** Envelope updatedAt watermark for the push side. */
  lastPushAt: number;
  /** Server updatedAt watermark for the pull side. */
  lastPullAt: number;
  /** Full re-pull (since=0) — used by manual "Sync now" so a restored
   *  or otherwise older-than-the-watermark version still arrives. */
  fullPull?: boolean;
  fetchImpl?: typeof fetch;
}

export interface ChatSyncResult {
  conversations: ChatSyncConversation[];
  tombstones: ChatTombstone[];
  lastPushAt: number;
  lastPullAt: number;
  pushed: number;
  pulled: number;
  /** Records skipped because one encrypted blob exceeded the cap. */
  skipped: number;
  /** Kept losing versions, as returned by pull (still encrypted). */
  conflicts: SyncConflict[];
  /** How many conflicts this client's own push created. */
  pushedConflicts: number;
}

async function readError(response: Response): Promise<string> {
  const body = await response.json().catch(() => ({})) as { error?: string };
  return body.error || `Sync failed (${response.status}).`;
}

/**
 * One sync round: push records newer than lastPushAt (chunked to 100
 * blobs), then pull records newer than lastPullAt and merge them in.
 * A decrypt failure means the passphrase does not match this account —
 * the round throws and neither watermark advances.
 */
export async function syncChatHistory(input: ChatSyncInput): Promise<ChatSyncResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const headers = { authorization: `Bearer ${input.token}`, "content-type": "application/json" };
  const allRecords = splitConversationsForSync(input.conversations, input.tombstones, input.restoredAt);
  const outgoing = allRecords.filter((record) => record.updatedAt > input.lastPushAt);
  const { blobs, skipped } = await recordsToBlobs(input.key, outgoing);
  let pushed = 0;
  let pushedConflicts = 0;
  let lastPushAt = input.lastPushAt;
  for (let index = 0; index < blobs.length; index += MAX_PUSH_BATCH) {
    const batch = blobs.slice(index, index + MAX_PUSH_BATCH);
    const response = await fetchImpl("/api/sync/push", {
      method: "POST",
      headers,
      body: JSON.stringify({ blobs: batch }),
    });
    if (!response.ok) throw new Error(await readError(response));
    const body = await response.json().catch(() => ({})) as { conflicts?: unknown[] };
    pushedConflicts += Array.isArray(body.conflicts) ? body.conflicts.length : 0;
    pushed += batch.length;
    for (const blob of batch) lastPushAt = Math.max(lastPushAt, blob.updatedAt);
  }
  const since = input.fullPull ? 0 : input.lastPullAt;
  const pulledResponse = await fetchImpl(`/api/sync/pull?since=${encodeURIComponent(String(since))}`, {
    headers: { authorization: `Bearer ${input.token}` },
  });
  if (!pulledResponse.ok) throw new Error(await readError(pulledResponse));
  const payload = await pulledResponse.json() as { blobs?: SyncBlob[]; conflicts?: SyncConflict[] };
  let lastPullAt = input.lastPullAt;
  for (const blob of payload.blobs ?? []) lastPullAt = Math.max(lastPullAt, blob.updatedAt);
  let pulledRecords: SyncRecord[];
  try {
    pulledRecords = await blobsToRecords(input.key, payload.blobs ?? []);
  } catch {
    throw new Error("The sync passphrase does not match this account.");
  }
  const merged = applyPulledRecords(input.conversations, input.tombstones, pulledRecords);
  return {
    conversations: merged.conversations,
    tombstones: merged.tombstones,
    lastPushAt,
    lastPullAt,
    pushed,
    pulled: (payload.blobs ?? []).length,
    skipped: skipped.length,
    conflicts: payload.conflicts ?? [],
    pushedConflicts,
  };
}
