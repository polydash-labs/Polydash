import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { MemoryAccountStore } from "../account-store.ts";
import {
  generatedImageFromPayload,
  hostedVoiceImagePricing,
  imageConfigError,
  imageCostCents,
  isDrawRequest,
  parseAudioInput,
  parseImagePrompt,
  parseTtsInput,
  runHostedImage,
  runHostedSpeak,
  runHostedTranscribe,
  sttConfigError,
  sttCostCents,
  ttsConfigError,
  ttsCostCents,
  type VoiceImagePricing,
} from "./voice-image.ts";

const NOW = 1_700_000_100_000;
const ENV = {
  POLYAGENT_OPENAI_API_KEY: "test-openai-key",
  POLYAGENT_CREDITS_STT_USD_PER_MINUTE: "0.006",
  POLYAGENT_CREDITS_TTS_USD_PER_MILLION_CHARS: "15",
  POLYAGENT_CREDITS_IMAGE_USD_PER_IMAGE: "0.042",
  POLYAGENT_CREDITS_MARKUP_BPS: "0",
};
const PRICING: VoiceImagePricing = {
  sttUsdPerMinute: 0.006,
  ttsUsdPerMillionChars: 15,
  imageUsdPerImage: 0.042,
  markupBps: 0,
};

let userSeq = 0;

/** A real 3-second WAV (see lib/credits/fixtures/): the server
 *  measures the audio's own length, so transcribe tests send real
 *  audio, not fake bytes. */
function wav3sBase64(): string {
  return readFileSync(new URL("./fixtures/voice-3s.wav", import.meta.url)).toString("base64");
}

async function fundedStore(cents = 10_000): Promise<{ store: MemoryAccountStore; userId: string }> {
  userSeq += 1;
  const userId = `user-voice-${userSeq}`;
  const store = new MemoryAccountStore();
  await store.putUser({ id: userId, email: `${userId}@example.com`, syncSalt: "salt", createdAt: NOW });
  await store.grantTrial(userId, cents, NOW);
  return { store, userId };
}

async function balanceOf(store: MemoryAccountStore, userId: string): Promise<number> {
  const found = await store.getCreditAccount(userId);
  return found?.balanceCents ?? -1;
}

describe("hostedVoiceImagePricing", () => {
  it("defaults to 0 — voice and image off until the prices are set", () => {
    assert.deepEqual(hostedVoiceImagePricing({}), {
      sttUsdPerMinute: 0,
      ttsUsdPerMillionChars: 0,
      imageUsdPerImage: 0,
      markupBps: 0,
    });
  });

  it("reads the three price vars and the shared markup", () => {
    assert.deepEqual(hostedVoiceImagePricing(ENV), PRICING);
  });
});

