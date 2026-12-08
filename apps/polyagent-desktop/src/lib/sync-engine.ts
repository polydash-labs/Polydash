import {
  SECRET_COLLECTION,
  SYNC_COLLECTIONS,
  decryptJson,
  encryptJson,
  mergeRecords,
  type SyncRecord,
} from "polyagent-sync";
import type { ConversationRecord, MemoryRecord, MemoryStore, ProjectFileRecord, ProjectRecord, StoredMessage, TaskRecord } from "./memory";

export const SYNC_KEY_ACCOUNT = "polyagent:sync-key";
export const SESSION_ACCOUNT = "polyagent:session";
/** Model and computer keys only. Wallet keys and connector tokens stay on this device. */
export const OPTIONAL_SECRET_ACCOUNTS = ["xai", "openai", "openrouter", "custom", "e2b"];

interface BlobWire {
  collection: string;
  id: string;
  nonce: string;
  ciphertext: string;
  updatedAt: number;
}

/**
 * A version that lost a sync write, kept by the server instead of
 * discarded (see `resolveBlobWrite` in apps/polyagent-web/lib/account-store.ts).
 * The ciphertext is decryptable with this device's sync passphrase — the
 * server never sees plaintext — so the losing version can be read back.
 */
export interface SyncConflict {
  collection: string;
  id: string;
  nonce: string;
  ciphertext: string;
  /** updatedAt of the losing version. */
  updatedAt: number;
  /** updatedAt of the version that won. */
  supersededByUpdatedAt: number;
  recordedAt: number;
}

export function snapshotRecords(store: MemoryStore): Record<string, SyncRecord[]> {
  const grouped: Record<string, SyncRecord[]> = {
    conversations: store.listConversations().map((record) => ({ id: record.id, updatedAt: record.updatedAt, body: record })),
    messages: store.listAllMessages().map((record) => ({ id: record.id, updatedAt: record.createdAt, body: record })),
    memories: store.listMemories().map((record) => ({ id: record.id, updatedAt: record.updatedAt, body: record })),
    projects: store.listProjects().map((record) => ({ id: record.id, updatedAt: record.updatedAt, body: record })),
    project_files: store.listProjects().flatMap((project) => store.listProjectFiles(project.id).map((record) => ({
      id: record.id,
      updatedAt: record.createdAt,
      body: record,
    }))),
    tasks: store.listTasks().map((record) => ({ id: record.id, updatedAt: record.updatedAt, body: record })),
  };
  for (const tombstone of store.listTombstones()) {
    const bucket = grouped[tombstone.collection];
    if (!bucket) continue;
    const index = bucket.findIndex((record) => record.id === tombstone.id);
    if (index >= 0 && bucket[index].updatedAt > tombstone.updatedAt) continue;
    const deleted = { id: tombstone.id, updatedAt: tombstone.updatedAt, deleted: true };
    if (index >= 0) bucket[index] = deleted;
    else bucket.push(deleted);
  }
  return grouped;
}

export function applySnapshot(store: MemoryStore, incoming: Record<string, SyncRecord[]>): void {
  const current = snapshotRecords(store);
  for (const collection of SYNC_COLLECTIONS) {
    const merged = mergeRecords(current[collection] ?? [], incoming[collection] ?? []);
    for (const record of merged) {
      const local = (current[collection] ?? []).find((item) => item.id === record.id);
      if (local && local.updatedAt >= record.updatedAt && Boolean(local.deleted) === Boolean(record.deleted)) continue;
      if (record.deleted) {
        store.forget(collection, record.id);
        store.noteTombstone(collection, record.id, record.updatedAt);
        continue;
      }
      writeRecord(store, collection, record);
    }
  }
}

