/**
 * Hosted voice + image for the desktop app (Poly credits, no BYO key).
 *
 * When the desktop has no stored xAI key, voice and image go through
 * the Poly proxy instead of api.x.ai — the same hosted path as
 * chat (see ./hosted.ts). The Poly session token is the
 * credential; the server xAI key never leaves the server.
 *
 *   POST /api/credits/voice/transcribe { audioBase64, mimeType, durationSeconds }
 *     → { text, costCents, balanceCents }. Billed per minute of audio.
 *   POST /api/credits/voice/speak { text, voiceId, speed }
 *     → { audioBase64, mimeType, chars, costCents, balanceCents }.
 *     Billed per million characters. The audio is played locally and
 *     never written to disk.
 *   POST /api/credits/image/generate { prompt }
 *     → { image: { mediaType, dataUrl }, costCents, balanceCents }.
 *     One flat price per image.
 *
 * All three are off until their price is configured server-side: the
 * proxy 503s with a plain-language "isn't set up yet" message naming
 * the env var, which is surfaced as-is. A 402 means the reserve
 * failed and nothing was charged. Hands-free (the realtime voice
 * session in ./voice.ts) stays BYO-only — the realtime socket needs a
 * client secret minted from a key, and the proxy does not mint one.
 */

import {
  hostedErrorMessage,
  hostedRoot,
  InsufficientBalanceError,
} from "./hosted";
import type { ImageAttachment } from "./images";

/** The hosted speech-to-text route. */
export const HOSTED_TRANSCRIBE_PATH = "/api/credits/voice/transcribe";
/** The hosted text-to-speech route. */
export const HOSTED_SPEAK_PATH = "/api/credits/voice/speak";
/** The hosted image-generation route. */
export const HOSTED_IMAGE_PATH = "/api/credits/image/generate";

export function hostedVoiceUrl(baseUrl: string, path: string): string {
  return `${hostedRoot(baseUrl)}${path}`;
}

/**
 * "draw me X" in plain chat — the same rule as the server
 * (apps/polyagent-web/lib/credits/voice-image.ts): a draw verb up
 * front, or a generate/create/make verb with an image noun. "Draw a
 * conclusion" and "tell me about drawing" are not draw requests.
 */
