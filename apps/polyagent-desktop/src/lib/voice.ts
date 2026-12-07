/**
 * xAI voice. Shapes follow the current voice docs:
 * POST /v1/stt model grok-voice-transcribe-2.0,
 * POST /v1/tts voice_id eve and speed 0.7–1.5,
 * wss://api.x.ai/v1/realtime?model=grok-voice-latest (alias of grok-voice-3.0).
 * Browsers cannot set an Authorization header on WebSocket, so a hands-free
 * session mints POST /v1/realtime/client_secrets and connects with the
 * xai-client-secret subprotocol. The long-lived key stays off the socket.
 *
 * Models page prices: speech-to-text $0.10/hr REST ($0.20/hr streaming),
 * text-to-speech $15 per 1M characters, speech-to-speech grok-voice-3.0
 * $0.08 per minute plus $0.004 per text input.
 */

import { classifyToolCall } from "./approvals";
import type { ToolDefinition } from "./router";

export const STT_URL = "https://api.x.ai/v1/stt";
export const STT_MODEL = "grok-voice-transcribe-2.0";
export const TTS_URL = "https://api.x.ai/v1/tts";
export const REALTIME_MODEL = "grok-voice-latest";
export const REALTIME_URL = `wss://api.x.ai/v1/realtime?model=${REALTIME_MODEL}`;
export const CLIENT_SECRETS_URL = "https://api.x.ai/v1/realtime/client_secrets";
export const DEFAULT_VOICE = "eve";
export const VOICE_CHOICES = ["eve", "ara", "rex"] as const;
export const MIN_SPEED = 0.7;
export const MAX_SPEED = 1.5;

export const DENIED_TOOL_TEXT = "The user denied this action. Do not retry it. Explain what you would have done.";

export function clampSpeed(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, value));
}

export function normalizeVoice(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (/^[a-z0-9_-]{1,64}$/.test(trimmed)) return trimmed;
  return DEFAULT_VOICE;
}

export function audioConstraints(deviceId: string): MediaTrackConstraints {
  const audio: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true };
  if (deviceId.trim()) audio.deviceId = { exact: deviceId.trim() };
  return audio;
}

export function buildTtsRequest(input: { text: string; voiceId?: string; speed?: number }): { url: string; body: Record<string, unknown> } {
  const text = input.text.replace(/\s+/g, " ").trim().slice(0, 8_000);
  if (!text) throw new Error("There is nothing to read aloud.");
  return {
    url: TTS_URL,
    body: {
      text,
      voice_id: normalizeVoice(input.voiceId || DEFAULT_VOICE),
      language: "en",
      speed: clampSpeed(input.speed ?? 1),
    },
  };
}

export function parseTranscript(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const text = (body as { text?: unknown }).text;
  return typeof text === "string" ? text.trim() : "";
}

