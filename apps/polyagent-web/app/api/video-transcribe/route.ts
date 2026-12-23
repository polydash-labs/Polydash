import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, readJson, requireSession } from "@/lib/credits/http";
import {
  VIDEO_TRANSCRIBE_DAILY_CAP,
  deepgramConfigured,
  formatSrt,
  formatVtt,
  parseVideoTranscribeRequest,
  transcribeWithDeepgram,
} from "@/lib/deepgram";
import {
  countRecentVideoTranscripts,
  createVideoTranscript,
  listVideoTranscripts,
  updateVideoTranscript,
  type VideoTranscript,
} from "@/lib/video-transcripts";

export const runtime = "nodejs";
// Deepgram pre-recorded transcription is synchronous; long clips need
// more than the default function window.
export const maxDuration = 300;

export function OPTIONS() {
  return emptyCors();
}

function transcriptView(record: VideoTranscript) {
  return {
    id: record.id,
    videoUrl: record.videoUrl,
    status: record.status,
    transcript: record.transcript,
    utterances: record.utterances,
    durationSeconds: record.durationSeconds,
    srt: record.utterances.length ? formatSrt(record.utterances) : null,
    vtt: record.utterances.length ? formatVtt(record.utterances) : null,
    error: record.error,
    aiGenerated: true,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

/** GET /api/video-transcribe — my transcripts with SRT/VTT captions. */
export async function GET(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const transcripts = await listVideoTranscripts(session.userId);
    return cors(
      json({ ok: true, configured: deepgramConfigured(), transcripts: transcripts.map(transcriptView) }),
    );
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}

/**
 * POST /api/video-transcribe — approved + consented transcription of an
 * uploaded Blob video via Deepgram Nova-3. Body: { videoUrl,
 * approved: true, consent: "...Deepgram..." }.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = await readJson(request);
    const parsed = parseVideoTranscribeRequest(body);
    if ("error" in parsed) return cors(json({ error: parsed.error }, 400));
    if (!deepgramConfigured()) {
      return cors(json({ error: "Transcription is not configured yet (DEEPGRAM_API_KEY missing)." }, 503));
    }
    const recent = await countRecentVideoTranscripts(session.userId, Date.now() - 24 * 60 * 60 * 1000);
    if (recent >= VIDEO_TRANSCRIBE_DAILY_CAP) {
      return cors(json({ error: `Daily transcription cap reached (${VIDEO_TRANSCRIBE_DAILY_CAP}/day). Try tomorrow.` }, 429));
    }
    const record = await createVideoTranscript(session.userId, parsed.videoUrl);
    const result = await transcribeWithDeepgram(parsed.videoUrl);
    if (!result.ok) {
      record.status = "failed";
      record.error = result.error;
      await updateVideoTranscript(record.id, { status: "failed", error: result.error });
      return cors(json({ ok: false, error: result.error, transcript: transcriptView(record) }, 502));
    }
    record.status = "completed";
    record.transcript = result.transcript;
    record.utterances = result.utterances;
    record.durationSeconds = result.durationSeconds;
    await updateVideoTranscript(record.id, {
      status: "completed",
      transcript: result.transcript,
      utterances: result.utterances,
      durationSeconds: result.durationSeconds,
      error: null,
    });
    return cors(json({ ok: true, transcript: transcriptView(record) }, 201));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
