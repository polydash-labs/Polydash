import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { probeAudioDuration, verifyAudioDuration } from "./audio-duration.ts";

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
}

/** A minimal hand-built WebM: EBML header, Segment, Info, Tracks
 *  (one Opus track), one Cluster with Opus SimpleBlocks. The
 *  Duration element is optional — omitting it exercises the
 *  cluster-scan fallback real MediaRecorder files need. */
function buildWebm(opts: { durationElement?: number; blocks: Array<{ timecode: number; frameMs: number }> }): Uint8Array {
  const bytes: number[] = [];
  const vintSize = (size: number): number[] => {
    // 1-byte vint size (values < 127): 0x80 | size.
    if (size < 127) return [0x80 | size];
    return [0x40 | (size >> 8), size & 0xff];
  };
  const vintId = (value: number, length: number): number[] => {
    const out: number[] = [];
    for (let i = length - 1; i >= 0; i -= 1) out.push((value >> (8 * i)) & 0xff);
    return out;
  };
  const element = (id: number[], payload: number[]): number[] => [...id, ...vintSize(payload.length), ...payload];
  const uint = (value: number, length: number): number[] => {
    const out: number[] = [];
    for (let i = length - 1; i >= 0; i -= 1) out.push((value >> (8 * i)) & 0xff);
    return out;
  };
  const float64 = (value: number): number[] => {
    const buf = new ArrayBuffer(8);
    new DataView(buf).setFloat64(0, value, false);
    return [...new Uint8Array(buf)];
  };
  // Opus TOC byte for a 20 ms frame: config 4 (20 ms), code 0 (1 frame).
  const opusToc = (frameMs: number): number => (frameMs === 10 ? 0x00 : frameMs === 40 ? 0x40 : 0x20);
  // Rebuild Info with the Duration inside it (EBML nests Duration under Info).
  const infoPayload: number[] = [...element([0x2a, 0xd7, 0xb1], uint(1_000_000, 3))];
  if (opts.durationElement !== undefined) infoPayload.push(...element([0x44, 0x89], float64(opts.durationElement)));
  const infoElement = element([0x15, 0x49, 0xa9, 0x66], infoPayload);
  const trackEntry = element([0xae], [
    ...element([0xd7], uint(1, 1)), // TrackNumber 1
    ...element([0x86], [..."A_OPUS"].map((c) => c.charCodeAt(0))), // CodecID
  ]);
  const tracks = element([0x16, 0x54, 0xae, 0x6b], trackEntry);
  const clusterPayload: number[] = [...element([0xe7], uint(0, 2))]; // Timestamp 0
  for (const block of opts.blocks) {
    const toc = opusToc(block.frameMs);
    // SimpleBlock: track vint (0x81), int16 timecode, flags, then the
    // frame data starting with the Opus TOC byte. The probe reads
    // only the TOC byte, never the payload, so one dummy byte stands
    // in for the frame.
    const simpleBlock = [...vintId(0x81, 1), ...uint(block.timecode, 2), 0x00, toc, 0x00];
    clusterPayload.push(...element([0xa3], simpleBlock));
  }
  const cluster = element([0x1f, 0x43, 0xb6, 0x75], clusterPayload);
  const segment = element([0x18, 0x53, 0x80, 0x67], [...infoElement, ...tracks, ...cluster]);
  const ebml = element([0x1a, 0x45, 0xdf, 0xa3], [...element([0x42, 0x86], uint(1, 1))]);
  return new Uint8Array([...ebml, ...segment]);
}

describe("probeAudioDuration — real files from ffmpeg", () => {
  it("reads a WAV header exactly (3.0 s)", () => {
    const seconds = probeAudioDuration(fixture("voice-3s.wav"), "audio/wav");
    assert.ok(seconds != null);
    assert.ok(Math.abs(seconds - 3) < 0.01, `wav: ${seconds}`);
  });

  it("reads an MP3 within encoder padding of 3 s", () => {
    const seconds = probeAudioDuration(fixture("voice-3s.mp3"), "audio/mpeg");
    assert.ok(seconds != null);
    assert.ok(Math.abs(seconds - 3) < 0.2, `mp3: ${seconds}`);
  });

  it("reads an M4A movie header within a frame of 3 s", () => {
    const seconds = probeAudioDuration(fixture("voice-3s.m4a"), "audio/mp4");
    assert.ok(seconds != null);
    assert.ok(Math.abs(seconds - 3) < 0.2, `m4a: ${seconds}`);
  });

  it("reads an Ogg Opus granule position (3.0 s)", () => {
    const seconds = probeAudioDuration(fixture("voice-3s.ogg"), "audio/ogg");
    assert.ok(seconds != null);
    assert.ok(Math.abs(seconds - 3) < 0.05, `ogg: ${seconds}`);
  });

  it("reads a WebM Opus file (3.0 s)", () => {
    const seconds = probeAudioDuration(fixture("voice-3s.webm"), "audio/webm");
    assert.ok(seconds != null);
    assert.ok(Math.abs(seconds - 3) < 0.05, `webm: ${seconds}`);
  });

  it("returns null for junk bytes and for an unknown mime type", () => {
    assert.equal(probeAudioDuration(new Uint8Array([1, 2, 3, 4]), "audio/webm"), null);
    assert.equal(probeAudioDuration(fixture("voice-3s.wav"), "audio/flac"), null);
  });

  it("returns null for a truncated WAV", () => {
    const wav = fixture("voice-3s.wav");
    assert.equal(probeAudioDuration(wav.slice(0, 20), "audio/wav"), null);
  });
});

