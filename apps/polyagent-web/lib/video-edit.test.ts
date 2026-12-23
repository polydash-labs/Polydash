import assert from "node:assert/strict";
import test from "node:test";
import {
  buildShotstackTimeline,
  getShotstackRender,
  parseVideoEditSpec,
  submitShotstackRender,
} from "./video-edit.ts";

test("parseVideoEditSpec validates source and trim", () => {
  assert.ok("error" in parseVideoEditSpec({ sourceUrl: "http://x.test/v.mp4" }));
  assert.ok("error" in parseVideoEditSpec({ sourceUrl: "https://x.test/v.mp4", trimStart: 10, trimEnd: 5 }));
  const ok = parseVideoEditSpec({
    sourceUrl: "https://blob.test/v.mp4", trimStart: 2, trimEnd: 12,
    caption: "  big play  ", title: "Highlight", aspect: "1:1",
  });
  assert.ok("spec" in ok);
  if ("spec" in ok) {
    assert.equal(ok.spec.caption, "big play");
    assert.equal(ok.spec.aspect, "1:1");
  }
});

test("timeline puts title/caption above video with trim and aspect", () => {
  const edit = buildShotstackTimeline({
    sourceUrl: "https://blob.test/v.mp4", trimStart: 2, trimEnd: 12,
    caption: "cap", title: "T", aspect: "9:16",
  });
  assert.equal(edit.output.aspectRatio, "9:16");
  assert.equal(edit.timeline.tracks.length, 3);
  const video = edit.timeline.tracks[2].clips[0] as { asset: { trim: number }; length: number };
  assert.equal(video.asset.trim, 2);
  assert.equal(video.length, 10);
});

test("submit sends x-api-key header and never puts key in body", async () => {
  let seen: { headers: Record<string, string>; body: string } | null = null;
  const fake = async (_url: string, init: RequestInit) => {
    seen = { headers: init.headers as Record<string, string>, body: String(init.body) };
    return new Response(JSON.stringify({ response: { id: "r1", status: "queued" } }), { status: 201 });
  };
  const result = await submitShotstackRender(
    { sourceUrl: "https://blob.test/v.mp4", trimStart: 0, trimEnd: 5, caption: "", title: "", aspect: "9:16" },
    { SHOTSTACK_API_KEY: "test-key-value" },
    fake as typeof fetch,
  );
  assert.deepEqual(result, { ok: true, renderId: "r1", status: "queued", url: null });
  assert.equal(seen!.headers["x-api-key"], "test-key-value");
  assert.ok(!seen!.body.includes("test-key-value"));
});

test("poll maps done + url; missing key is honest", async () => {
  const fake = async () =>
    new Response(JSON.stringify({ response: { id: "r1", status: "done", url: "https://out.test/v.mp4" } }), { status: 200 });
  const done = await getShotstackRender("r1", { SHOTSTACK_API_KEY: "k" }, fake as typeof fetch);
  assert.deepEqual(done, { ok: true, renderId: "r1", status: "done", url: "https://out.test/v.mp4" });
  const missing = await getShotstackRender("r1", {}, fake as typeof fetch);
  assert.equal(missing.ok, false);
});
