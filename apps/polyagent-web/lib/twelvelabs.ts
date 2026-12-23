/**
 * TwelveLabs video analysis for Polyagent chat (Pegasus model).
 * Server-only REST client: the API key comes from env
 * TWELVELABS_API_KEY, is sent as the x-api-key header, and is never
 * logged or returned. Pure request parsing/payload helpers live here
 * too so they can be unit-tested with a mocked fetch.
 */

export const TWELVELABS_BASE_URL = "https://api.twelvelabs.io/v1.3";
export const TWELVELABS_MODEL = "pegasus1.5";
export const VIDEO_ANALYZE_DAILY_CAP = 10;
export const VIDEO_ANALYZE_MAX_PROMPT_CHARS = 2000;
export const VIDEO_ANALYZE_DEFAULT_PROMPT =
  "Describe what happens in this video. Call out the key moments with approximate timestamps, " +
  "who/what is involved, and anything notable about technique, quality, or outcome.";

export function twelvelabsConfigured(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return Boolean(env.TWELVELABS_API_KEY);
}

/**
 * Only videos the user uploaded through the panel (Vercel Blob) may be
 * sent for analysis — never an arbitrary URL pasted into the API.
 */
export function isBlobVideoUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      (url.hostname === "blob.vercel-storage.com" ||
        url.hostname.endsWith(".blob.vercel-storage.com"))
    );
  } catch {
    return false;
  }
}

export interface VideoAnalyzeRequest {
  videoUrl: string;
  prompt: string;
}

