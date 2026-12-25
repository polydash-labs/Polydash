/**
 * Hosted voice + image (OpenAI, metered through Poly credits).
 *
 * Three hosted endpoints, all behind the same config-gate pattern as
 * hosted live search (lib/credits/hosted.ts): the price vars default
 * to 0 = off, and an unpriced request 503s with a plain-language
 * message naming the var before OpenAI is ever called. Nothing is
 * faked, nothing is silently dropped. Rates below are OpenAI's
 * published list prices, verified Dec 7, 2026 against OpenAI's own
 * pricing page (developers.openai.com/api/docs/pricing/).
 *
 *   POST /api/credits/voice/transcribe — speech-to-text
 *     OpenAI POST /v1/audio/transcriptions, model gpt-4o-transcribe.
 *     The client sends { audioBase64, mimeType, durationSeconds };
 *     the server measures the audio's length from the bytes and
 *     bills ceiled minutes of the verified length (see Metering).
 *     published price is $0.006/minute, so the price var is per
 *     minute: POLYAGENT_CREDITS_STT_USD_PER_MINUTE (set 0.006).
 *     Billed minutes are ceiled. (Whisper-1 is the same $0.006/min;
 *     gpt-4o-transcribe is the better model, so it is the one used.)
 *   POST /api/credits/voice/speak — text-to-speech
 *     OpenAI POST /v1/audio/speech, model tts-1, speed 0.7–1.5.
 *     OpenAI's published TTS price is $15 per 1M characters, so the
 *     price var is per million characters:
 *     POLYAGENT_CREDITS_TTS_USD_PER_MILLION_CHARS (set 15).
 *     (gpt-4o-mini-tts was considered and passed over: it is priced
 *     per token, not per character, and the speech endpoint returns
 *     no usage object, so per-character metering could not be exact.)
 *   POST /api/credits/image/generate — "draw me X"
 *     OpenAI POST /v1/images/generations, model gpt-image-1,
 *     size 1024x1024, quality medium, n: 1. gpt-image-1 always
 *     returns b64_json. OpenAI's published price for that size and
 *     quality is $0.042 per image, so the price var is per image:
 *     POLYAGENT_CREDITS_IMAGE_USD_PER_IMAGE (set 0.042). The prompt's
 *     text tokens add ~$0.0001 and are not billed separately.
 *
 * The token markup (POLYAGENT_CREDITS_MARKUP_BPS) applies to all
 * three, and costs are ceiled to whole cents like token cost, so the
 * server never undercharges.
 *
 * Metering: reserve-then-settle, same store calls as hosted chat.
 * TTS and image costs are deterministic from the request (characters
 * / one image), so reserve == settle exactly. STT cost comes from the
 * audio length, which the server measures itself: the client reports
 * durationSeconds (from its MediaRecorder session) and the server
 * verifies it against the uploaded bytes with
 * lib/credits/audio-duration.ts before reserving anything. Billing
 * uses the verified length, and a report that disagrees with the
 * audio beyond tolerance (2 s or 10%) fails closed with a 400 —
 * nothing is reserved and OpenAI is never called. OpenAI's STT
 * response carries no duration and no usage object, so the audio
 * itself is the only ground truth, and it is the one used.
 *
 * Privacy: audio bytes and image prompts are the user's data. They are
 * forwarded to OpenAI for that one call only, never stored server-side
 * beyond the turn, never logged, and never written to the ledger (the
 * ledger records cents + request id, like hosted chat).
 */

import type { AccountStore } from "../account-store.ts";
import { verifyAudioDuration } from "./audio-duration.ts";
import { envNum } from "./constants.ts";

export const OPENAI_TRANSCRIPTIONS_URL = "https://api.openai.com/v1/audio/transcriptions";
export const STT_MODEL = "gpt-4o-transcribe";
export const OPENAI_SPEECH_URL = "https://api.openai.com/v1/audio/speech";
export const OPENAI_IMAGE_GENERATIONS_URL = "https://api.openai.com/v1/images/generations";
export const IMAGE_MODEL = "gpt-image-1";
/** gpt-image-1 speech model for read-aloud (OpenAI $15 per 1M chars). */
export const TTS_MODEL = "tts-1";

export const TTS_VOICES = ["alloy", "echo", "fable", "onyx", "nova", "shimmer"] as const;
/**
 * The desktop shipped OpenAI voice names (its BYO default is "eve").
 * Hosted read-aloud maps them to the nearest OpenAI voice so
 * existing installs keep working; new clients send OpenAI names.
 */