describe("config gates", () => {
  it("503s with a plain-language message naming the var — never a fake result", () => {
    const off = hostedVoiceImagePricing({});
    assert.match(sttConfigError(off) ?? "", /Voice input isn't set up yet/);
    assert.match(sttConfigError(off) ?? "", /POLYAGENT_CREDITS_STT_USD_PER_MINUTE/);
    assert.match(ttsConfigError(off) ?? "", /Read-aloud isn't set up yet/);
    assert.match(ttsConfigError(off) ?? "", /POLYAGENT_CREDITS_TTS_USD_PER_MILLION_CHARS/);
    assert.match(imageConfigError(off) ?? "", /Image generation isn't set up yet/);
    assert.match(imageConfigError(off) ?? "", /POLYAGENT_CREDITS_IMAGE_USD_PER_IMAGE/);
    assert.equal(sttConfigError(PRICING), null);
    assert.equal(ttsConfigError(PRICING), null);
    assert.equal(imageConfigError(PRICING), null);
  });
});

describe("metering math", () => {
  it("STT bills ceiled minutes: 90 s at $0.006/min is 2 cents", () => {
    assert.equal(sttCostCents(90, PRICING), 2);
    assert.equal(sttCostCents(60, PRICING), 1);
    assert.equal(sttCostCents(61, PRICING), 2);
    assert.equal(sttCostCents(0, PRICING), 0);
  });

  it("TTS bills per million chars: 1,000 chars at $15/1M is 2 cents", () => {
    assert.equal(ttsCostCents(1000, PRICING), 2);
    assert.equal(ttsCostCents(0, PRICING), 0);
  });

  it("an image is a flat per-image price: $0.042 is 5 cents", () => {
    assert.equal(imageCostCents(PRICING), 5);
  });

  it("the shared markup applies and the ceil never undercharges", () => {
    const marked = { ...PRICING, markupBps: 1000 };
    assert.equal(imageCostCents(marked), 5); // $0.0462 -> 5c
    assert.equal(ttsCostCents(1000, marked), 2); // $0.0165 -> 2c
    assert.equal(sttCostCents(60, marked), 1); // $0.0066 -> 1c
  });
});

describe("isDrawRequest", () => {
  it("matches draw-me phrasing and generate-an-image phrasing", () => {
    assert.equal(isDrawRequest("draw me a red panda"), true);
    assert.equal(isDrawRequest("Draw a lighthouse at dusk"), true);
    assert.equal(isDrawRequest("paint my dog as a knight"), true);
    assert.equal(isDrawRequest("generate an image of a boat"), true);
    assert.equal(isDrawRequest("create a picture of the moon"), true);
    assert.equal(isDrawRequest("make a poster for a bake sale"), true);
    assert.equal(isDrawRequest("Can you create an image of a baseball player?"), true);
    assert.equal(isDrawRequest("Please make me a poster"), true);
    assert.equal(isDrawRequest("I want an image of a stadium"), true);
  });

  it("does not match ordinary chat about drawing", () => {
    assert.equal(isDrawRequest("draw a conclusion from this data"), false);
    assert.equal(isDrawRequest("tell me about drawing"), false);
    assert.equal(isDrawRequest("what is a draw in chess?"), false);
    assert.equal(isDrawRequest(""), false);
  });
});

describe("parseAudioInput / parseTtsInput / parseImagePrompt", () => {
  it("accepts a small webm clip with a duration", () => {
    const parsed = parseAudioInput({
      audioBase64: Buffer.from("fake-audio").toString("base64"),
      mimeType: "audio/webm",
      durationSeconds: 45,
    });
    assert.equal("error" in parsed, false);
    if (!("error" in parsed)) {
      assert.equal(parsed.audio.mimeType, "audio/webm");
      // The reported length is the client's claim; the server
      // verifies it against the bytes before billing.
      assert.equal(parsed.audio.reportedDurationSeconds, 45);
    }
  });

  it("rejects a missing duration, a bad mime type, and empty audio", () => {
    const noDuration = parseAudioInput({ audioBase64: "AAAA", mimeType: "audio/webm" });
    assert.match("error" in noDuration ? noDuration.error : "", /durationSeconds/);
    const badMime = parseAudioInput({ audioBase64: "AAAA", mimeType: "audio/flac", durationSeconds: 5 });
    assert.match("error" in badMime ? badMime.error : "", /WebM, MP4, MP3, WAV, or Ogg/);
    const empty = parseAudioInput({ audioBase64: "", mimeType: "audio/webm", durationSeconds: 5 });
    assert.match("error" in empty ? empty.error : "", /audioBase64/);
    const tooLong = parseAudioInput({ audioBase64: "AAAA", mimeType: "audio/webm", durationSeconds: 601 });
    assert.match("error" in tooLong ? tooLong.error : "", /durationSeconds/);
  });

  it("trims and caps TTS text, normalises the voice, clamps the speed", () => {
    const parsed = parseTtsInput({ text: "  Hello there.  ", voiceId: "ARA", speed: 9 });
    assert.equal("error" in parsed, false);
    if (!("error" in parsed)) {
      assert.equal(parsed.tts.text, "Hello there.");
      // The desktop's old xAI voice name maps to the nearest OpenAI voice.
      assert.equal(parsed.tts.voiceId, "shimmer");
      assert.equal(parsed.tts.speed, 1.5);
    }
    const noVoice = parseTtsInput({ text: "Hello." });
    assert.equal("error" in noVoice, false);
    if (!("error" in noVoice)) assert.equal(noVoice.tts.voiceId, "alloy");
    const badVoice = parseTtsInput({ text: "Hello.", voiceId: "borg" });
    assert.match("error" in badVoice ? badVoice.error : "", /Unknown voice/);
    const empty = parseTtsInput({ text: "   " });
    assert.match("error" in empty ? empty.error : "", /nothing to read aloud/);
    const tooLong = parseTtsInput({ text: "x".repeat(8001) });
    assert.match("error" in tooLong ? tooLong.error : "", /8,000/);
  });

  it("rejects an empty or over-long image prompt", () => {
    const emptyPrompt = parseImagePrompt({ prompt: "  " });
    assert.match("error" in emptyPrompt ? emptyPrompt.error : "", /Describe/);
    const tooLongPrompt = parseImagePrompt({ prompt: "x".repeat(4001) });
    assert.match("error" in tooLongPrompt ? tooLongPrompt.error : "", /too long/);
  });
});

describe("generatedImageFromPayload", () => {
  it("reads b64_json + mime_type, defaulting to png (gpt-image-1's default output)", () => {
    assert.deepEqual(generatedImageFromPayload({ data: [{ b64_json: "aaaa", mime_type: "image/png" }] }), {
      mediaType: "image/png",
      dataUrl: "data:image/png;base64,aaaa",
    });
    assert.deepEqual(generatedImageFromPayload({ data: [{ b64_json: "bbbb" }] }), {
      mediaType: "image/png",
      dataUrl: "data:image/png;base64,bbbb",
    });
    assert.equal(generatedImageFromPayload({ data: [] }), null);
    assert.equal(generatedImageFromPayload({ data: [{ url: "https://example.com/x.jpg" }] }), null);
  });
});

describe("runHostedTranscribe", () => {
  const audioBody = {
    audioBase64: wav3sBase64(),
    mimeType: "audio/wav",
    durationSeconds: 3,
  };

  it("transcribes, settles the ceiled-minute cost on the verified length, and never calls OpenAI unpriced", async () => {
    const { store, userId } = await fundedStore();
    let calls = 0;
    let sentUrl = "";
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      calls += 1;
      sentUrl = String(url);
      assert.equal(init?.method, "POST");
      assert.equal((init?.headers as Record<string, string>).authorization, "Bearer test-openai-key");
      assert.ok(init?.body instanceof FormData);
      assert.equal((init.body as FormData).get("model"), "gpt-4o-transcribe");
      return new Response(JSON.stringify({ text: "hello there" }), { status: 200 });
    }) as typeof fetch;
    const result = await runHostedTranscribe(store, ENV, userId, audioBody, fetchImpl, NOW);
    assert.equal(result.ok, true);
    assert.equal(result.body.text, "hello there");
    assert.equal(result.body.costCents, 1); // 3 s verified = 1 ceiled minute at $0.006/min
    assert.equal(result.body.billedMinutes, 1);
    assert.equal(result.body.durationSeconds, 3); // the measured length, not the claim
    assert.equal(result.body.reportedDurationSeconds, 3);
    assert.equal(await balanceOf(store, userId), 10_000 - 1);
    assert.equal(calls, 1);
    assert.equal(sentUrl, "https://api.openai.com/v1/audio/transcriptions");
  });

  it("bills the verified length when the report drifts a little (recorder lag)", async () => {
    const { store, userId } = await fundedStore();
    const fetchImpl = (async () => new Response(JSON.stringify({ text: "hello" }), { status: 200 })) as typeof fetch;
    // 3.5 s reported for 3.0 s of audio: inside tolerance, billed on the 3 s measured.
    const result = await runHostedTranscribe(store, ENV, userId, { ...audioBody, durationSeconds: 3.5 }, fetchImpl, NOW);
    assert.equal(result.ok, true);
    assert.equal(result.body.costCents, 1);
    assert.equal(result.body.durationSeconds, 3);
    assert.equal(result.body.reportedDurationSeconds, 3.5);
    assert.equal(await balanceOf(store, userId), 10_000 - 1);
  });

  it("fails closed on a mismatched report — nothing reserved, OpenAI never called", async () => {
    const { store, userId } = await fundedStore();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ text: "hello" }), { status: 200 });
    }) as typeof fetch;
    // 90 s claimed for 3 s of audio: far outside tolerance.
    const result = await runHostedTranscribe(store, ENV, userId, { ...audioBody, durationSeconds: 90 }, fetchImpl, NOW);
    assert.equal(result.status, 400);
    assert.match(String(result.body.error), /3\.0 seconds long but the request said 90/);
    assert.equal(calls, 0);
    assert.equal(await balanceOf(store, userId), 10_000);
  });

  it("fails closed on audio the server cannot measure", async () => {
    const { store, userId } = await fundedStore();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ text: "hello" }), { status: 200 });
    }) as typeof fetch;
    const result = await runHostedTranscribe(store, ENV, userId, {
      audioBase64: Buffer.from("fake-audio-bytes").toString("base64"),
      mimeType: "audio/webm",
      durationSeconds: 90,
    }, fetchImpl, NOW);
    assert.equal(result.status, 400);
    assert.match(String(result.body.error), /could not measure/);
    assert.equal(calls, 0);
    assert.equal(await balanceOf(store, userId), 10_000);
  });

  it("503s before calling OpenAI when STT is unpriced, and when the key is missing", async () => {
    const { store, userId } = await fundedStore();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const unpriced = await runHostedTranscribe(store, { POLYAGENT_OPENAI_API_KEY: "k" }, userId, audioBody, fetchImpl, NOW);
    assert.equal(unpriced.status, 503);
    assert.match(String(unpriced.body.error), /POLYAGENT_CREDITS_STT_USD_PER_MINUTE/);
    const noKey = await runHostedTranscribe(store, { POLYAGENT_CREDITS_STT_USD_PER_MINUTE: "0.002" }, userId, audioBody, fetchImpl, NOW);
    assert.equal(noKey.status, 503);
    assert.match(String(noKey.body.error), /POLYAGENT_OPENAI_API_KEY/);
    assert.equal(calls, 0);
    assert.equal(await balanceOf(store, userId), 10_000);
  });

  it("402s without calling OpenAI when the balance cannot cover the reserve", async () => {
    const { store, userId } = await fundedStore(0);
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const result = await runHostedTranscribe(store, ENV, userId, audioBody, fetchImpl, NOW);
    assert.equal(result.status, 402);
    assert.equal(calls, 0);
  });

  it("releases the reserve and charges nothing when OpenAI fails", async () => {
    const { store, userId } = await fundedStore();
    const fetchImpl = (async () => new Response("boom", { status: 500 })) as typeof fetch;
    const result = await runHostedTranscribe(store, ENV, userId, audioBody, fetchImpl, NOW);
    assert.equal(result.status, 502);
    assert.match(String(result.body.error), /not spent/);
    assert.equal(await balanceOf(store, userId), 10_000);
  });
});

