/**
 * xAI image generation. Docs: POST https://api.x.ai/v1/images/generations
 * with model grok-imagine-image-2.0. response_format b64_json keeps the
 * image in the local database instead of a temporary URL.
 * Listed price on the models page: $0.04 per image.
 */

import type { ImageAttachment } from "./images";
import { isAbortError, providerErrorMessage } from "./router";

export const IMAGE_MODEL = "grok-imagine-image-2.0";
export const IMAGE_GENERATIONS_URL = "https://api.x.ai/v1/images/generations";

export function buildImageRequest(prompt: string): { url: string; body: Record<string, unknown> } {
  const text = prompt.trim();
  if (!text) throw new Error("Describe the image to generate.");
  if (text.length > 4_000) throw new Error("That image prompt is too long.");
  return {
    url: IMAGE_GENERATIONS_URL,
    body: {
      model: IMAGE_MODEL,
      prompt: text,
      n: 1,
      response_format: "b64_json",
    },
  };
}

export function generatedImageFromJson(body: unknown): ImageAttachment {
  const data = body && typeof body === "object" ? (body as { data?: unknown }).data : undefined;
  const first = Array.isArray(data) ? data[0] : undefined;
  if (!first || typeof first !== "object") throw new Error("The image response had no image.");
  const record = first as { b64_json?: unknown; mime_type?: unknown };
  if (typeof record.b64_json !== "string" || !record.b64_json.trim()) {
    throw new Error("The image response had no image data.");
  }
  const mediaType = record.mime_type === "image/png" || record.mime_type === "image/webp" ? record.mime_type : "image/jpeg";
  return { mediaType, dataUrl: `data:${mediaType};base64,${record.b64_json.trim()}` };
}

export async function generateImage(input: {
  apiKey: string;
  prompt: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}): Promise<ImageAttachment> {
  const request = buildImageRequest(input.prompt);
  const fetchImpl = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(request.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(request.body),
      signal: input.signal,
    });
  } catch (error) {
    if (isAbortError(error) || input.signal?.aborted) {
      const aborted = new Error("Stopped");
      aborted.name = "AbortError";
      throw aborted;
    }
    throw error;
  }
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(providerErrorMessage(response.status, text));
  }
  return generatedImageFromJson(await response.json());
}