export const LEGACY_TTS_VOICES: Record<string, string> = { eve: "nova", ara: "shimmer", rex: "onyx" };
export const DEFAULT_TTS_VOICE = "alloy";
export const TTS_MIN_SPEED = 0.7;
export const TTS_MAX_SPEED = 1.5;
export const TTS_MAX_CHARS = 8_000;
export const IMAGE_MAX_PROMPT_CHARS = 4_000;
/** Audio the proxy will accept in one transcription: 10 MB. */
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
/** Longest single transcription the proxy will bill: 10 minutes. */
export const MAX_AUDIO_SECONDS = 600;

export const AUDIO_MIME_TYPES = new Set([
  "audio/webm",
  "audio/mp4",
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
  "audio/ogg",
]);

function audioFilename(mimeType: string): string {
  if (mimeType === "audio/mp4") return "speech.m4a";
  if (mimeType === "audio/mpeg") return "speech.mp3";
  if (mimeType === "audio/wav" || mimeType === "audio/x-wav") return "speech.wav";
  if (mimeType === "audio/ogg") return "speech.ogg";
  return "speech.webm";
}

type Env = Record<string, string | undefined>;

export interface VoiceImagePricing {
  sttUsdPerMinute: number;
  ttsUsdPerMillionChars: number;
  imageUsdPerImage: number;
  markupBps: number;
}

export function hostedVoiceImagePricing(env: Env): VoiceImagePricing {
  return {
    sttUsdPerMinute: envNum(env, "POLYAGENT_CREDITS_STT_USD_PER_MINUTE", 0),
    ttsUsdPerMillionChars: envNum(env, "POLYAGENT_CREDITS_TTS_USD_PER_MILLION_CHARS", 0),
    imageUsdPerImage: envNum(env, "POLYAGENT_CREDITS_IMAGE_USD_PER_IMAGE", 0),
    markupBps: Math.max(0, Math.trunc(envNum(env, "POLYAGENT_CREDITS_MARKUP_BPS", 0))),
  };
}

/** Whole cents for a transcription of `durationSeconds` (minutes ceiled). */
export function sttCostCents(durationSeconds: number, pricing: VoiceImagePricing): number {
  const minutes = Math.ceil(Math.max(0, durationSeconds) / 60);
  return Math.ceil(minutes * pricing.sttUsdPerMinute * (1 + pricing.markupBps / 10_000) * 100);
}

/** Whole cents to read `chars` characters aloud. */
export function ttsCostCents(chars: number, pricing: VoiceImagePricing): number {
  return Math.ceil((Math.max(0, chars) / 1_000_000) * pricing.ttsUsdPerMillionChars * (1 + pricing.markupBps / 10_000) * 100);
}

/** Whole cents for one generated image. */
export function imageCostCents(pricing: VoiceImagePricing): number {
  return Math.ceil(pricing.imageUsdPerImage * (1 + pricing.markupBps / 10_000) * 100);
}

export function sttConfigError(pricing: VoiceImagePricing): string | null {
  if (pricing.sttUsdPerMinute <= 0) {
    return "Voice input isn't set up yet — it needs a price. Set POLYAGENT_CREDITS_STT_USD_PER_MINUTE.";
  }
  return null;
}

export function ttsConfigError(pricing: VoiceImagePricing): string | null {
  if (pricing.ttsUsdPerMillionChars <= 0) {
    return "Read-aloud isn't set up yet — it needs a price. Set POLYAGENT_CREDITS_TTS_USD_PER_MILLION_CHARS.";
  }
  return null;
}

export function imageConfigError(pricing: VoiceImagePricing): string | null {
  if (pricing.imageUsdPerImage <= 0) {
    return "Image generation isn't set up yet — it needs a price. Set POLYAGENT_CREDITS_IMAGE_USD_PER_IMAGE.";
  }
  return null;
}

/**
 * "draw me X" in plain chat: a draw verb up front, or a
 * generate/create/make verb with an image noun. "Draw a conclusion"
 * and "tell me about drawing" are not draw requests. The full message
 * is the image prompt — nothing is stripped from it.
 */
