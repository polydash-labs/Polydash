export const SYNC_COLLECTIONS: readonly string[];
export const SECRET_COLLECTION: string;
export const ALL_COLLECTIONS: readonly string[];
export const PBKDF2_ITERATIONS: number;

export interface SyncRecord {
  id: string;
  updatedAt: number;
  deleted?: boolean;
  body?: unknown;
}

export interface CipherBlob {
  nonce: string;
  ciphertext: string;
}

export interface XaiCitation {
  url: string;
  title: string;
}

export function randomBytes(length: number): Uint8Array;
export function bytesToBase64(bytes: Uint8Array): string;
export function base64ToBytes(value: string): Uint8Array;
export function sha256Hex(value: string): string;
export function deriveSyncKey(passphrase: string, saltBytes: Uint8Array): Uint8Array;
export function encryptJson(key: Uint8Array, value: unknown): CipherBlob;
export function decryptJson(key: Uint8Array, nonce: string, ciphertext: string): unknown;
export function mergeRecords(local: SyncRecord[], remote: SyncRecord[]): SyncRecord[];
export function buildXaiResponsesBody(input: {
  text?: string;
  model?: string;
  images?: string[];
  webSearch?: boolean;
  xSearch?: boolean;
  history?: Array<{ role: string; content: string }>;
}): Record<string, unknown>;
export function takeSseEvents(buffer: string): { events: string[]; rest: string };
export function readResponsesDelta(raw: string): { text: string; citations: XaiCitation[]; done: boolean; error?: boolean };