export async function syncEncrypted(input: {
  store: MemoryStore;
  key: Uint8Array;
  baseUrl: string;
  sessionToken: string;
  since: number;
  secrets?: Array<{ id: string; secret: string; updatedAt: number }>;
  fetchImpl?: typeof fetch;
}): Promise<{
  since: number;
  pushed: number;
  pulled: number;
  secrets: Array<{ id: string; secret: string; updatedAt: number }>;
  /** Versions this sync lost to a newer write, kept server-side. The
   *  local copy now holds the winner; the loser is recoverable from
   *  these rows (decrypt with the sync passphrase). Empty is the
   *  common case — no other device edited the same records. */
  conflicts: SyncConflict[];
  /** How many conflicts this client's own push created (its older
   *  versions lost to a newer server version). */
  pushedConflicts: number;
}> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const root = input.baseUrl.replace(/\/$/, "");
  const headers = { authorization: `Bearer ${input.sessionToken}`, "content-type": "application/json" };
  const local = snapshotRecords(input.store);
  const outgoing: BlobWire[] = [];
  for (const collection of SYNC_COLLECTIONS) {
    for (const record of local[collection] ?? []) {
      if (record.updatedAt <= input.since) continue;
      const sealed = encryptJson(input.key, record.deleted ? { deleted: true } : record.body);
      outgoing.push({ collection, id: record.id, nonce: sealed.nonce, ciphertext: sealed.ciphertext, updatedAt: record.updatedAt });
    }
  }
  for (const secret of input.secrets ?? []) {
    const sealed = encryptJson(input.key, { secret: secret.secret });
    outgoing.push({ collection: SECRET_COLLECTION, id: secret.id, nonce: sealed.nonce, ciphertext: sealed.ciphertext, updatedAt: secret.updatedAt });
  }
  let pushed = 0;
  let pushedConflicts = 0;
  for (let index = 0; index < outgoing.length; index += 100) {
    const response = await fetchImpl(`${root}/api/sync/push`, {
      method: "POST",
      headers,
      body: JSON.stringify({ blobs: outgoing.slice(index, index + 100) }),
    });
    if (!response.ok) throw new Error(await errorText(response));
    const pushedBody = await response.json().catch(() => ({})) as { conflicts?: unknown[] };
    pushedConflicts += Array.isArray(pushedBody.conflicts) ? pushedBody.conflicts.length : 0;
    pushed += outgoing.slice(index, index + 100).length;
  }
  const pulledResponse = await fetchImpl(`${root}/api/sync/pull?since=${encodeURIComponent(String(input.since))}`, {
    headers: { authorization: `Bearer ${input.sessionToken}` },
  });
  if (!pulledResponse.ok) throw new Error(await errorText(pulledResponse));
  const payload = await pulledResponse.json() as { blobs?: BlobWire[]; conflicts?: SyncConflict[] };
  const incoming: Record<string, SyncRecord[]> = {};
  const secrets: Array<{ id: string; secret: string; updatedAt: number }> = [];
  let since = input.since;
  for (const blob of payload.blobs ?? []) {
    since = Math.max(since, blob.updatedAt);
    let decoded: unknown;
    try {
      decoded = decryptJson(input.key, blob.nonce, blob.ciphertext);
    } catch {
      throw new Error("The sync passphrase does not match this account.");
    }
    if (blob.collection === SECRET_COLLECTION) {
      const secret = decoded && typeof decoded === "object" ? (decoded as { secret?: unknown }).secret : null;
      if (typeof secret === "string") secrets.push({ id: blob.id, secret, updatedAt: blob.updatedAt });
      continue;
    }
    if (!SYNC_COLLECTIONS.includes(blob.collection)) continue;
    const record = decoded && typeof decoded === "object" && (decoded as { deleted?: boolean }).deleted
      ? { id: blob.id, updatedAt: blob.updatedAt, deleted: true }
      : { id: blob.id, updatedAt: blob.updatedAt, body: decoded };
    incoming[blob.collection] = [...(incoming[blob.collection] ?? []), record];
  }
  applySnapshot(input.store, incoming);
  return {
    since,
    pushed,
    pulled: (payload.blobs ?? []).length,
    secrets,
    conflicts: payload.conflicts ?? [],
    pushedConflicts,
  };
}

function writeRecord(store: MemoryStore, collection: string, record: SyncRecord): void {
  const body = record.body;
  if (!body || typeof body !== "object") return;
  if (collection === "conversations") store.upsertConversation(body as ConversationRecord);
  else if (collection === "messages") store.replaceMessage(body as StoredMessage);
  else if (collection === "memories") store.upsertMemory(body as MemoryRecord);
  else if (collection === "projects") store.upsertProject(body as ProjectRecord);
  else if (collection === "project_files") store.upsertProjectFile(body as ProjectFileRecord);
  else if (collection === "tasks") store.upsertTask(body as TaskRecord);
}

async function errorText(response: Response): Promise<string> {
  const body = await response.json().catch(() => ({})) as { error?: string };
  return body.error || `Sync failed (${response.status}).`;
}
