/**
 * Neon/Postgres persistence for Polyagent video-edit jobs.
 * Own table + connection (same DATABASE_URL as account store) so the
 * account-store interface stays untouched.
 */
import { randomUUID } from "node:crypto";
import type { VideoEditSpec } from "./video-edit.ts";

export interface VideoEditJob {
  id: string;
  userId: string;
  sourceUrl: string;
  spec: VideoEditSpec;
  renderId: string | null;
  renderStatus: string;
  renderUrl: string | null;
  renderError: string | null;
  createdAt: number;
  updatedAt: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS polyagent_video_edit_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source_url TEXT NOT NULL,
  spec_json TEXT NOT NULL,
  render_id TEXT,
  render_status TEXT NOT NULL DEFAULT 'queued',
  render_url TEXT,
  render_error TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS polyagent_video_edit_jobs_user_created
  ON polyagent_video_edit_jobs (user_id, created_at DESC);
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

function rowToJob(row: Record<string, unknown>): VideoEditJob {
  return {
    id: String(row.id),
    userId: String(row.userId),
    sourceUrl: String(row.sourceUrl),
    spec: JSON.parse(String(row.specJson)) as VideoEditSpec,
    renderId: row.renderId ? String(row.renderId) : null,
    renderStatus: String(row.renderStatus),
    renderUrl: row.renderUrl ? String(row.renderUrl) : null,
    renderError: row.renderError ? String(row.renderError) : null,
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
  };
}

const COLS = `id, user_id AS "userId", source_url AS "sourceUrl", spec_json AS "specJson",
  render_id AS "renderId", render_status AS "renderStatus", render_url AS "renderUrl",
  render_error AS "renderError", created_at AS "createdAt", updated_at AS "updatedAt"`;

export async function createVideoEditJob(userId: string, spec: VideoEditSpec): Promise<VideoEditJob> {
  const sql = await getSql();
  const now = Date.now();
  const job: VideoEditJob = {
    id: randomUUID(), userId, sourceUrl: spec.sourceUrl, spec,
    renderId: null, renderStatus: "queued", renderUrl: null, renderError: null,
    createdAt: now, updatedAt: now,
  };
  await sql`
    INSERT INTO polyagent_video_edit_jobs
      (id, user_id, source_url, spec_json, render_status, created_at, updated_at)
    VALUES (${job.id}, ${userId}, ${spec.sourceUrl}, ${JSON.stringify(spec)}, 'queued', ${now}, ${now})
  `;
  return job;
}

export async function countRecentVideoEditJobs(userId: string, sinceMs: number): Promise<number> {
  const sql = await getSql();
  const rows = await sql<Array<{ n: number }>>`
    SELECT COUNT(*)::int AS n FROM polyagent_video_edit_jobs
    WHERE user_id = ${userId} AND created_at >= ${sinceMs}
  `;
  return Number(rows[0]?.n ?? 0);
}

export async function listVideoEditJobs(userId: string, limit = 10): Promise<VideoEditJob[]> {
  const sql = await getSql();
  const rows = await sql.unsafe(
    `SELECT ${COLS} FROM polyagent_video_edit_jobs WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [userId, limit],
  );
  return (rows as unknown as Array<Record<string, unknown>>).map(rowToJob);
}

export async function updateVideoEditJob(
  id: string,
  patch: { renderId?: string | null; renderStatus?: string; renderUrl?: string | null; renderError?: string | null },
): Promise<void> {
  const sql = await getSql();
  await sql`
    UPDATE polyagent_video_edit_jobs SET
      render_id = COALESCE(${patch.renderId ?? null}, render_id),
      render_status = COALESCE(${patch.renderStatus ?? null}, render_status),
      render_url = COALESCE(${patch.renderUrl ?? null}, render_url),
      render_error = ${patch.renderError ?? null},
      updated_at = ${Date.now()}
    WHERE id = ${id}
  `;
}