describe("runHostedSpeak", () => {
  it("reads text aloud, settles the per-character cost, and returns playable audio", async () => {
    const { store, userId } = await fundedStore();
    let sentBody = "";
    const audioBytes = new Uint8Array([1, 2, 3, 4]);
    const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
      sentBody = String(init?.body ?? "");
      return new Response(audioBytes, { status: 200, headers: { "content-type": "audio/mpeg" } });
    }) as typeof fetch;
    const text = "Hello there, this is a test.";
    const result = await runHostedSpeak(store, ENV, userId, { text, voiceId: "eve", speed: 1 }, fetchImpl, NOW);
    assert.equal(result.ok, true);
    assert.equal(result.body.chars, text.length);
    assert.equal(result.body.costCents, 1); // 28 chars at $15/1M -> ceil($0.00042*100) = 1c
    assert.equal(result.body.mimeType, "audio/mpeg");
    assert.equal(result.body.audioBase64, Buffer.from(audioBytes).toString("base64"));
    assert.equal(await balanceOf(store, userId), 10_000 - 1);
    const parsed = JSON.parse(sentBody) as Record<string, unknown>;
    assert.equal(parsed.model, "tts-1");
    assert.equal(parsed.input, text);
    // The desktop's old xAI voice "eve" maps to OpenAI "nova".
    assert.equal(parsed.voice, "nova");
    assert.equal(parsed.speed, 1);
  });

  it("503s before calling OpenAI when TTS is unpriced and releases on provider failure", async () => {
    const { store, userId } = await fundedStore();
    let calls = 0;
    const okFetch = (async () => {
      calls += 1;
      return new Response(new Uint8Array([1]), { status: 200 });
    }) as typeof fetch;
    const unpriced = await runHostedSpeak(store, { POLYAGENT_OPENAI_API_KEY: "k" }, userId, { text: "hi" }, okFetch, NOW);
    assert.equal(unpriced.status, 503);
    assert.match(String(unpriced.body.error), /POLYAGENT_CREDITS_TTS_USD_PER_MILLION_CHARS/);
    assert.equal(calls, 0);
    const failing = (async () => new Response("err", { status: 429 })) as typeof fetch;
    const failed = await runHostedSpeak(store, ENV, userId, { text: "hi" }, failing, NOW);
    assert.equal(failed.status, 502);
    assert.equal(await balanceOf(store, userId), 10_000);
  });
});

