import { describe, expect, it } from "vitest";
import {
  blobToBase64,
  generateHostedImage,
  HOSTED_IMAGE_PATH,
  HOSTED_SPEAK_PATH,
  HOSTED_TRANSCRIBE_PATH,
  hostedVoiceUrl,
  isDrawRequest,
  speakHostedText,
  transcribeHostedAudio,
} from "./hosted-voice";
import { InsufficientBalanceError } from "./hosted";

describe("hosted voice + image URLs", () => {
  it("builds the three hosted routes off the account base URL", () => {
    expect(hostedVoiceUrl("https://polyagent.cloud/", HOSTED_TRANSCRIBE_PATH)).toBe(
      "https://polyagent.cloud/api/credits/voice/transcribe",
    );
    expect(hostedVoiceUrl("https://polyagent.cloud", HOSTED_SPEAK_PATH)).toBe(
      "https://polyagent.cloud/api/credits/voice/speak",
    );
    expect(hostedVoiceUrl("https://polyagent.cloud", HOSTED_IMAGE_PATH)).toBe(
      "https://polyagent.cloud/api/credits/image/generate",
    );
  });
});

describe("isDrawRequest", () => {
  it("matches draw-me and generate-an-image phrasing", () => {
    expect(isDrawRequest("draw me a red panda")).toBe(true);
    expect(isDrawRequest("Draw a lighthouse at dusk")).toBe(true);
    expect(isDrawRequest("generate an image of a boat")).toBe(true);
    expect(isDrawRequest("create a picture of the moon")).toBe(true);
    expect(isDrawRequest("Can you create an image of a baseball player?")).toBe(true);
    expect(isDrawRequest("Please make me a poster")).toBe(true);
    expect(isDrawRequest("I want an image of a stadium")).toBe(true);
  });

  it("does not match ordinary chat about drawing", () => {
    expect(isDrawRequest("draw a conclusion from this data")).toBe(false);
    expect(isDrawRequest("tell me about drawing")).toBe(false);
    expect(isDrawRequest("")).toBe(false);
  });
});

describe("blobToBase64", () => {
  it("round-trips recorded audio bytes", async () => {
    const blob = new Blob(["hello"], { type: "audio/webm" });
    expect(await blobToBase64(blob)).toBe(Buffer.from("hello").toString("base64"));
  });
});

describe("transcribeHostedAudio", () => {
  it("posts base64 audio + duration and returns the transcript with its cost", async () => {
    let sentUrl = "";
    let sentBody = "";
    let sentAuth = "";
    const result = await transcribeHostedAudio({
      baseUrl: "https://polyagent.cloud",
      sessionToken: "session-token",
      audio: new Blob(["audio-bytes"], { type: "audio/webm" }),
      durationSeconds: 45,
      fetchImpl: (async (url, init) => {
        sentUrl = String(url);
        sentAuth = (init?.headers as Record<string, string>).Authorization;
        sentBody = String(init?.body ?? "");
        return new Response(JSON.stringify({ text: "hello there", costCents: 1, balanceCents: 999 }), { status: 200 });
      }) as typeof fetch,
    });
    expect(sentUrl).toBe("https://polyagent.cloud/api/credits/voice/transcribe");
    expect(sentAuth).toBe("Bearer session-token");
    const parsed = JSON.parse(sentBody) as Record<string, unknown>;
    expect(parsed.mimeType).toBe("audio/webm");
    expect(parsed.durationSeconds).toBe(45);
    expect(parsed.audioBase64).toBe(Buffer.from("audio-bytes").toString("base64"));
    expect(sentBody).not.toContain("sk-");
    expect(result).toEqual({ text: "hello there", costCents: 1, balanceCents: 999 });
  });

  it("refuses to send audio it could not measure, and throws the balance error on 402", async () => {
    await expect(
      transcribeHostedAudio({
        baseUrl: "https://polyagent.cloud",
        sessionToken: "session-token",
        audio: new Blob(["x"], { type: "audio/webm" }),
        fetchImpl: (async () => new Response("{}", { status: 200 })) as typeof fetch,
      }),
    ).rejects.toThrow(/measure how long/);
    await expect(
      transcribeHostedAudio({
        baseUrl: "https://polyagent.cloud",
        sessionToken: "session-token",
        audio: new Blob(["x"], { type: "audio/webm" }),
        durationSeconds: 5,
        fetchImpl: (async () => new Response(JSON.stringify({ error: "low" }), { status: 402 })) as typeof fetch,
      }),
    ).rejects.toBeInstanceOf(InsufficientBalanceError);
  });

  it("surfaces the proxy's plain-language 503 instead of calling it an xAI outage", async () => {
    await expect(
      transcribeHostedAudio({
        baseUrl: "https://polyagent.cloud",
        sessionToken: "session-token",
        audio: new Blob(["x"], { type: "audio/webm" }),
        durationSeconds: 5,
        fetchImpl: (async () =>
          new Response(JSON.stringify({ error: "Voice input isn't set up yet — it needs a price. Set POLYAGENT_CREDITS_STT_USD_PER_MINUTE." }), { status: 503 })) as typeof fetch,
      }),
    ).rejects.toThrow(/POLYAGENT_CREDITS_STT_USD_PER_MINUTE/);
  });
});

