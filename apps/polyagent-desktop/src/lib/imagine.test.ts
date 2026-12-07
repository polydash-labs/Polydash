import { describe, expect, it } from "vitest";
import { buildImageRequest, generateImage, generatedImageFromJson, IMAGE_GENERATIONS_URL, IMAGE_MODEL } from "./imagine";

describe("image generation", () => {
  it("builds the documented xAI image request", () => {
    const { url, body } = buildImageRequest("A green mascot");
    expect(url).toBe(IMAGE_GENERATIONS_URL);
    expect(url).toBe("https://api.x.ai/v1/images/generations");
    expect(body).toEqual({
      model: IMAGE_MODEL,
      prompt: "A green mascot",
      n: 1,
      response_format: "b64_json",
    });
    expect(IMAGE_MODEL).toBe("grok-imagine-image-2.0");
    expect(JSON.stringify(body)).not.toContain("sk-");
    expect(() => buildImageRequest("  ")).toThrow(/Describe/);
  });

  it("reads base64 image data and does not put the key in the body", async () => {
    const image = generatedImageFromJson({
      data: [{ b64_json: "aaaa", mime_type: "image/png" }],
    });
    expect(image).toEqual({ mediaType: "image/png", dataUrl: "data:image/png;base64,aaaa" });

    let auth = "";
    let sent = "";
    const result = await generateImage({
      apiKey: "test-key",
      prompt: "A lighthouse",
      fetchImpl: async (url, init) => {
        auth = (init?.headers as Record<string, string>).Authorization;
        sent = String(init?.body);
        expect(String(url)).toBe("https://api.x.ai/v1/images/generations");
        return new Response(JSON.stringify({ data: [{ b64_json: "bbbb", mime_type: "image/jpeg" }] }), { status: 200 });
      },
    });
    expect(auth).toBe("Bearer test-key");
    expect(sent).not.toContain("test-key");
    expect(result.dataUrl).toBe("data:image/jpeg;base64,bbbb");
  });
});