describe("runHostedImage", () => {
  it("generates one image, settles the flat per-image price, and returns a data URL", async () => {
    const { store, userId } = await fundedStore();
    let sentBody = "";
    const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
      sentBody = String(init?.body ?? "");
      return new Response(JSON.stringify({ data: [{ b64_json: "aGVsbG8=", mime_type: "image/jpeg" }] }), { status: 200 });
    }) as typeof fetch;
    const result = await runHostedImage(store, ENV, userId, { prompt: "draw me a red panda" }, fetchImpl, NOW);
    assert.equal(result.ok, true);
    assert.equal(result.body.costCents, 5);
    assert.deepEqual(result.body.image, { mediaType: "image/jpeg", dataUrl: "data:image/jpeg;base64,aGVsbG8=" });
    assert.equal(await balanceOf(store, userId), 10_000 - 5);
    const parsed = JSON.parse(sentBody) as Record<string, unknown>;
    assert.equal(parsed.model, "gpt-image-1");
    assert.equal(parsed.prompt, "draw me a red panda");
    assert.equal(parsed.n, 1);
    assert.equal(parsed.size, "1024x1024");
    assert.equal(parsed.quality, "medium");
    assert.equal(parsed.response_format, undefined);
  });

  it("503s before calling OpenAI when image generation is unpriced", async () => {
    const { store, userId } = await fundedStore();
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const result = await runHostedImage(store, { POLYAGENT_OPENAI_API_KEY: "k" }, userId, { prompt: "a cat" }, fetchImpl, NOW);
    assert.equal(result.status, 503);
    assert.match(String(result.body.error), /POLYAGENT_CREDITS_IMAGE_USD_PER_IMAGE/);
    assert.equal(calls, 0);
    assert.equal(await balanceOf(store, userId), 10_000);
  });

  it("402s without calling OpenAI on a low balance and releases on provider failure", async () => {
    const { store: broke, userId: brokeId } = await fundedStore(2);
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const refused = await runHostedImage(broke, ENV, brokeId, { prompt: "a cat" }, fetchImpl, NOW);
    assert.equal(refused.status, 402);
    assert.equal(calls, 0);

    const { store, userId } = await fundedStore();
    const failing = (async () => new Response("err", { status: 500 })) as typeof fetch;
    const failed = await runHostedImage(store, ENV, userId, { prompt: "a cat" }, failing, NOW);
    assert.equal(failed.status, 502);
    assert.equal(await balanceOf(store, userId), 10_000);
  });
});
