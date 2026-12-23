import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, readJson, requireSession } from "@/lib/credits/http";
import {
  VIDEO_EDIT_DAILY_CAP,
  getShotstackRender,
  parseVideoEditSpec,
  shotstackConfigured,
  submitShotstackRender,
} from "@/lib/video-edit";
import {
  countRecentVideoEditJobs,
  createVideoEditJob,
  listVideoEditJobs,
  updateVideoEditJob,
  type VideoEditJob,
} from "@/lib/video-edit-jobs";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

function jobView(job: VideoEditJob) {
  return {
    id: job.id,
    sourceUrl: job.sourceUrl,
    spec: job.spec,
    renderStatus: job.renderStatus,
    renderUrl: job.renderUrl,
    renderError: job.renderError,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

const ACTIVE = new Set(["queued", "fetching", "rendering", "saving"]);

/** GET /api/video-edit — my jobs; refreshes active Shotstack renders. */
export async function GET(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const jobs = await listVideoEditJobs(session.userId);
    for (const job of jobs.slice(0, 5)) {
      if (!job.renderId || !ACTIVE.has(job.renderStatus)) continue;
      const result = await getShotstackRender(job.renderId);
      if (!result.ok) continue;
      job.renderStatus = result.status;
      job.renderUrl = result.url ?? job.renderUrl;
      job.renderError = result.status === "failed" ? "Render failed at the video editor." : null;
      await updateVideoEditJob(job.id, {
        renderStatus: job.renderStatus,
        renderUrl: job.renderUrl,
        renderError: job.renderError,
      });
    }
    return cors(json({ ok: true, configured: shotstackConfigured(), jobs: jobs.map(jobView) }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}

/** POST /api/video-edit — approved edit spec → Shotstack render. */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = await readJson(request);
    if (body.approved !== true) {
      return cors(json({ error: "Preview the edit and approve it before rendering." }, 400));
    }
    const parsed = parseVideoEditSpec(body);
    if ("error" in parsed) return cors(json({ error: parsed.error }, 400));
    if (!shotstackConfigured()) {
      return cors(json({ error: "Video editing is not configured yet (SHOTSTACK_API_KEY missing)." }, 503));
    }
    const recent = await countRecentVideoEditJobs(session.userId, Date.now() - 24 * 60 * 60 * 1000);
    if (recent >= VIDEO_EDIT_DAILY_CAP) {
      return cors(json({ error: `Daily render cap reached (${VIDEO_EDIT_DAILY_CAP}/day). Try tomorrow.` }, 429));
    }
    const job = await createVideoEditJob(session.userId, parsed.spec);
    const result = await submitShotstackRender(parsed.spec);
    if (!result.ok) {
      job.renderStatus = "failed";
      job.renderError = result.error;
      await updateVideoEditJob(job.id, { renderStatus: "failed", renderError: result.error });
      return cors(json({ ok: false, error: result.error, job: jobView(job) }, 502));
    }
    job.renderId = result.renderId;
    job.renderStatus = result.status;
    await updateVideoEditJob(job.id, { renderId: result.renderId, renderStatus: result.status });
    return cors(json({ ok: true, job: jobView(job) }, 201));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
