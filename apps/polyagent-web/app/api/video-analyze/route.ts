import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, readJson, requireSession } from "@/lib/credits/http";
import {
  VIDEO_ANALYZE_DAILY_CAP,
  getTwelveLabsAnalysis,
  parseVideoAnalyzeRequest,
  submitTwelveLabsAnalysis,
  twelvelabsConfigured,
} from "@/lib/twelvelabs";
import {
  countRecentVideoAnalyses,
  createVideoAnalysis,
  listVideoAnalyses,
  updateVideoAnalysis,
  type VideoAnalysis,
} from "@/lib/video-analyses";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

function analysisView(analysis: VideoAnalysis) {
  return {
    id: analysis.id,
    videoUrl: analysis.videoUrl,
    prompt: analysis.prompt,
    status: analysis.status,
    resultText: analysis.resultText,
    error: analysis.error,
    aiGenerated: true,
    createdAt: analysis.createdAt,
    updatedAt: analysis.updatedAt,
  };
}

const ACTIVE = new Set(["queued", "processing"]);

/** GET /api/video-analyze — my analyses; refreshes active TwelveLabs tasks. */
export async function GET(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const analyses = await listVideoAnalyses(session.userId);
    for (const analysis of analyses.slice(0, 5)) {
      if (!analysis.taskId || !ACTIVE.has(analysis.status)) continue;
      const result = await getTwelveLabsAnalysis(analysis.taskId);
      if (!result.ok) continue;
      analysis.status = result.status;
      analysis.resultText = result.text ?? analysis.resultText;
      analysis.error = result.status === "failed" ? "Analysis failed at TwelveLabs." : null;
      await updateVideoAnalysis(analysis.id, {
        status: analysis.status,
        resultText: analysis.resultText,
        error: analysis.error,
      });
    }
    return cors(json({ ok: true, configured: twelvelabsConfigured(), analyses: analyses.map(analysisView) }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}

/**
 * POST /api/video-analyze — approved + consented analysis of an uploaded
 * Blob video via TwelveLabs Pegasus. Body: { videoUrl, prompt/question,
 * approved: true, consent: "...TwelveLabs..." }.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = await readJson(request);
    const parsed = parseVideoAnalyzeRequest(body);
    if ("error" in parsed) return cors(json({ error: parsed.error }, 400));
    if (!twelvelabsConfigured()) {
      return cors(json({ error: "Video analysis is not configured yet (TWELVELABS_API_KEY missing)." }, 503));
    }
    const recent = await countRecentVideoAnalyses(session.userId, Date.now() - 24 * 60 * 60 * 1000);
    if (recent >= VIDEO_ANALYZE_DAILY_CAP) {
      return cors(json({ error: `Daily analysis cap reached (${VIDEO_ANALYZE_DAILY_CAP}/day). Try tomorrow.` }, 429));
    }
    const analysis = await createVideoAnalysis(session.userId, parsed.request.videoUrl, parsed.request.prompt);
    const result = await submitTwelveLabsAnalysis(parsed.request);
    if (!result.ok) {
      analysis.status = "failed";
      analysis.error = result.error;
      await updateVideoAnalysis(analysis.id, { status: "failed", error: result.error });
      return cors(json({ ok: false, error: result.error, analysis: analysisView(analysis) }, 502));
    }
    analysis.taskId = result.taskId;
    analysis.status = result.status;
    await updateVideoAnalysis(analysis.id, { taskId: result.taskId, status: result.status });
    return cors(json({ ok: true, analysis: analysisView(analysis) }, 201));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
