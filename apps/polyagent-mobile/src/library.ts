import { SYNC_COLLECTIONS, mergeRecords, type SyncRecord } from "polyagent-sync";

export interface Library {
  conversations: SyncRecord[];
  messages: SyncRecord[];
  memories: SyncRecord[];
  projects: SyncRecord[];
  project_files: SyncRecord[];
  tasks: SyncRecord[];
}

export function emptyLibrary(): Library {
  return { conversations: [], messages: [], memories: [], projects: [], project_files: [], tasks: [] };
}

export function mergeLibrary(local: Library, incoming: Partial<Library>): Library {
  const next = emptyLibrary();
  for (const collection of SYNC_COLLECTIONS) {
    const key = collection as keyof Library;
    next[key] = mergeRecords(local[key] ?? [], incoming[key] ?? []);
  }
  return next;
}

export function live<T>(records: SyncRecord[]): T[] {
  return records.filter((record) => !record.deleted && record.body).map((record) => record.body as T);
}