describe("speakHostedText", () => {
  it("posts the text and returns playable audio with its cost", async () => {
    let sentBody = "";
    const result = await speakHostedText({
      baseUrl: "https://polyagent.cloud",
      sessionToken: "session-token",
      text: "Hello there.",
      voiceId: "eve",
      speed: 1,
      fetchImpl: (async (_url, init) => {
        sentBody = String(init?.body ?? "");
        return new Response(
          JSON.stringify({ audioBase64: "aGVsbG8=", mimeType: "audio/mpeg", chars: 12, costCents: 1, balanceCents: 998 }),
          { status: 200 },
        );
      }) as typeof fetch,
    });
    const parsed = JSON.parse(sentBody) as Record<string, unknown>;
    expect(parsed.text).toBe("Hello there.");
    expect(parsed.voiceId).toBe("eve");
    expect(result).toEqual({ audioBase64: "aGVsbG8=", mimeType: "audio/mpeg", chars: 12, costCents: 1, balanceCents: 998 });
  });
});

describe("generateHostedImage", () => {
  it("posts the prompt and returns the image with its cost", async () => {
    let sentUrl = "";
    let sentBody = "";
    const result = await generateHostedImage({
      baseUrl: "https://polyagent.cloud",
      sessionToken: "session-token",
      prompt: "draw me a red panda",
      fetchImpl: (async (url, init) => {
        sentUrl = String(url);
        sentBody = String(init?.body ?? "");
        return new Response(
          JSON.stringify({
            image: { mediaType: "image/jpeg", dataUrl: "data:image/jpeg;base64,aaaa" },
            costCents: 4,
            balanceCents: 996,
          }),
          { status: 200 },
        );
      }) as typeof fetch,
    });
    expect(sentUrl).toBe("https://polyagent.cloud/api/credits/image/generate");
    expect(JSON.parse(sentBody)).toEqual({ prompt: "draw me a red panda" });
    expect(result).toEqual({
      image: { mediaType: "image/jpeg", dataUrl: "data:image/jpeg;base64,aaaa" },
      costCents: 4,
      balanceCents: 996,
    });
  });

  it("rejects an incomplete image reply instead of rendering a broken image", async () => {
    await expect(
      generateHostedImage({
        baseUrl: "https://polyagent.cloud",
        sessionToken: "session-token",
        prompt: "a cat",
        fetchImpl: (async () => new Response(JSON.stringify({ image: null, costCents: 4, balanceCents: 1 }), { status: 200 })) as typeof fetch,
      }),
    ).rejects.toThrow(/incomplete/);
  });
});
