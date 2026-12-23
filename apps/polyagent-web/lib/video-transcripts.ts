/**
 * Neon/Postgres persistence for Polyagent Deepgram video transcripts.
 * Own table + connection (same DATABASE_URL as account store), mirroring
 * lib/video-analyses.ts so the account-store interface stays untouched.
 */
import { randomUUID } from "node:crypto";
import type { TranscriptUtterance } from "./deepgram.ts";

export interface VideoTranscript {
  id: string;
  userId: string;
  videoUrl: string;
  status: string;
  transcript: string | null;
  utterances: TranscriptUtterance[];
  durationSeconds: number | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS polyagent_video_transcripts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  video_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'processing',
  transcript TEXT,
  utterances_json TEXT NOT NULL DEFAULT '[]',
  duration_seconds DOUBLE PRECISION,
  error TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS polyagent_video_transcripts_user_created
  ON polyagent_video_transcripts (user_id, created_at DESC);
`;

type Sql = ReturnType<typeof import("postgres").default>;
let sqlPromise: Promise<Sql> | null = null;

async function getSql(): Promise<Sql> {
  if (!sqlPromise) {
    sqlPromise = (async () => {
      const url = process.env.POLYAGENT_DATABASE_URL ?? process.env.DATABASE_URL;
      if (!url) throw new Error("DATABASE_URL not configured");
      const postgres = (await import("postgres")).default;
      const sql = postgres(url, {
        max: 1,
        ssl: url.includes("localhost") ? false : "require",
        idle_timeout: 20,
      });
      await sql.unsafe(SCHEMA);
      return sql;
    })();
  }
  return sqlPromise;
}

function rowToTranscript(row: Record<string, unknown>): VideoTranscript {
  let utterances: TranscriptUtterance[] = [];
  try {
    const parsed = JSON.parse(String(row.utterancesJson ?? "[]"));
    if (Array.isArray(parsed)) utterances = parsed as TranscriptUtterance[];
  } catch { /* keep empty */ }
  return {
    id: String(row.id),
    userId: String(row.userId),
    videoUrl: String(row.videoUrl),
    status: String(row.status),
    transcript: row.transcript ? String(row.transcript) : null,
    utterances,
    durationSeconds:
      row.durationSeconds === null || row.durationSeconds === undefined
        ? null
        : Number(row.durationSeconds),
    error: row.error ? String(row.error) : null,
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
  };
}

const COLS = `id, user_id AS "userId", video_url AS "videoUrl", status,
  transcript, utterances_json AS "utterancesJson",
  duration_seconds AS "durationSeconds", error,
  created_at AS "createdAt", updated_at AS "updatedAt"`;

export async function createVideoTranscript(
  userId: string,
  videoUrl: string,
): Promise<VideoTranscript> {
  const sql = await getSql();
  const now = Date.now();
  const record: VideoTranscript = {
    id: randomUUID(), userId, videoUrl, status: "processing",
    transcript: null, utterances: [], durationSeconds: null, error: null,
    createdAt: now, updatedAt: now,
  };
  await sql`
    INSERT INTO polyagent_video_transcripts
      (id, user_id, video_url, status, created_at, updated_at)
    VALUES (${record.id}, ${userId}, ${videoUrl}, 'processing', ${now}, ${now})
  `;
  return record;
}

export async function countRecentVideoTranscripts(userId: string, sinceMs: number): Promise<number> {
  const sql = await getSql();
  const rows = await sql<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS n FROM polyagent_video_transcripts
    WHERE user_id = ${userId} AND created_at >= ${sinceMs}
  `;
  return Number(rows[0]?.n ?? 0);
}

export async function listVideoTranscripts(userId: string, limit = 10): Promise<VideoTranscript[]> {
  const sql = await getSql();
  const rows = await sql.unsafe(
    `SELECT ${COLS} FROM polyagent_video_transcripts WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, limit],
  );
  return (rows as unknown as Array<Record<string, unknown>>).map(rowToTranscript);
}

export async function updateVideoTranscript(
  id: string,
  patch: {
    status?: string;
    transcript?: string | null;
    utterances?: TranscriptUtterance[];
    durationSeconds?: number | null;
    error?: string | null;
  },
): Promise<void> {
  const sql = await getSql();
  await sql`
    UPDATE polyagent_video_transcripts SET
      status = COALESCE(${patch.status ?? null}, status),
      transcript = COALESCE(${patch.transcript ?? null}, transcript),
      utterances_json = COALESCE(${patch.utterances ? JSON.stringify(patch.utterances) : null}, utterances_json),
      duration_seconds = COALESCE(${patch.durationSeconds ?? null}, duration_seconds),
      error = ${patch.error ?? null},
      updated_at = ${Date.now()}
    WHERE id = ${id}
  `;
}