export function isDrawRequest(text: string): boolean {
  const trimmed = text.trim().replace(/^(please\s+|can you\s+|could you\s+|i want\s+|i need\s+|i'd like\s+|i would like\s+)/i, "");
  if (!trimmed) return false;
  if (/^(an?|the)\s+(image|picture|photo|drawing|painting|portrait|illustration|artwork|poster|logo)\b/i.test(trimmed)) return true;
  if (/^\s*(draw|paint|sketch)\s+(me|a|an|the|us|my)\b/i.test(trimmed)) {
    // "Draw a conclusion / line / breath / map" is not a picture.
    if (/\b(conclusion|line|attention|breath|blood|comparison|distinction|map|diagram of (a|the) process)\b/i.test(trimmed)) return false;
    return true;
  }
  return /^\s*(generate|create|make)\b.*\b(image|picture|photo|drawing|painting|portrait|illustration|artwork|poster|logo)\b/i.test(trimmed) || /^\s*(generate|create|make)\s+(me|us)\s+(a|an|the)\b/i.test(trimmed);
}

export interface ParsedAudio {
  bytes: Uint8Array;
  mimeType: string;
  /** The client's reported length — verified against the bytes before billing. */
  reportedDurationSeconds: number;
}

/** Validate a transcription request body. The audio is base64 in JSON
 *  (the desktop and web clients both record with MediaRecorder and
 *  already hold the bytes); multipart upload is the OpenAI side only. */
export function parseAudioInput(body: Record<string, unknown>): { audio: ParsedAudio } | { error: string } {
  const base64 = body.audioBase64;
  if (typeof base64 !== "string" || base64.trim() === "") {
    return { error: "Send the audio as audioBase64." };
  }
  let bytes: Buffer;
  try {
    bytes = Buffer.from(base64.trim(), "base64");
  } catch {
    return { error: "The audio was not valid base64." };
  }
  if (bytes.length === 0) return { error: "That recording is empty." };
  if (bytes.length > MAX_AUDIO_BYTES) {
    return { error: "That recording is larger than 10 MB. Record a shorter clip." };
  }
  const mimeType = typeof body.mimeType === "string" ? body.mimeType.trim().toLowerCase() : "";
  if (!AUDIO_MIME_TYPES.has(mimeType)) {
    return { error: "Send the recording as WebM, MP4, MP3, WAV, or Ogg audio." };
  }
  const durationSeconds = typeof body.durationSeconds === "number" ? body.durationSeconds : NaN;
  if (!Number.isFinite(durationSeconds) || durationSeconds < 1 || durationSeconds > MAX_AUDIO_SECONDS) {
    return { error: `Send how long the recording is (durationSeconds, 1–${MAX_AUDIO_SECONDS}).` };
  }
  return { audio: { bytes: new Uint8Array(bytes), mimeType, reportedDurationSeconds: durationSeconds } };
}

export interface ParsedTts {
  text: string;
  voiceId: string;
  speed: number;
}

export function parseTtsInput(body: Record<string, unknown>): { tts: ParsedTts } | { error: string } {
  const text = typeof body.text === "string" ? body.text.replace(/\s+/g, " ").trim() : "";
  if (!text) return { error: "There is nothing to read aloud." };
  if (text.length > TTS_MAX_CHARS) {
    return { error: `Read-aloud takes at most ${TTS_MAX_CHARS.toLocaleString()} characters at a time.` };
  }
  const rawVoice = typeof body.voiceId === "string" ? body.voiceId.trim().toLowerCase() : "";
  // OpenAI voices only. The desktop's old xAI names map to the nearest
  // OpenAI voice (see LEGACY_TTS_VOICES); anything else is a plain 400
  // naming the voices that exist, never a silent substitution.
  const voiceId = rawVoice === ""
    ? DEFAULT_TTS_VOICE
    : (LEGACY_TTS_VOICES[rawVoice] ?? ((TTS_VOICES as readonly string[]).includes(rawVoice) ? rawVoice : ""));
  if (!voiceId) {
    return { error: `Unknown voice "${rawVoice}". Pick one of: ${TTS_VOICES.join(", ")}.` };
  }
  const rawSpeed = typeof body.speed === "number" ? body.speed : 1;
  const speed = Number.isFinite(rawSpeed)
    ? Math.min(TTS_MAX_SPEED, Math.max(TTS_MIN_SPEED, rawSpeed))
    : 1;
  return { tts: { text, voiceId, speed } };
}

export function parseImagePrompt(body: Record<string, unknown>): { prompt: string } | { error: string } {
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt) return { error: "Describe the image to generate." };
  if (prompt.length > IMAGE_MAX_PROMPT_CHARS) {
    return { error: "That image prompt is too long — keep it under 4,000 characters." };
  }
  return { prompt };
}

export interface HostedResult {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
}

function newRequestId(userId: string, now: number): string {
  return `req_${userId}_${now}_${Math.random().toString(36).slice(2, 10)}`;
}

function requestIdOf(body: Record<string, unknown>, userId: string, now: number): string {
  return typeof body.requestId === "string" && body.requestId.length >= 8 && body.requestId.length <= 128
    ? body.requestId
    : newRequestId(userId, now);
}

function parseSttText(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const text = (payload as { text?: unknown }).text;
  return typeof text === "string" ? text.trim() : null;
}

export interface GeneratedImage {
  mediaType: "image/png" | "image/jpeg" | "image/webp";
  dataUrl: string;
}

/** The OpenAI images response shape: data[0].b64_json (+ mime_type).
 *  gpt-image-1 always returns b64_json and defaults to PNG output, so
 *  a missing mime_type means PNG, not JPEG. Null when there is no
 *  image. (The desktop BYO draw has its own parser in imagine.ts.) */
export function generatedImageFromPayload(payload: unknown): GeneratedImage | null {
  const data = payload && typeof payload === "object" ? (payload as { data?: unknown }).data : undefined;
  const first = Array.isArray(data) ? data[0] : undefined;
  if (!first || typeof first !== "object") return null;
  const record = first as { b64_json?: unknown; mime_type?: unknown };
  if (typeof record.b64_json !== "string" || !record.b64_json.trim()) return null;
  const mediaType =
    record.mime_type === "image/jpeg" || record.mime_type === "image/webp" ? record.mime_type : "image/png";
  return { mediaType, dataUrl: `data:${mediaType};base64,${record.b64_json.trim()}` };
}

async function reserveOr402(
  store: AccountStore,
  userId: string,
  requestId: string,
  reserveCents: number,
  now: number,
): Promise<HostedResult | null> {
  const reserved = await store.reserveCredits(userId, requestId, reserveCents, now);
  if (reserved.ok) return null;
  return {
    ok: false,
    status: 402,
    body: {
      error: "Not enough Poly credits to reserve this. Top up to continue.",
      balanceCents: reserved.balanceAfterCents,
      reserveCents,
    },
  };
}

export async function runHostedTranscribe(
  store: AccountStore,
  env: Env,
  userId: string,
  body: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<HostedResult> {
  const apiKey = env.POLYAGENT_OPENAI_API_KEY;
  if (!apiKey) {
    return { ok: false, status: 503, body: { error: "Hosted voice isn't configured. Set POLYAGENT_OPENAI_API_KEY." } };
  }
  const pricing = hostedVoiceImagePricing(env);
  const configError = sttConfigError(pricing);
  if (configError) return { ok: false, status: 503, body: { error: configError } };
  const parsed = parseAudioInput(body);
  if ("error" in parsed) return { ok: false, status: 400, body: { error: parsed.error } };
  const { audio } = parsed;
  // Billing uses the audio's own length, not the client's claim:
  // measure it from the bytes first, and fail closed on a mismatch
  // before any credits move.
  const verified = verifyAudioDuration(audio.bytes, audio.mimeType, audio.reportedDurationSeconds);
  if ("error" in verified) return { ok: false, status: 400, body: { error: verified.error } };
  const durationSeconds = verified.durationSeconds;
  const reserveCents = sttCostCents(durationSeconds, pricing);
  const requestId = requestIdOf(body, userId, now);
  const refused = await reserveOr402(store, userId, requestId, reserveCents, now);
  if (refused) return refused;
  let response: Response;
  try {
    const form = new FormData();
    form.append("model", STT_MODEL);
    form.append("language", "en");
    form.append("file", new Blob([audio.bytes as BlobPart], { type: audio.mimeType }), audioFilename(audio.mimeType));
    response = await fetchImpl(OPENAI_TRANSCRIPTIONS_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}` },
      body: form,
    });
  } catch {
    await store.releaseReserve(userId, requestId, reserveCents, now);
    return { ok: false, status: 502, body: { error: "Could not reach OpenAI. Your credits were not spent." } };
  }
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    await store.releaseReserve(userId, requestId, reserveCents, now);
    return { ok: false, status: 502, body: { error: `Transcription failed (${response.status}). Your credits were not spent.` } };
  }
  const text = parseSttText(payload);
  if (text === null) {
    await store.releaseReserve(userId, requestId, reserveCents, now);
    return { ok: false, status: 502, body: { error: "OpenAI returned a transcription with no text. Your credits were not spent." } };
  }
  // The provider did the work even when nothing was heard, so the
  // reserve settles — the client says "No speech was heard" for "".
  const settled = await store.settleCredits(userId, requestId, reserveCents, reserveCents, now, {
    kind: "transcribe", model: STT_MODEL,
  });
  return {
    ok: true,
    status: 200,
    body: {
      ok: true,
      text,
      durationSeconds,
      reportedDurationSeconds: audio.reportedDurationSeconds,
      billedMinutes: Math.ceil(durationSeconds / 60),
      costCents: reserveCents,
      balanceCents: settled.balanceAfterCents,
      requestId,
    },
  };
}

export async function runHostedSpeak(
  store: AccountStore,
  env: Env,
  userId: string,
  body: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<HostedResult> {
  const apiKey = env.POLYAGENT_OPENAI_API_KEY;
  if (!apiKey) {
    return { ok: false, status: 503, body: { error: "Hosted voice isn't configured. Set POLYAGENT_OPENAI_API_KEY." } };
  }
  const pricing = hostedVoiceImagePricing(env);
  const configError = ttsConfigError(pricing);
  if (configError) return { ok: false, status: 503, body: { error: configError } };
  const parsed = parseTtsInput(body);
  if ("error" in parsed) return { ok: false, status: 400, body: { error: parsed.error } };
  const { tts } = parsed;
  const reserveCents = ttsCostCents(tts.text.length, pricing);
  const requestId = requestIdOf(body, userId, now);
  const refused = await reserveOr402(store, userId, requestId, reserveCents, now);
  if (refused) return refused;
  let response: Response;
  try {
    response = await fetchImpl(OPENAI_SPEECH_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: TTS_MODEL, input: tts.text, voice: tts.voiceId, speed: tts.speed }),
    });
  } catch {
    await store.releaseReserve(userId, requestId, reserveCents, now);
    return { ok: false, status: 502, body: { error: "Could not reach OpenAI. Your credits were not spent." } };
  }
  if (!response.ok) {
    await store.releaseReserve(userId, requestId, reserveCents, now);
    return { ok: false, status: 502, body: { error: `Read-aloud failed (${response.status}). Your credits were not spent.` } };
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length === 0) {
    await store.releaseReserve(userId, requestId, reserveCents, now);
    return { ok: false, status: 502, body: { error: "OpenAI returned no audio. Your credits were not spent." } };
  }
  const settled = await store.settleCredits(userId, requestId, reserveCents, reserveCents, now, {
    kind: "speak", model: TTS_MODEL,
  });
  let audioBase64 = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    audioBase64 += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return {
    ok: true,
    status: 200,
    body: {
      ok: true,
      audioBase64: Buffer.from(audioBase64, "binary").toString("base64"),
      mimeType: response.headers.get("content-type")?.split(";")[0].trim() || "audio/mpeg",
      chars: tts.text.length,
      costCents: reserveCents,
      balanceCents: settled.balanceAfterCents,
      requestId,
    },
  };
}

export async function runHostedImage(
  store: AccountStore,
  env: Env,
  userId: string,
  body: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
  now = Date.now(),
): Promise<HostedResult> {
  const apiKey = env.POLYAGENT_OPENAI_API_KEY;
  if (!apiKey) {
    return { ok: false, status: 503, body: { error: "Image generation isn't configured. Set POLYAGENT_OPENAI_API_KEY." } };
  }
  const pricing = hostedVoiceImagePricing(env);
  const configError = imageConfigError(pricing);
  if (configError) return { ok: false, status: 503, body: { error: configError } };
  const parsed = parseImagePrompt(body);
  if ("error" in parsed) return { ok: false, status: 400, body: { error: parsed.error } };
  const reserveCents = imageCostCents(pricing);
  const requestId = requestIdOf(body, userId, now);
  const refused = await reserveOr402(store, userId, requestId, reserveCents, now);
  if (refused) return refused;
  let response: Response;
  try {
    response = await fetchImpl(OPENAI_IMAGE_GENERATIONS_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      // gpt-image-1 always returns b64_json; quality medium at
      // 1024x1024 is the $0.042/image price in the module header.
      body: JSON.stringify({ model: IMAGE_MODEL, prompt: parsed.prompt, n: 1, size: "1024x1024", quality: "medium" }),
    });
  } catch {
    await store.releaseReserve(userId, requestId, reserveCents, now);
    return { ok: false, status: 502, body: { error: "Could not reach OpenAI. Your credits were not spent." } };
  }
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    await store.releaseReserve(userId, requestId, reserveCents, now);
    return { ok: false, status: 502, body: { error: `Image generation failed (${response.status}). Your credits were not spent.` } };
  }
  const image = generatedImageFromPayload(payload);
  if (!image) {
    await store.releaseReserve(userId, requestId, reserveCents, now);
    return { ok: false, status: 502, body: { error: "OpenAI returned an image response with no image data. Your credits were not spent." } };
  }
  const settled = await store.settleCredits(userId, requestId, reserveCents, reserveCents, now, {
    kind: "image", model: IMAGE_MODEL,
  });
  return {
    ok: true,
    status: 200,
    body: {
      ok: true,
      image,
      costCents: reserveCents,
      balanceCents: settled.balanceAfterCents,
      requestId,
    },
  };
}
