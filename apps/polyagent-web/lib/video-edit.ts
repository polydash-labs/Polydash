/**
 * Shotstack video editing for Polyagent chat.
 * Pure spec/timeline helpers + server submit/poll. The API key comes
 * from env SHOTSTACK_API_KEY and is never logged or returned.
 */

export const VIDEO_EDIT_ASPECTS = ["9:16", "1:1", "4:5", "16:9"] as const;
export type VideoEditAspect = (typeof VIDEO_EDIT_ASPECTS)[number];

export const VIDEO_UPLOAD_MAX_BYTES = 200 * 1024 * 1024; // 200 MB
export const VIDEO_UPLOAD_TYPES = [
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-m4v",
] as const;
export const VIDEO_EDIT_DAILY_CAP = 10;
export const VIDEO_EDIT_MAX_SECONDS = 600;

export interface VideoEditSpec {
  sourceUrl: string;
  trimStart: number;
  trimEnd: number | null;
  caption: string;
  title: string;
  aspect: VideoEditAspect;
}

export function shotstackConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.SHOTSTACK_API_KEY);
}

export function parseVideoEditSpec(body: Record<string, unknown>): { spec: VideoEditSpec } | { error: string } {
  const sourceUrl = typeof body.sourceUrl === "string" ? body.sourceUrl.trim() : "";
  let url: URL;
  try {
    url = new URL(sourceUrl);
  } catch {
    return { error: "Upload a video first." };
  }
  if (url.protocol !== "https:") return { error: "Video source must be an https URL." };
  const trimStart = Number(body.trimStart ?? 0);
  const trimEndRaw = body.trimEnd;
  const trimEnd = trimEndRaw === null || trimEndRaw === undefined || trimEndRaw === "" ? null : Number(trimEndRaw);
  if (!Number.isFinite(trimStart) || trimStart < 0 || trimStart > VIDEO_EDIT_MAX_SECONDS) {
    return { error: "Trim start must be between 0 and 600 seconds." };
  }
  if (trimEnd !== null && (!Number.isFinite(trimEnd) || trimEnd <= trimStart || trimEnd - trimStart > VIDEO_EDIT_MAX_SECONDS)) {
    return { error: "Trim end must be after trim start (max 10 minutes of clip)." };
  }
  const aspect = VIDEO_EDIT_ASPECTS.includes(body.aspect as VideoEditAspect)
    ? (body.aspect as VideoEditAspect)
    : "9:16";
  const caption = typeof body.caption === "string" ? body.caption.trim().slice(0, 120) : "";
  const title = typeof body.title === "string" ? body.title.trim().slice(0, 80) : "";
  return { spec: { sourceUrl, trimStart, trimEnd, caption, title, aspect } };
}

/** Build the Shotstack Edit JSON from an approved spec. */
export function buildShotstackTimeline(spec: VideoEditSpec, durationSeconds?: number) {
  const length =
    spec.trimEnd !== null
      ? spec.trimEnd - spec.trimStart
      : Math.max(1, Math.min(VIDEO_EDIT_MAX_SECONDS, (durationSeconds ?? 30) - spec.trimStart));
  const tracks: Array<{ clips: Array<Record<string, unknown>> }> = [];
  if (spec.title) {
    tracks.push({
      clips: [
        {
          asset: { type: "title", text: spec.title, style: "minimal", size: "medium", position: "top" },
          start: 0,
          length: Math.min(3, length),
        },
      ],
    });
  }
  if (spec.caption) {
    tracks.push({
      clips: [
        {
          asset: { type: "title", text: spec.caption, style: "minimal", size: "small", position: "bottom" },
          start: 0,
          length,
        },
      ],
    });
  }
  tracks.push({
    clips: [
      {
        asset: { type: "video", src: spec.sourceUrl, trim: spec.trimStart },
        start: 0,
        length,
        fit: "cover",
      },
    ],
  });
  return {
    timeline: { background: "#000000", tracks },
    output: { format: "mp4", resolution: "hd", aspectRatio: spec.aspect },
  };
}

function shotstackBase(env: Record<string, string | undefined>): string {
  return env.SHOTSTACK_ENV === "sandbox"
    ? "https://api.shotstack.io/edit/stage"
    : "https://api.shotstack.io/edit/v1";
}

export type ShotstackResult =
  | { ok: true; renderId: string; status: string; url: string | null }
  | { ok: false; error: string };

async function shotstackCall(
  env: Record<string, string | undefined>,
  method: string,
  path: string,
  body?: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<ShotstackResult> {
  const key = env.SHOTSTACK_API_KEY;
  if (!key) return { ok: false, error: "Video editing is not configured yet (SHOTSTACK_API_KEY missing)." };
  let res: Response;
  try {
    res = await fetchImpl(`${shotstackBase(env)}${path}`, {
      method,
      headers: { "content-type": "application/json", accept: "application/json", "x-api-key": key },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { ok: false, error: "Video editor unreachable — try again in a minute." };
  }
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch { /* non-JSON */ }
  if (res.status === 401 || res.status === 403) {
    return { ok: false, error: "Video editor key rejected — check SHOTSTACK_API_KEY." };
  }
  if (!res.ok) return { ok: false, error: `Video editor error (${res.status}).` };
  const response = (data.response ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    renderId: String(response.id ?? ""),
    status: String(response.status ?? "queued"),
    url: typeof response.url === "string" ? response.url : null,
  };
}

export function submitShotstackRender(
  spec: VideoEditSpec,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<ShotstackResult> {
  return shotstackCall(env, "POST", "/render", buildShotstackTimeline(spec), fetchImpl);
}

export function getShotstackRender(
  renderId: string,
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<ShotstackResult> {
  return shotstackCall(env, "GET", `/render/${encodeURIComponent(renderId)}`, undefined, fetchImpl);
}
