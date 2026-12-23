import assert from "node:assert/strict";
import test from "node:test";
import {
  TWELVELABS_BASE_URL,
  buildAnalyzePayloads,
  getTwelveLabsAnalysis,
  isBlobVideoUrl,
  parseVideoAnalyzeRequest,
  probeTwelveLabs,
  submitTwelveLabsAnalysis,
  twelvelabsConfigured,
} from "./twelvelabs.ts";

const BLOB_URL = "https://abc123.public.blob.vercel-storage.com/video-edit/clip.mp4";
const CONSENT = "I consent to sending this video to TwelveLabs for AI analysis.";
const ENV = { TWELVELABS_API_KEY: "test-key-value" };

test("configured reflects TWELVELABS_API_KEY presence", () => {
  assert.equal(twelvelabsConfigured(ENV), true);
  assert.equal(twelvelabsConfigured({}), false);
});

test("only https Blob URLs are analyzable", () => {
  assert.equal(isBlobVideoUrl(BLOB_URL), true);
  assert.equal(isBlobVideoUrl("http://abc.public.blob.vercel-storage.com/v.mp4"), false);
  assert.equal(isBlobVideoUrl("https://evil.test/v.mp4"), false);
  assert.equal(isBlobVideoUrl("https://blob.vercel-storage.com.evil.test/v.mp4"), false);
  assert.equal(isBlobVideoUrl("not a url"), false);
});

test("parse requires approval, TwelveLabs consent, and a Blob URL", () => {
  assert.ok("error" in parseVideoAnalyzeRequest({ videoUrl: BLOB_URL, consent: CONSENT }));
  assert.ok("error" in parseVideoAnalyzeRequest({ videoUrl: BLOB_URL, approved: true }));
  assert.ok(
    "error" in parseVideoAnalyzeRequest({ videoUrl: BLOB_URL, approved: true, consent: "yes" }),
  );
  assert.ok(
    "error" in
      parseVideoAnalyzeRequest({ videoUrl: "https://x.test/v.mp4", approved: true, consent: CONSENT }),
  );
  const ok = parseVideoAnalyzeRequest({
    videoUrl: BLOB_URL, approved: true, consent: CONSENT, question: "  What happens?  ",
  });
  assert.ok("request" in ok);
  if ("request" in ok) {
    assert.equal(ok.request.videoUrl, BLOB_URL);
    assert.equal(ok.request.prompt, "What happens?");
  }
  const defaulted = parseVideoAnalyzeRequest({ videoUrl: BLOB_URL, approved: true, consent: CONSENT });
  assert.ok("request" in defaulted);
  if ("request" in defaulted) assert.ok(defaulted.request.prompt.length > 0);
});

test("payload shapes: prompt_v_2 first, then prompt string, then bare video url", () => {
  const [primary, second, third] = buildAnalyzePayloads(BLOB_URL, "Q?");
  assert.equal(primary.model_name, "pegasus1.5");
  assert.deepEqual(primary.video, { type: "url", url: BLOB_URL });
  assert.deepEqual(primary.prompt_v_2, { input_text: "Q?" });
  assert.equal(primary.temperature, 0.2);
  assert.equal(primary.max_tokens, 2048);
  assert.equal(second.prompt, "Q?");
  assert.deepEqual(second.video, { type: "url", url: BLOB_URL });
  assert.equal(third.prompt, "Q?");
  assert.deepEqual(third.video, { url: BLOB_URL });
});

test("submit posts primary shape with x-api-key header, key never in body", async () => {
  let seen: { url: string; headers: Record<string, string>; body: string } | null = null;
  const fake = async (url: string, init: RequestInit) => {
    seen = { url, headers: init.headers as Record<string, string>, body: String(init.body) };
    return new Response(JSON.stringify({ _id: "task1", status: "pending" }), { status: 201 });
  };
  const result = await submitTwelveLabsAnalysis(
    { videoUrl: BLOB_URL, prompt: "Q?" },
    ENV,
    fake as typeof fetch,
  );
  assert.deepEqual(result, { ok: true, taskId: "task1", status: "queued" });
  assert.equal(seen!.url, `${TWELVELABS_BASE_URL}/analyze/async/tasks`);
  assert.equal(seen!.headers["x-api-key"], "test-key-value");
  assert.ok(!seen!.body.includes("test-key-value"));
  assert.equal(JSON.parse(seen!.body).prompt_v_2.input_text, "Q?");
});

test("submit falls back through shapes only on 400", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const fake = async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    if (bodies.length < 3) {
      return new Response(JSON.stringify({ message: "bad shape" }), { status: 400 });
    }
    return new Response(JSON.stringify({ id: "task2", status: "processing" }), { status: 200 });
  };
  const result = await submitTwelveLabsAnalysis(
    { videoUrl: BLOB_URL, prompt: "Q?" },
    ENV,
    fake as typeof fetch,
  );
  assert.deepEqual(result, { ok: true, taskId: "task2", status: "processing" });
  assert.equal(bodies.length, 3);
  assert.ok("prompt_v_2" in bodies[0]);
  assert.equal(bodies[1].prompt, "Q?");
  assert.deepEqual(bodies[2].video, { url: BLOB_URL });
});

test("submit does not fall back on auth failure; missing key is honest", async () => {
  let calls = 0;
  const fake = async () => {
    calls++;
    return new Response(JSON.stringify({ message: "unauthorized" }), { status: 401 });
  };
  const rejected = await submitTwelveLabsAnalysis(
    { videoUrl: BLOB_URL, prompt: "Q?" },
    ENV,
    fake as typeof fetch,
  );
  assert.equal(rejected.ok, false);
  assert.equal(calls, 1);
  const missing = await submitTwelveLabsAnalysis(
    { videoUrl: BLOB_URL, prompt: "Q?" },
    {},
    fake as typeof fetch,
  );
  assert.equal(missing.ok, false);
  assert.equal(calls, 1);
});

test("poll parses result.data and normalizes status", async () => {
  const fake = async (url: string) => {
    assert.equal(url, `${TWELVELABS_BASE_URL}/analyze/async/tasks/task1`);
    return new Response(
      JSON.stringify({ _id: "task1", status: "ready", result: { data: "  A home run.  " } }),
      { status: 200 },
    );
  };
  const done = await getTwelveLabsAnalysis("task1", ENV, fake as typeof fetch);
  assert.deepEqual(done, { ok: true, taskId: "task1", status: "completed", text: "A home run." });

  const running = async () =>
    new Response(JSON.stringify({ _id: "task1", status: "analyzing" }), { status: 200 });
  const pending = await getTwelveLabsAnalysis("task1", ENV, running as typeof fetch);
  assert.deepEqual(pending, { ok: true, taskId: "task1", status: "processing", text: null });
});

test("probe hits GET /indexes and reports auth state without the key", async () => {
  let seenUrl = "";
  const okFake = async (url: string) => {
    seenUrl = url;
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  };
  assert.deepEqual(await probeTwelveLabs(ENV, okFake as typeof fetch), {
    configured: true, ok: true, error: null,
  });
  assert.equal(seenUrl, `${TWELVELABS_BASE_URL}/indexes`);

  const badFake = async () => new Response("{}", { status: 403 });
  const rejected = await probeTwelveLabs(ENV, badFake as typeof fetch);
  assert.equal(rejected.configured, true);
  assert.equal(rejected.ok, false);
  assert.ok(!JSON.stringify(rejected).includes("test-key-value"));

  assert.deepEqual(await probeTwelveLabs({}, okFake as typeof fetch), {
    configured: false, ok: false, error: "TWELVELABS_API_KEY missing.",
  });
});
