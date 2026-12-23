/**
 * Neon/Postgres persistence for Polyagent TwelveLabs video analyses.
 * Own table + connection (same DATABASE_URL as account store), mirroring
 * lib/video-edit-jobs.ts so the account-store interface stays untouched.
 */
import { randomUUID } from "node:crypto";

export interface VideoAnalysis {
  id: string;
  userId: string;
  videoUrl: string;
  prompt: string;
  taskId: string | null;
  status: string;
  resultText: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS polyagent_video_analyses (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  video_url TEXT NOT NULL,
  prompt TEXT NOT NULL,
  task_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  result_text TEXT,
  error TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS polyagent_video_analyses_user_created
  ON polyagent_video_analyses (user_id, created_at DESC);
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

function rowToAnalysis(row: Record<string, unknown>): VideoAnalysis {
  return {
    id: String(row.id),
    userId: String(row.userId),
    videoUrl: String(row.videoUrl),
    prompt: String(row.prompt),
    taskId: row.taskId ? String(row.taskId) : null,
    status: String(row.status),
    resultText: row.resultText ? String(row.resultText) : null,
    error: row.error ? String(row.error) : null,
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
  };
}

const COLS = `id, user_id AS "userId", video_url AS "videoUrl", prompt,
  task_id AS "taskId", status, result_text AS "resultText", error,
  created_at AS "createdAt", updated_at AS "updatedAt"`;

export async function createVideoAnalysis(
  userId: string,
  videoUrl: string,
  prompt: string,
): Promise<VideoAnalysis> {
  const sql = await getSql();
  const now = Date.now();
  const analysis: VideoAnalysis = {
    id: randomUUID(), userId, videoUrl, prompt,
    taskId: null, status: "queued", resultText: null, error: null,
    createdAt: now, updatedAt: now,
  };
  await sql`
    INSERT INTO polyagent_video_analyses
      (id, user_id, video_url, prompt, status, created_at, updated_at)
    VALUES (${analysis.id}, ${userId}, ${videoUrl}, ${prompt}, 'queued', ${now}, ${now})
  `;
  return analysis;
}

export async function countRecentVideoAnalyses(userId: string, sinceMs: number): Promise<number> {
  const sql = await getSql();
  const rows = await sql<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS n FROM polyagent_video_analyses
    WHERE user_id = ${userId} AND created_at >= ${sinceMs}
  `;
  return Number(rows[0]?.n ?? 0);
}

export async function listVideoAnalyses(userId: string, limit = 10): Promise<VideoAnalysis[]> {
  const sql = await getSql();
  const rows = await sql.unsafe(
    `SELECT ${COLS} FROM polyagent_video_analyses WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, limit],
  );
  return (rows as unknown as Array<Record<string, unknown>>).map(rowToAnalysis);
}

export async function updateVideoAnalysis(
  id: string,
  patch: { taskId?: string | null; status?: string; resultText?: string | null; error?: string | null },
): Promise<void> {
  const sql = await getSql();
  await sql`
    UPDATE polyagent_video_analyses SET
      task_id = COALESCE(${patch.taskId ?? null}, task_id),
      status = COALESCE(${patch.status ?? null}, status),
      result_text = COALESCE(${patch.resultText ?? null}, result_text),
      error = ${patch.error ?? null},
      updated_at = ${Date.now()}
    WHERE id = ${id}
  `;
}