describe("probeAudioDuration — hand-built WebM (cluster scan)", () => {
  it("measures from the clusters when no Duration element exists", () => {
    // Blocks at 0, 1000, 2000 ms, each one 20 ms Opus frame:
    // the audio ends at 2020 ms.
    const webm = buildWebm({
      blocks: [
        { timecode: 0, frameMs: 20 },
        { timecode: 1000, frameMs: 20 },
        { timecode: 2000, frameMs: 20 },
      ],
    });
    const seconds = probeAudioDuration(webm, "audio/webm");
    assert.ok(seconds != null);
    assert.ok(Math.abs(seconds - 2.02) < 0.01, `webm clusters: ${seconds}`);
  });

  it("trusts the clusters over a wrong Duration element", () => {
    // MediaRecorder files are known to carry a wrong Duration; the
    // frames are the audio itself, so they win. (Duration is in
    // TimestampScale units — 1 ms here — so 300,000 means 300 s.)
    const webm = buildWebm({
      durationElement: 300_000,
      blocks: [
        { timecode: 0, frameMs: 20 },
        { timecode: 1000, frameMs: 20 },
        { timecode: 2000, frameMs: 20 },
      ],
    });
    const seconds = probeAudioDuration(webm, "audio/webm");
    assert.ok(seconds != null);
    assert.ok(Math.abs(seconds - 2.02) < 0.01, `webm wrong duration: ${seconds}`);
  });

  it("uses the Duration element when there are no blocks to scan", () => {
    // 5,500 TimestampScale units at 1 ms each = 5.5 s.
    const webm = buildWebm({ durationElement: 5500, blocks: [] });
    const seconds = probeAudioDuration(webm, "audio/webm");
    assert.ok(seconds != null);
    assert.ok(Math.abs(seconds - 5.5) < 0.01, `webm duration element: ${seconds}`);
  });

  it("returns null when there is neither Duration nor clusters", () => {
    const webm = buildWebm({ blocks: [] });
    assert.equal(probeAudioDuration(webm, "audio/webm"), null);
  });
});

describe("verifyAudioDuration", () => {
  const wav3s = fixture("voice-3s.wav");

  it("accepts a matching report and returns the verified length", () => {
    const verified = verifyAudioDuration(wav3s, "audio/wav", 3);
    assert.ok("durationSeconds" in verified);
    assert.ok(Math.abs(verified.durationSeconds - 3) < 0.01);
  });

  it("accepts honest drift inside tolerance (recorder lag, encoder padding)", () => {
    // 3.5 s reported for 3.0 s of audio: inside max(2 s, 10%).
    const verified = verifyAudioDuration(wav3s, "audio/wav", 3.5);
    assert.ok("durationSeconds" in verified);
  });

  it("fails closed on a mismatch — a 90 s claim for 3 s of audio", () => {
    const verified = verifyAudioDuration(wav3s, "audio/wav", 90);
    assert.ok("error" in verified);
    assert.match(verified.error, /3\.0 seconds long but the request said 90/);
  });

  it("fails closed on unmeasurable audio", () => {
    const verified = verifyAudioDuration(new Uint8Array([9, 9, 9]), "audio/webm", 5);
    assert.ok("error" in verified);
    assert.match(verified.error, /could not measure/);
  });

  it("fails closed on audio over the 10-minute limit", () => {
    // A 3 s clip reported honestly, but with a 2 s limit: the
    // verified length itself is over the caller's max.
    const verified = verifyAudioDuration(wav3s, "audio/wav", 3, 2);
    assert.ok("error" in verified);
    assert.match(verified.error, /longer than/);
  });
});