export function isDrawRequest(text: string): boolean {
  const trimmed = text.trim().replace(/^(please\s+|can you\s+|could you\s+|i want\s+|i need\s+|i'd like\s+|i would like\s+)/i, "");
  if (!trimmed) return false;
  if (/^(an?|the)\s+(image|picture|photo|drawing|painting|portrait|illustration|artwork|poster|logo)\b/i.test(trimmed)) return true;
  if (/^\s*(draw|paint|sketch)\s+(me|a|an|the|us|my)\b/i.test(trimmed)) {
    if (/\b(conclusion|line|attention|breath|blood|comparison|distinction|map|diagram of (a|the) process)\b/i.test(trimmed)) return false;
    return true;
  }
  return /^\s*(generate|create|make)\b.*\b(image|picture|photo|drawing|painting|portrait|illustration|artwork|poster|logo)\b/i.test(trimmed) || /^\s*(generate|create|make)\s+(me|us)\s+(a|an|the)\b/i.test(trimmed);
}

/** A recorded Blob as base64 (no data-URL prefix). */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export interface HostedTranscribeResult {
  text: string;
  costCents: number;
  balanceCents: number;
}

export interface HostedSpeakResult {
  audioBase64: string;
  mimeType: string;
  chars: number;
  costCents: number;
  balanceCents: number;
}

export interface HostedImageResult {
  image: ImageAttachment;
  costCents: number;
  balanceCents: number;
}

function centsFrom(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

async function hostedVoiceError(status: number, response: Response): Promise<Error> {
  if (status === 402) return new InsufficientBalanceError();
  const text = await response.text().catch(() => "");
  return new Error(hostedErrorMessage(status, text));
}

function parseHostedTranscribe(body: unknown): HostedTranscribeResult {
  if (!body || typeof body !== "object") throw new Error("The hosted transcription had no text.");
  const record = body as Record<string, unknown>;
  const costCents = centsFrom(record.costCents);
  const balanceCents = centsFrom(record.balanceCents);
  if (typeof record.text !== "string" || costCents == null || balanceCents == null) {
    throw new Error("The hosted transcription reply was incomplete.");
  }
  return { text: record.text, costCents, balanceCents };
}

function parseHostedSpeak(body: unknown): HostedSpeakResult {
  if (!body || typeof body !== "object") throw new Error("The hosted read-aloud had no audio.");
  const record = body as Record<string, unknown>;
  const costCents = centsFrom(record.costCents);
  const balanceCents = centsFrom(record.balanceCents);
  const chars = centsFrom(record.chars);
  if (typeof record.audioBase64 !== "string" || !record.audioBase64.trim() || costCents == null || balanceCents == null || chars == null) {
    throw new Error("The hosted read-aloud reply was incomplete.");
  }
  return {
    audioBase64: record.audioBase64,
    mimeType: typeof record.mimeType === "string" && record.mimeType ? record.mimeType : "audio/mpeg",
    chars,
    costCents,
    balanceCents,
  };
}

function parseHostedImage(body: unknown): HostedImageResult {
  if (!body || typeof body !== "object") throw new Error("The hosted image reply was incomplete.");
  const record = body as Record<string, unknown>;
  const costCents = centsFrom(record.costCents);
  const balanceCents = centsFrom(record.balanceCents);
  const image = record.image as { mediaType?: unknown; dataUrl?: unknown } | undefined;
  if (
    !image ||
    typeof image !== "object" ||
    (image.mediaType !== "image/png" && image.mediaType !== "image/jpeg" && image.mediaType !== "image/webp") ||
    typeof image.dataUrl !== "string" ||
    !image.dataUrl.startsWith(`data:${image.mediaType};base64,`) ||
    costCents == null ||
    balanceCents == null
  ) {
    throw new Error("The hosted image reply was incomplete.");
  }
  return { image: { mediaType: image.mediaType, dataUrl: image.dataUrl }, costCents, balanceCents };
}

export async function transcribeHostedAudio(input: {
  baseUrl: string;
  sessionToken: string;
  audio: Blob;
  durationSeconds?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<HostedTranscribeResult> {
  if (!input.sessionToken) throw new Error("Sign in to use hosted voice, or add an xAI API key in Settings.");
  const durationSeconds = input.durationSeconds;
  if (!Number.isFinite(durationSeconds) || (durationSeconds as number) < 1) {
    throw new Error("Could not measure how long you spoke — try again.");
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const audioBase64 = await blobToBase64(input.audio);
  const response = await fetchImpl(hostedVoiceUrl(input.baseUrl, HOSTED_TRANSCRIBE_PATH), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      audioBase64,
      mimeType: input.audio.type || "audio/webm",
      durationSeconds,
    }),
    signal: input.signal,
  });
  if (!response.ok) throw await hostedVoiceError(response.status, response);
  return parseHostedTranscribe(await response.json().catch(() => null));
}

export async function speakHostedText(input: {
  baseUrl: string;
  sessionToken: string;
  text: string;
  voiceId?: string;
  speed?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<HostedSpeakResult> {
  if (!input.sessionToken) throw new Error("Sign in to use hosted read-aloud, or add an xAI API key in Settings.");
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl(hostedVoiceUrl(input.baseUrl, HOSTED_SPEAK_PATH), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ text: input.text, voiceId: input.voiceId, speed: input.speed }),
    signal: input.signal,
  });
  if (!response.ok) throw await hostedVoiceError(response.status, response);
  return parseHostedSpeak(await response.json().catch(() => null));
}

export async function generateHostedImage(input: {
  baseUrl: string;
  sessionToken: string;
  prompt: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<HostedImageResult> {
  if (!input.sessionToken) throw new Error("Sign in to generate images with Poly credits, or add an xAI API key in Settings.");
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl(hostedVoiceUrl(input.baseUrl, HOSTED_IMAGE_PATH), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ prompt: input.prompt }),
    signal: input.signal,
  });
  if (!response.ok) throw await hostedVoiceError(response.status, response);
  return parseHostedImage(await response.json().catch(() => null));
}