export function parseVideoAnalyzeRequest(
  body: Record<string, unknown>,
): { request: VideoAnalyzeRequest } | { error: string } {
  if (body.approved !== true) {
    return { error: "Approve the analysis before sending the video." };
  }
  const consent = typeof body.consent === "string" ? body.consent : "";
  if (!/twelvelabs/i.test(consent)) {
    return {
      error:
        "Consent is required: confirm you agree to send this video to TwelveLabs for AI analysis.",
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
  const rawPrompt =
    typeof body.prompt === "string"
      ? body.prompt
      : typeof body.question === "string"
        ? body.question
        : "";
  const prompt = rawPrompt.trim().slice(0, VIDEO_ANALYZE_MAX_PROMPT_CHARS);
  return { request: { videoUrl, prompt: prompt || VIDEO_ANALYZE_DEFAULT_PROMPT } };
}

/**
 * Payload shapes for POST /analyze/async/tasks, tried in order. The
 * primary shape is the documented Pegasus 1.5 form; the fallbacks cover
 * API variants that want a plain prompt string and/or a bare video URL.
 * Only an HTTP 400 (shape rejected) advances to the next shape.
 */
export function buildAnalyzePayloads(videoUrl: string, prompt: string) {
  return [
    {
      model_name: TWELVELABS_MODEL,
      video: { type: "url", url: videoUrl },
      prompt_v_2: { input_text: prompt },
      temperature: 0.2,
      max_tokens: 2048,
    },
    {
      model_name: TWELVELABS_MODEL,
      video: { type: "url", url: videoUrl },
      prompt,
      temperature: 0.2,
      max_tokens: 2048,
    },
    {
      model_name: TWELVELABS_MODEL,
      video: { url: videoUrl },
      prompt,
      temperature: 0.2,
      max_tokens: 2048,
    },
  ];
}

/** Normalize provider task statuses into queued/processing/completed/failed. */
export function normalizeAnalyzeStatus(raw: unknown): string {
  const status = String(raw ?? "").toLowerCase();
  if (["completed", "complete", "done", "ready", "success", "succeeded"].includes(status)) {
    return "completed";
  }
  if (["failed", "failure", "error", "errored", "cancelled", "canceled"].includes(status)) {
    return "failed";
  }
  if (["queued", "pending", "created"].includes(status)) return "queued";
  return "processing";
}

/** Pull the analysis text out of a task payload (result.data first). */
export function extractAnalyzeText(data: Record<string, unknown>): string | null {
  const result = (data.result ?? {}) as Record<string, unknown>;
  const candidates: unknown[] = [
    result.data,
    (result.data as Record<string, unknown> | undefined)?.text,
    result.text,
    data.data,
    (data.data as Record<string, unknown> | undefined)?.text,
    data.text,
    data.output,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return null;
}

function extractTaskId(data: Record<string, unknown>): string {
  const nested = (data.data ?? {}) as Record<string, unknown>;
  for (const candidate of [data._id, data.id, data.task_id, nested._id, nested.id, nested.task_id]) {
    if (typeof candidate === "string" && candidate) return candidate;
  }
  return "";
}

export type TwelveLabsSubmitResult =
  | { ok: true; taskId: string; status: string }
  | { ok: false; error: string };

export type TwelveLabsTaskResult =
  | { ok: true; taskId: string; status: string; text: string | null }
  | { ok: false; error: string };

export interface TwelveLabsStatus {
  configured: boolean;
  ok: boolean;
  error: string | null;
}

async function twelvelabsFetch(
  env: Record<string, string | undefined>,
  method: string,
  path: string,
  body: unknown,
  fetchImpl: typeof fetch,
): Promise<{ res: Response; data: Record<string, unknown> } | { error: string }> {
  const key = env.TWELVELABS_API_KEY;
  if (!key) {
    return { error: "Video analysis is not configured yet (TWELVELABS_API_KEY missing)." };
  }
  let res: Response;
  try {
    res = await fetchImpl(`${TWELVELABS_BASE_URL}${path}`, {
      method,
      headers: { "content-type": "application/json", accept: "application/json", "x-api-key": key },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { error: "Video analysis service unreachable — try again in a minute." };
  }
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch { /* non-JSON body */ }
  return { res, data };
}

function providerError(status: number, data: Record<string, unknown>): string {
  if (status === 401 || status === 403) {
    return "Video analysis key rejected — check TWELVELABS_API_KEY.";
  }
  if (status === 429) return "Video analysis rate limit hit — try again later.";
  const message =
    typeof data.message === "string"
      ? data.message
      : typeof data.error === "string"
        ? data.error
        : "";
  return message
    ? `Video analysis error (${status}): ${message.slice(0, 200)}`
    : `Video analysis error (${status}).`;
}

/** Auth probe: GET /indexes with the configured key. */
export async function probeTwelveLabs(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<TwelveLabsStatus> {
  if (!twelvelabsConfigured(env)) {
    return { configured: false, ok: false, error: "TWELVELABS_API_KEY missing." };
  }
  const call = await twelvelabsFetch(env, "GET", "/indexes", undefined, fetchImpl);
  if ("error" in call) return { configured: true, ok: false, error: call.error };
  if (!call.res.ok) {
    return { configured: true, ok: false, error: providerError(call.res.status, call.data) };
  }
  return { configured: true, ok: true, error: null };
}

/** Submit an async Pegasus analysis task for an uploaded video URL. */
export async function submitTwelveLabsAnalysis(
  request: VideoAnalyzeRequest,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<TwelveLabsSubmitResult> {
  const payloads = buildAnalyzePayloads(request.videoUrl, request.prompt);
  for (let i = 0; i < payloads.length; i++) {
    const call = await twelvelabsFetch(env, "POST", "/analyze/async/tasks", payloads[i], fetchImpl);
    if ("error" in call) return { ok: false, error: call.error };
    if (call.res.ok) {
      const taskId = extractTaskId(call.data);
      if (!taskId) return { ok: false, error: "Video analysis service returned no task id." };
      return { ok: true, taskId, status: normalizeAnalyzeStatus(call.data.status) };
    }
    // Only a shape rejection (400) falls through to the next payload.
    if (call.res.status !== 400 || i === payloads.length - 1) {
      return { ok: false, error: providerError(call.res.status, call.data) };
    }
  }
  return { ok: false, error: "Video analysis error." };
}

/** Poll an async analysis task; result text comes from result.data. */
export async function getTwelveLabsAnalysis(
  taskId: string,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<TwelveLabsTaskResult> {
  const call = await twelvelabsFetch(
    env,
    "GET",
    `/analyze/async/tasks/${encodeURIComponent(taskId)}`,
    undefined,
    fetchImpl,
  );
  if ("error" in call) return { ok: false, error: call.error };
  if (!call.res.ok) return { ok: false, error: providerError(call.res.status, call.data) };
  const status = normalizeAnalyzeStatus(call.data.status);
  const text = extractAnalyzeText(call.data);
  return {
    ok: true,
    taskId: extractTaskId(call.data) || taskId,
    // A task that already carries result text is done even if the
    // provider status word is unfamiliar.
    status: text && status === "processing" ? "completed" : status,
    text,
  };
}
