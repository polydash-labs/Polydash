/**
 * Image attachments for the composer. PNG, JPEG, and WebP only.
 * The cap is below xAI's 25 MiB limit so a chat can live in local SQLite.
 */

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_IMAGES = 4;

export type ImageMediaType = "image/png" | "image/jpeg" | "image/webp";

export interface ImageAttachment {
  mediaType: ImageMediaType;
  dataUrl: string;
}

const MEDIA_TYPES = new Set<ImageMediaType>(["image/png", "image/jpeg", "image/webp"]);

export function imageRejection(mediaType: string, byteLength: number): string | null {
  if (!MEDIA_TYPES.has(mediaType as ImageMediaType)) return "Use a PNG, JPEG, or WebP image.";
  if (byteLength <= 0) return "That image is empty.";
  if (byteLength > MAX_IMAGE_BYTES) return "That image is larger than 4 MB.";
  return null;
}

export function isImageAttachment(value: unknown): value is ImageAttachment {
  if (!value || typeof value !== "object") return false;
  const image = value as ImageAttachment;
  if (!MEDIA_TYPES.has(image.mediaType)) return false;
  const prefix = `data:${image.mediaType};base64,`;
  return typeof image.dataUrl === "string" && image.dataUrl.startsWith(prefix) && image.dataUrl.length > prefix.length;
}

export function modelAcceptsImages(providerId: string, model: string): boolean {
  const name = model.trim().toLowerCase();
  if (!name) return false;
  if (providerId === "xai") {
    return name.startsWith("grok-") && !name.includes("imagine") && !name.includes("voice");
  }
  if (providerId === "openai") {
    return (
      name.startsWith("gpt-4o") ||
      name.startsWith("gpt-4.1") ||
      name.startsWith("gpt-5") ||
      name.startsWith("gpt-6") ||
      name.startsWith("o1") ||
      name.startsWith("o3") ||
      name.startsWith("o4") ||
      name.includes("vision")
    );
  }
  if (providerId === "openrouter") {
    return /(?:^|\/)(?:grok|gpt-4o|gpt-4\.1|gpt-5|gpt-6|claude|gemini)/.test(name) || name.includes("vision");
  }
  return true;
}

export function chatContentParts(text: string, images: ImageAttachment[]): Array<Record<string, unknown>> {
  return [
    { type: "text", text },
    ...images.map((image) => ({ type: "image_url", image_url: { url: image.dataUrl } })),
  ];
}

/** Responses API image parts. xAI's image-understanding example puts the image first. */
export function responsesContentParts(text: string, images: ImageAttachment[]): Array<Record<string, unknown>> {
  return [
    ...images.map((image) => ({ type: "input_image", image_url: image.dataUrl })),
    { type: "input_text", text },
  ];
}

function mediaTypeOf(file: Blob & { name?: string }): string {
  const raw = file.type === "image/jpg" ? "image/jpeg" : file.type;
  if (raw) return raw;
  const name = file.name?.toLowerCase() ?? "";
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
  if (name.endsWith(".webp")) return "image/webp";
  return "";
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export async function attachmentFromBlob(file: Blob & { name?: string }): Promise<ImageAttachment> {
  const mediaType = mediaTypeOf(file);
  const rejection = imageRejection(mediaType, file.size);
  if (rejection) throw new Error(rejection);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const dataUrl = `data:${mediaType};base64,${bytesToBase64(bytes)}`;
  return { mediaType: mediaType as ImageMediaType, dataUrl };
}
