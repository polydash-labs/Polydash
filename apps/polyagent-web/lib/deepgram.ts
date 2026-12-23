/**
 * Deepgram transcription for Polyagent chat (Nova-3, pre-recorded).
 * Server-only REST client: the API key comes from env DEEPGRAM_API_KEY,
 * is sent as `Authorization: Token <key>`, and is never logged or
 * returned. Caption (SRT/VTT) formatting helpers live here too; the API
 * route renders them server-side so the client never imports this file.
 */
import { isBlobVideoUrl } from "./twelvelabs.ts";

export const DEEPGRAM_BASE_URL = "https://api.deepgram.com/v1";
export const DEEPGRAM_MODEL = "nova-3";
export const DEEPGRAM_LISTEN_URL =
  `${DEEPGRAM_BASE_URL}/listen?model=${DEEPGRAM_MODEL}` +
  "&smart_format=true&punctuate=true&utterances=true";
export const VIDEO_TRANSCRIBE_DAILY_CAP = 10;

export function deepgramConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return Boolean(env.DEEPGRAM_API_KEY);
}

export function parseVideoTranscribeRequest(
  body: Record<string, unknown>,
): { videoUrl: string } | { error: string } {
  if (body.approved !== true) {
    return { error: "Approve the transcription before sending the video." };
  }
  const consent = typeof body.consent === "string" ? body.consent : "";
  if (!/deepgram/i.test(consent)) {
    return {
      error:
        "Consent is required: confirm you agree to send this video to Deepgram for transcription.",
    };
  }
  const videoUrl =
    typeof body.videoUrl === "string"
      ? body.videoUrl.trim()
      : typeof body.sourceUrl === "string"
        ? body.sourceUrl.trim()
        : "";
  if (!videoUrl) return { error: "Upload a video first." };
  if (!isBlobVideoUrl(videoUrl)) {
    return { error: "Video must be an uploaded https Blob URL from the panel." };
  }
  return { videoUrl };
}

export interface TranscriptUtterance {
  start: number;
  end: number;
  transcript: string;
  speaker: number | null;
  confidence: number | null;
}

export interface TranscriptResult {
  transcript: string;
  utterances: TranscriptUtterance[];
  durationSeconds: number | null;
  language: string | null;
}

/** Parse a Deepgram pre-recorded response into transcript + utterances. */
export function parseDeepgramResponse(data: Record<string, unknown>): TranscriptResult {
  const results = (data.results ?? {}) as Record<string, unknown>;
  const channels = Array.isArray(results.channels) ? results.channels : [];
  const channel = (channels[0] ?? {}) as Record<string, unknown>;
  const alternatives = Array.isArray(channel.alternatives) ? channel.alternatives : [];
  const alternative = (alternatives[0] ?? {}) as Record<string, unknown>;
  const utterancesRaw = Array.isArray(results.utterances) ? results.utterances : [];
  const utterances: TranscriptUtterance[] = utterancesRaw
    .map((raw) => {
      const u = (raw ?? {}) as Record<string, unknown>;
      return {
        start: Number(u.start ?? 0),
        end: Number(u.end ?? 0),
        transcript: typeof u.transcript === "string" ? u.transcript.trim() : "",
        speaker: typeof u.speaker === "number" ? u.speaker : null,
        confidence: typeof u.confidence === "number" ? u.confidence : null,
      };
    })
    .filter((u) => u.transcript && Number.isFinite(u.start) && Number.isFinite(u.end));
  const transcript =
    typeof alternative.transcript === "string" && alternative.transcript.trim()
      ? alternative.transcript.trim()
      : utterances.map((u) => u.transcript).join(" ");
  const metadata = (data.metadata ?? {}) as Record<string, unknown>;
  return {
    transcript,
    utterances,
    durationSeconds: typeof metadata.duration === "number" ? metadata.duration : null,
    language:
      typeof channel.detected_language === "string" ? channel.detected_language : null,
  };
}

function captionTimestamp(seconds: number, separator: "," | "."): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalMs = Math.round(safe * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}${separator}${pad(ms, 3)}`;
}

/** SRT captions from utterances (one cue per utterance). */
export function formatSrt(utterances: TranscriptUtterance[]): string {
  return utterances
    .map(
      (u, i) =>
        `${i + 1}\n${captionTimestamp(u.start, ",")} --> ${captionTimestamp(u.end, ",")}\n${u.transcript}\n`,
    )
    .join("\n");
}

/** WebVTT captions from utterances (one cue per utterance). */
export function formatVtt(utterances: TranscriptUtterance[]): string {
  const cues = utterances
    .map(
      (u) =>
        `${captionTimestamp(u.start, ".")} --> ${captionTimestamp(u.end, ".")}\n${u.transcript}\n`,
    )
    .join("\n");
  return `WEBVTT\n\n${cues}`;
}

export type DeepgramTranscribeResult =
  | ({ ok: true } & TranscriptResult)
  | { ok: false; error: string };

export interface DeepgramStatus {
  configured: boolean;
  ok: boolean;
  error: string | null;
}

function providerError(status: number, data: Record<string, unknown>): string {
  if (status === 401 || status === 403) {
    return "Transcription key rejected — check DEEPGRAM_API_KEY.";
  }
  if (status === 429) return "Transcription rate limit hit — try again later.";
  const message =
    typeof data.err_msg === "string"
      ? data.err_msg
      : typeof data.message === "string"
        ? data.message
        : "";
  return message
    ? `Transcription error (${status}): ${message.slice(0, 200)}`
    : `Transcription error (${status}).`;
}

async function deepgramFetch(
  env: Record<string, string | undefined>,
  method: string,
  url: string,
  body: unknown,
  fetchImpl: typeof fetch,
): Promise<{ res: Response; data: Record<string, unknown> } | { error: string }> {
  const key = env.DEEPGRAM_API_KEY;
  if (!key) {
    return { error: "Transcription is not configured yet (DEEPGRAM_API_KEY missing)." };
  }
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method,
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Token ${key}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { error: "Transcription service unreachable — try again in a minute." };
  }
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch { /* non-JSON body */ }
  return { res, data };
}

/** Auth probe: GET /v1/projects with the configured key. */
export async function probeDeepgram(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<DeepgramStatus> {
  if (!deepgramConfigured(env)) {
    return { configured: false, ok: false, error: "DEEPGRAM_API_KEY missing." };
  }
  const call = await deepgramFetch(env, "GET", `${DEEPGRAM_BASE_URL}/projects`, undefined, fetchImpl);
  if ("error" in call) return { configured: true, ok: false, error: call.error };
  if (!call.res.ok) {
    return { configured: true, ok: false, error: providerError(call.res.status, call.data) };
  }
  return { configured: true, ok: true, error: null };
}

/** Transcribe an uploaded video URL (Deepgram fetches it server-side). */
export async function transcribeWithDeepgram(
  videoUrl: string,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<DeepgramTranscribeResult> {
  const call = await deepgramFetch(env, "POST", DEEPGRAM_LISTEN_URL, { url: videoUrl }, fetchImpl);
  if ("error" in call) return { ok: false, error: call.error };
  if (!call.res.ok) return { ok: false, error: providerError(call.res.status, call.data) };
  return { ok: true, ...parseDeepgramResponse(call.data) };
}
