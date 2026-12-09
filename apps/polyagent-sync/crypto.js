import { gcm } from "@noble/ciphers/aes.js";
import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";

export const SYNC_COLLECTIONS = ["conversations", "messages", "memories", "projects", "project_files", "tasks"];
export const SECRET_COLLECTION = "secrets";
export const ALL_COLLECTIONS = [...SYNC_COLLECTIONS, SECRET_COLLECTION];
export const PBKDF2_ITERATIONS = 210_000;

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export { randomBytes };

export function bytesToBase64(bytes) {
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

export function base64ToBytes(value) {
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

export function sha256Hex(value) {
  return bytesToHex(sha256(utf8ToBytes(String(value))));
}

/** The salt is public. The passphrase never leaves the device. */
export function deriveSyncKey(passphrase, saltBytes) {
  const text = String(passphrase);
  if (text.length < 8) throw new Error("Use a sync passphrase of at least 8 characters.");
  if (!(saltBytes instanceof Uint8Array) || saltBytes.length < 16) throw new Error("Sync salt is missing.");
  return pbkdf2(sha256, utf8ToBytes(text), saltBytes, { c: PBKDF2_ITERATIONS, dkLen: 32 });
}

export function encryptJson(key, value) {
  const nonce = randomBytes(12);
  const plaintext = utf8ToBytes(JSON.stringify(value));
  const ciphertext = gcm(key, nonce).encrypt(plaintext);
  return { nonce: bytesToBase64(nonce), ciphertext: bytesToBase64(ciphertext) };
}

export function decryptJson(key, nonce, ciphertext) {
  const plain = gcm(key, base64ToBytes(nonce)).decrypt(base64ToBytes(ciphertext));
  return JSON.parse(new TextDecoder().decode(plain));
}
