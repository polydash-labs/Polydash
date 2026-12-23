/**
 * Mux direct upload for Polyagent chat (Dec 23, 2026). Real API
 * https://api.mux.com/video/v1, HTTP Basic MUX_TOKEN_ID:SECRET.
 * Assets use signed playback policy ONLY (private). Signed playback
 * tokens need MUX_SIGNING_KEY_ID + MUX_SIGNING_PRIVATE_KEY (RS256);
 * without them playback is reported honestly, never faked public.
 * Keys never logged or returned. Ownership rows in Neon
 * polyagent_mux_uploads.
 */
import { createSign, randomUUID } from "node:crypto";

export const MUX_DAILY_CAP = 10;

export function muxConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.MUX_TOKEN_ID && env.MUX_TOKEN_SECRET);
}
export function muxSigningConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.MUX_SIGNING_KEY_ID && env.MUX_SIGNING_PRIVATE_KEY);
}

type MuxResult<T> = ({ ok: true } & T) | { ok: false; reason: string; message: string };
type FetchImpl = typeof fetch;

async function muxCall(env: Record<string, string | undefined>, fetchImpl: FetchImpl, path: string, init: RequestInit = {}) {
  if (!muxConfigured(env)) return { ok: false as const, reason: "processing_not_configured", message: "Mux is not configured yet — nothing uploaded." };
  const auth = Buffer.from(`${env.MUX_TOKEN_ID}:${env.MUX_TOKEN_SECRET}`).toString("base64");
  let res: Response;
  try {
    res = await fetchImpl(`https://api.mux.com/video/v1${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", Authorization: `Basic ${auth}` },
    });
  } catch {
    return { ok: false as const, reason: "provider_unreachable", message: "Mux couldn't be reached — nothing uploaded. Try again." };
  }
  let data: Record<string, unknown> = {};
  try { data = (await res.json()) as Record<string, unknown>; } catch { /* non-JSON */ }
  if (!res.ok) {
    return { ok: false as const, reason: res.status === 401 || res.status === 403 ? "provider_auth" : "provider_error",
      message: res.status === 401 || res.status === 403
        ? "Mux rejected the access token — check MUX_TOKEN_ID/SECRET. Nothing uploaded."
        : "Mux couldn't complete that. Nothing uploaded." };
  }
  return { ok: true as const, data: (data.data ?? data) as Record<string, unknown> };
}

export async function createMuxDirectUpload(opts: {
  passthrough?: string; corsOrigin?: string;
  env?: Record<string, string | undefined>; fetchImpl?: FetchImpl;
} = {}): Promise<MuxResult<{ uploadId: string; uploadUrl: string; status: string }>> {
  const r = await muxCall(opts.env ?? process.env, opts.fetchImpl ?? fetch, "/uploads", {
    method: "POST",
    body: JSON.stringify({
      cors_origin: opts.corsOrigin || "*",
      new_asset_settings: { playback_policy: ["signed"], passthrough: String(opts.passthrough || "").slice(0, 255) },
    }),
  });
  if (!r.ok) return r;
  if (!r.data.id || !r.data.url) return { ok: false, reason: "provider_error", message: "Mux returned no upload URL — try again." };
  return { ok: true, uploadId: String(r.data.id), uploadUrl: String(r.data.url), status: String(r.data.status || "waiting") };
}

export async function getMuxUpload(uploadId: string, env = process.env, fetchImpl: FetchImpl = fetch):
  Promise<MuxResult<{ status: string; assetId: string | null }>> {
  const r = await muxCall(env, fetchImpl, `/uploads/${encodeURIComponent(uploadId)}`);
  if (!r.ok) return r;
  return { ok: true, status: String(r.data.status || "waiting"), assetId: r.data.asset_id ? String(r.data.asset_id) : null };
}

export async function getMuxAsset(assetId: string, env = process.env, fetchImpl: FetchImpl = fetch):
  Promise<MuxResult<{ status: string; durationSec: number | null; playbackId: string | null }>> {
  const r = await muxCall(env, fetchImpl, `/assets/${encodeURIComponent(assetId)}`);
  if (!r.ok) return r;
  const ids = (r.data.playback_ids as Array<{ id: string; policy: string }> | undefined) || [];
  const signed = ids.find((p) => p.policy === "signed");
  return { ok: true, status: String(r.data.status || "preparing"),
    durationSec: typeof r.data.duration === "number" ? r.data.duration : null,
    playbackId: signed?.id || null };
}

export function signMuxPlaybackToken(playbackId: string, env = process.env, ttlSec = 3600, nowSec?: number): string | null {
  if (!playbackId || !muxSigningConfigured(env)) return null;
  const now = nowSec ?? Math.floor(Date.now() / 1000);
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${b64({ alg: "RS256", typ: "JWT", kid: env.MUX_SIGNING_KEY_ID })}.${b64({ sub: playbackId, aud: "v", exp: now + ttlSec, kid: env.MUX_SIGNING_KEY_ID })}`;
  let key = env.MUX_SIGNING_PRIVATE_KEY as string;
  if (!key.includes("BEGIN")) key = Buffer.from(key, "base64").toString("utf8");
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  return `${unsigned}.${signer.sign(key).toString("base64url")}`;
}

export function muxPlayback(playbackId: string | null, env = process.env) {
  if (!playbackId) return { ready: false, reason: "no_playback_id", message: "Video is still processing at Mux." };
  const token = signMuxPlaybackToken(playbackId, env);
  if (!token) return { ready: false, reason: "signing_key_missing", playbackId,
    message: "Stored privately at Mux (signed playback). Playback needs a Mux signing key — not switched on yet." };
  return { ready: true, playbackId, streamUrl: `https://stream.mux.com/${playbackId}.m3u8?token=${token}` };
}

// ---- ownership store ----
const SCHEMA = `
CREATE TABLE IF NOT EXISTS polyagent_mux_uploads (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, mux_upload_id TEXT NOT NULL,
  mux_asset_id TEXT, playback_id TEXT, status TEXT NOT NULL DEFAULT 'waiting',
  file_name TEXT, file_size_bytes BIGINT,
  created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL);
CREATE INDEX IF NOT EXISTS polyagent_mux_uploads_user_created
  ON polyagent_mux_uploads (user_id, created_at DESC);`;

type Sql = ReturnType<typeof import("postgres").default>;
let sqlPromise: Promise<Sql> | null = null;
async function getSql(): Promise<Sql> {
  if (!sqlPromise) {
    sqlPromise = (async () => {
      const url = process.env.POLYAGENT_DATABASE_URL ?? process.env.DATABASE_URL;
      if (!url) throw new Error("DATABASE_URL not configured");
      const postgres = (await import("postgres")).default;
      const sql = postgres(url, { max: 1, ssl: url.includes("localhost") ? false : "require", idle_timeout: 20 });
      await sql.unsafe(SCHEMA);
      return sql;
    })();
  }
  return sqlPromise;
}

export interface MuxUploadRecord {
  id: string; userId: string; muxUploadId: string; muxAssetId: string | null;
  playbackId: string | null; status: string; fileName: string | null;
  fileSizeBytes: number | null; createdAt: number;
}
function rowTo(r: Record<string, unknown>): MuxUploadRecord {
  return { id: String(r.id), userId: String(r.user_id), muxUploadId: String(r.mux_upload_id),
    muxAssetId: r.mux_asset_id ? String(r.mux_asset_id) : null,
    playbackId: r.playback_id ? String(r.playback_id) : null, status: String(r.status),
    fileName: r.file_name ? String(r.file_name) : null,
    fileSizeBytes: r.file_size_bytes == null ? null : Number(r.file_size_bytes),
    createdAt: Number(r.created_at) };
}
export async function countRecentMuxUploads(userId: string): Promise<number> {
  const sql = await getSql();
  const rows = await sql`SELECT count(*)::int AS n FROM polyagent_mux_uploads WHERE user_id=${userId} AND created_at > ${Date.now() - 86400000}`;
  return Number(rows[0]?.n || 0);
}
export async function createMuxUploadRecord(input: { userId: string; muxUploadId: string; fileName?: string; fileSizeBytes?: number }): Promise<MuxUploadRecord> {
  const sql = await getSql();
  const now = Date.now();
  const rows = await sql`INSERT INTO polyagent_mux_uploads (id,user_id,mux_upload_id,file_name,file_size_bytes,created_at,updated_at)
    VALUES (${randomUUID()},${input.userId},${input.muxUploadId},${input.fileName || null},${input.fileSizeBytes || null},${now},${now}) RETURNING *`;
  return rowTo(rows[0] as Record<string, unknown>);
}
export async function getOwnedMuxUpload(userId: string, id: string): Promise<MuxUploadRecord | null> {
  const sql = await getSql();
  const rows = await sql`SELECT * FROM polyagent_mux_uploads WHERE id=${id} AND user_id=${userId}`;
  return rows[0] ? rowTo(rows[0] as Record<string, unknown>) : null;
}
export async function updateMuxUploadRecord(userId: string, id: string, patch: { status?: string; muxAssetId?: string; playbackId?: string }): Promise<MuxUploadRecord | null> {
  const sql = await getSql();
  const rows = await sql`UPDATE polyagent_mux_uploads SET status=COALESCE(${patch.status || null},status),
    mux_asset_id=COALESCE(${patch.muxAssetId || null},mux_asset_id),
    playback_id=COALESCE(${patch.playbackId || null},playback_id), updated_at=${Date.now()}
    WHERE id=${id} AND user_id=${userId} RETURNING *`;
  return rows[0] ? rowTo(rows[0] as Record<string, unknown>) : null;
}
