import assert from "node:assert/strict";
import test from "node:test";
import {
  DEEPGRAM_LISTEN_URL,
  deepgramConfigured,
  formatSrt,
  formatVtt,
  parseDeepgramResponse,
  parseVideoTranscribeRequest,
  probeDeepgram,
  transcribeWithDeepgram,
} from "./deepgram.ts";

const BLOB_URL = "https://abc123.public.blob.vercel-storage.com/video-edit/clip.mp4";
const CONSENT = "I consent to sending this video to Deepgram for transcription.";
const ENV = { DEEPGRAM_API_KEY: "test-key-value" };

const SAMPLE = {
  metadata: { duration: 12.5 },
  results: {
    channels: [
      {
        detected_language: "en",
        alternatives: [{ transcript: "Hello world. Play ball.", confidence: 0.99 }],
      },
    ],
    utterances: [
      { start: 0.12, end: 1.5, transcript: "Hello world.", speaker: 0, confidence: 0.98 },
      { start: 61.005, end: 63.25, transcript: "Play ball.", speaker: 1, confidence: 0.97 },
    ],
  },
};

test("configured reflects DEEPGRAM_API_KEY presence", () => {
  assert.equal(deepgramConfigured(ENV), true);
  assert.equal(deepgramConfigured({}), false);
});

test("parse requires approval, Deepgram consent, and a Blob URL", () => {
  assert.ok("error" in parseVideoTranscribeRequest({ videoUrl: BLOB_URL, consent: CONSENT }));
  assert.ok("error" in parseVideoTranscribeRequest({ videoUrl: BLOB_URL, approved: true }));
  assert.ok(
    "error" in parseVideoTranscribeRequest({ videoUrl: BLOB_URL, approved: true, consent: "yes" }),
  );
  assert.ok(
    "error" in
      parseVideoTranscribeRequest({ videoUrl: "https://x.test/v.mp4", approved: true, consent: CONSENT }),
  );
  assert.deepEqual(
    parseVideoTranscribeRequest({ videoUrl: BLOB_URL, approved: true, consent: CONSENT }),
    { videoUrl: BLOB_URL },
  );
});

test("parseDeepgramResponse extracts transcript, utterances, duration", () => {
  const parsed = parseDeepgramResponse(SAMPLE);
  assert.equal(parsed.transcript, "Hello world. Play ball.");
  assert.equal(parsed.durationSeconds, 12.5);
  assert.equal(parsed.language, "en");
  assert.deepEqual(parsed.utterances[0], {
    start: 0.12, end: 1.5, transcript: "Hello world.", speaker: 0, confidence: 0.98,
  });
  assert.equal(parsed.utterances.length, 2);
  // Empty/garbage payloads degrade to an empty transcript, not a throw.
  assert.deepEqual(parseDeepgramResponse({}), {
    transcript: "", utterances: [], durationSeconds: null, language: null,
  });
});

test("SRT and VTT captions carry utterance timestamps", () => {
  const { utterances } = parseDeepgramResponse(SAMPLE);
  const srt = formatSrt(utterances);
  assert.ok(srt.startsWith("1\n00:00:00,120 --> 00:00:01,500\nHello world."));
  assert.ok(srt.includes("2\n00:01:01,005 --> 00:01:03,250\nPlay ball."));
  const vtt = formatVtt(utterances);
  assert.ok(vtt.startsWith("WEBVTT\n\n00:00:00.120 --> 00:00:01.500\nHello world."));
  assert.ok(vtt.includes("00:01:01.005 --> 00:01:03.250"));
});

test("transcribe posts {url} to Nova-3 listen with Token auth, key not in body", async () => {
  let seen: { url: string; headers: Record<string, string>; body: string } | null = null;
  const fake = async (url: string, init: RequestInit) => {
    seen = { url, headers: init.headers as Record<string, string>, body: String(init.body) };
    return new Response(JSON.stringify(SAMPLE), { status: 200 });
  };
  const result = await transcribeWithDeepgram(BLOB_URL, ENV, fake as typeof fetch);
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.transcript, "Hello world. Play ball.");
  assert.equal(seen!.url, DEEPGRAM_LISTEN_URL);
  assert.ok(seen!.url.includes("model=nova-3"));
  assert.ok(seen!.url.includes("utterances=true"));
  assert.equal(seen!.headers.authorization, "Token test-key-value");
  assert.deepEqual(JSON.parse(seen!.body), { url: BLOB_URL });
  assert.ok(!seen!.body.includes("test-key-value"));
});

test("transcribe maps auth failure; missing key never calls fetch", async () => {
  let calls = 0;
  const fake = async () => {
    calls++;
    return new Response(JSON.stringify({ err_msg: "Invalid credentials." }), { status: 401 });
  };
  const rejected = await transcribeWithDeepgram(BLOB_URL, ENV, fake as typeof fetch);
  assert.equal(rejected.ok, false);
  const missing = await transcribeWithDeepgram(BLOB_URL, {}, fake as typeof fetch);
  assert.equal(missing.ok, false);
  assert.equal(calls, 1);
});

test("probe hits GET /v1/projects and reports auth state without the key", async () => {
  let seen: { url: string; headers: Record<string, string> } | null = null;
  const okFake = async (url: string, init: RequestInit) => {
    seen = { url, headers: init.headers as Record<string, string> };
    return new Response(JSON.stringify({ projects: [] }), { status: 200 });
  };
  assert.deepEqual(await probeDeepgram(ENV, okFake as typeof fetch), {
    configured: true, ok: true, error: null,
  });
  assert.equal(seen!.url, "https://api.deepgram.com/v1/projects");
  assert.equal(seen!.headers.authorization, "Token test-key-value");

  const badFake = async () => new Response("{}", { status: 403 });
  const rejected = await probeDeepgram(ENV, badFake as typeof fetch);
  assert.equal(rejected.configured, true);
  assert.equal(rejected.ok, false);
  assert.ok(!JSON.stringify(rejected).includes("test-key-value"));

  assert.deepEqual(await probeDeepgram({}, okFake as typeof fetch), {
    configured: false, ok: false, error: "DEEPGRAM_API_KEY missing.",
  });
});