export async function transcribeAudio(input: {
  apiKey: string;
  audio: Blob;
  filename?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<string> {
  const form = new FormData();
  form.append("model", STT_MODEL);
  form.append("language", "en");
  form.append("format", "true");
  form.append("file", input.audio, input.filename || "speech.webm");
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl(STT_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${input.apiKey}` },
    body: form,
    signal: input.signal,
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(text ? `Transcription failed (${response.status}).` : `Transcription failed (${response.status}).`);
  }
  return parseTranscript(await response.json());
}

export function parseClientSecret(body: unknown): string {
  if (!body || typeof body !== "object") throw new Error("The voice session did not return a client secret.");
  const secret = (body as { secret?: { value?: unknown } }).secret;
  const value = secret && typeof secret.value === "string" ? secret.value.trim() : "";
  if (!value) throw new Error("The voice session did not return a client secret.");
  return value;
}

export function realtimeSubprotocol(token: string): string {
  return `xai-client-secret.${token}`;
}

export async function mintClientSecret(input: { apiKey: string; fetchImpl?: typeof fetch; signal?: AbortSignal }): Promise<string> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl(CLIENT_SECRETS_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ expires_after: { seconds: 300 } }),
    signal: input.signal,
  });
  if (!response.ok) throw new Error(`Could not start a voice session (${response.status}).`);
  return parseClientSecret(await response.json());
}

export function buildSessionUpdate(input: {
  voice: string;
  instructions: string;
  tools: ToolDefinition[];
  webSearch: boolean;
  xSearch: boolean;
}): Record<string, unknown> {
  const tools: Array<Record<string, unknown>> = [];
  if (input.webSearch) tools.push({ type: "web_search" });
  if (input.xSearch) tools.push({ type: "x_search" });
  for (const tool of input.tools) {
    tools.push({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    });
  }
  return {
    type: "session.update",
    session: {
      voice: normalizeVoice(input.voice),
      instructions: input.instructions,
      turn_detection: { type: "server_vad" },
      audio: {
        input: { format: { type: "audio/pcm", rate: 24000 } },
        output: { format: { type: "audio/pcm", rate: 24000 } },
      },
      tools,
    },
  };
}

export function appendAudioEvent(pcm16Base64: string): Record<string, unknown> {
  return { type: "input_audio_buffer.append", audio: pcm16Base64 };
}

export interface VoiceFunctionCall {
  name: string;
  callId: string;
  arguments: string;
}

export function functionCallFromEvent(event: unknown): VoiceFunctionCall | null {
  if (!event || typeof event !== "object") return null;
  const record = event as { type?: unknown; name?: unknown; call_id?: unknown; arguments?: unknown };
  if (record.type !== "response.function_call_arguments.done") return null;
  const name = typeof record.name === "string" ? record.name.trim() : "";
  const callId = typeof record.call_id === "string" ? record.call_id : "";
  if (!name || !callId) return null;
  const args = typeof record.arguments === "string" && record.arguments.trim() ? record.arguments : "{}";
  return { name, callId, arguments: args };
}

export function continuationEvents(outputs: Array<{ callId: string; output: string }>): Array<Record<string, unknown>> {
  return [
    ...outputs.map((item) => ({
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: item.callId, output: item.output },
    })),
    { type: "response.create" },
  ];
}

export type VoiceEffect =
  | { type: "audio"; pcm16Base64: string }
  | { type: "user"; text: string }
  | { type: "assistant"; text: string }
  | { type: "tool"; call: VoiceFunctionCall }
  | { type: "done" }
  | { type: "ignore" };

export function effectFromVoiceEvent(event: unknown): VoiceEffect {
  if (!event || typeof event !== "object") return { type: "ignore" };
  const record = event as Record<string, unknown>;
  const type = typeof record.type === "string" ? record.type : "";
  if (type === "response.output_audio.delta" && typeof record.delta === "string") {
    return { type: "audio", pcm16Base64: record.delta };
  }
  if (type === "conversation.item.input_audio_transcription.updated") {
    const text = stringField(record, "transcript") || stringField(record, "text") || stringField(record, "delta");
    return text ? { type: "user", text } : { type: "ignore" };
  }
  if (type === "response.output_audio_transcript.delta" || type === "response.audio_transcript.delta") {
    const text = stringField(record, "delta") || stringField(record, "transcript");
    return text ? { type: "assistant", text } : { type: "ignore" };
  }
  if (type === "response.output_audio_transcript.done" || type === "response.audio_transcript.done") {
    const text = stringField(record, "transcript") || stringField(record, "text");
    return text ? { type: "assistant", text } : { type: "ignore" };
  }
  const call = functionCallFromEvent(event);
  if (call) return { type: "tool", call };
  if (type === "response.done") return { type: "done" };
  return { type: "ignore" };
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value : "";
}

export async function settleVoiceCall(input: {
  call: VoiceFunctionCall;
  approve: (name: string, args: Record<string, unknown>) => Promise<boolean>;
  execute: (call: VoiceFunctionCall, args: Record<string, unknown>) => Promise<string>;
}): Promise<{ output: string; executed: boolean }> {
  let args: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(input.call.arguments || "{}") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
  } catch {
    return { output: "Tool arguments were not valid JSON.", executed: false };
  }
  const decision = classifyToolCall({ name: input.call.name, arguments: args });
  if (decision.requiresApproval) {
    const allowed = await input.approve(input.call.name, args);
    if (!allowed) return { output: DENIED_TOOL_TEXT, executed: false };
  }
  const output = await input.execute(input.call, args);
  return { output, executed: true };
}

export function pcm16Base64ToFloat32(value: string): Float32Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const pcm = new Int16Array(bytes.buffer);
  const samples = new Float32Array(pcm.length);
  for (let index = 0; index < pcm.length; index += 1) samples[index] = (pcm[index] ?? 0) / 32768;
  return samples;
}

export function noteVoiceEffect(pending: VoiceFunctionCall[], effect: VoiceEffect): { pending: VoiceFunctionCall[]; flush: boolean } {
  if (effect.type === "tool") return { pending: [...pending, effect.call], flush: false };
  if (effect.type === "done") return { pending, flush: pending.length > 0 };
  return { pending, flush: false };
}

export function floatToPcm16Base64(samples: Float32Array): string {
  const pcm = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = Math.max(-1, Math.min(1, samples[index] ?? 0));
    pcm[index] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
  }
  const bytes = new Uint8Array(pcm.buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export function downsample(input: Float32Array, inputRate: number, outputRate: number): Float32Array {
  if (outputRate <= 0 || inputRate <= outputRate) return input;
  const ratio = inputRate / outputRate;
  const length = Math.floor(input.length / ratio);
  const output = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    const start = Math.floor(index * ratio);
    const end = Math.min(input.length, Math.floor((index + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let sample = start; sample < end; sample += 1) {
      sum += input[sample] ?? 0;
      count += 1;
    }
    output[index] = count ? sum / count : 0;
  }
  return output;
}
