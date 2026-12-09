/**
 * Conflict rule (client-side merge, mirrors the server in
 * apps/polyagent-web/lib/account-store.ts `resolveBlobWrite`).
 *
 * Last write wins by updatedAt decides which version is live: a newer
 * record (or tombstone) replaces the local one, and on an exact tie the
 * remote record wins. The losing version is NOT discarded — the server
 * keeps it as a conflict row (polyagent_blob_conflicts) and returns it
 * on pull, so the owner can read it back with their sync passphrase.
 * A re-push of the same version (same updatedAt, freshly re-encrypted)
 * is not a conflict: it just replaces the identical-aged row.
 */
export function mergeRecords(local, remote) {
  const map = new Map();
  for (const record of local) map.set(record.id, record);
  for (const record of remote) {
    const previous = map.get(record.id);
    if (!previous || Number(record.updatedAt) >= Number(previous.updatedAt)) map.set(record.id, record);
  }
  return [...map.values()];
}
