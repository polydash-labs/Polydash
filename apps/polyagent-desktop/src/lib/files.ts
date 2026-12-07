/**
 * Local text extraction for files the user attaches. Nothing is uploaded
 * to a third party. The extracted text is what the model sees.
 */

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_FILES = 4;
export const MAX_FILE_CHARS = 20_000;

export interface FileAttachment {
  name: string;
  mediaType: string;
  bytes: number;
  text: string;
}

const TEXT_TYPES = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/tab-separated-values",
  "application/json",
  "application/csv",
]);

export function fileRejection(name: string, mediaType: string, byteLength: number): string | null {
  if (byteLength <= 0) return "That file is empty.";
  if (byteLength > MAX_FILE_BYTES) return "That file is larger than 2 MB.";
  if (!kindOf(name, mediaType)) return "Use a text, Markdown, CSV, JSON, PDF, or Word file.";
  return null;
}

export function isFileAttachment(value: unknown): value is FileAttachment {
  if (!value || typeof value !== "object") return false;
  const file = value as FileAttachment;
  return typeof file.name === "string" && file.name.length > 0
    && typeof file.mediaType === "string"
    && typeof file.bytes === "number"
    && typeof file.text === "string";
}

export function userPromptText(content: string, files?: FileAttachment[]): string {
  const notes = (files ?? []).filter(isFileAttachment).map((file) => {
    const body = file.text.trim() || "(no text could be extracted)";
    return `Attached file ${file.name} (${file.mediaType}, ${file.bytes} bytes):\n${body}`;
  });
  if (!notes.length) return content;
  const text = content.trim();
  return text ? `${text}\n\n${notes.join("\n\n")}` : notes.join("\n\n");
}

function kindOf(name: string, mediaType: string): "text" | "pdf" | "docx" | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf") || mediaType === "application/pdf") return "pdf";
  if (lower.endsWith(".docx") || mediaType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return "docx";
  if (
    TEXT_TYPES.has(mediaType) ||
    mediaType.startsWith("text/") ||
    /\.(txt|md|markdown|csv|tsv|json|log)$/.test(lower)
  ) return "text";
  return null;
}

function safeName(name: string): string {
  const base = name.split(/[/\\]/).pop()?.replace(/[^\w.\- ()]+/g, "_").trim() || "file";
  return base.slice(0, 120);
}

function clip(text: string): string {
  const trimmed = text.replace(/\u0000/g, "").trim();
  if (trimmed.length <= MAX_FILE_CHARS) return trimmed;
  return `${trimmed.slice(0, MAX_FILE_CHARS)}\n…[truncated]`;
}

export async function attachmentFromDocument(file: Blob & { name?: string }): Promise<FileAttachment> {
  const name = safeName(file.name || "file");
  const mediaType = file.type || "application/octet-stream";
  const rejection = fileRejection(name, mediaType, file.size);
  if (rejection) throw new Error(rejection);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = kindOf(name, mediaType);
  let text = "";
  if (kind === "text") text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  else if (kind === "pdf") text = await textFromPdf(bytes);
  else if (kind === "docx") text = await textFromDocx(bytes);
  return { name, mediaType: kind === "pdf" ? "application/pdf" : kind === "docx" ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : mediaType || "text/plain", bytes: file.size, text: clip(text) };
}

export async function textFromPdf(bytes: Uint8Array): Promise<string> {
  const source = latin1(bytes);
  const pieces: string[] = [];
  const matcher = /<<([\s\S]*?)>>\s*stream\r?\n([\s\S]*?)endstream/g;
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(source))) {
    const dict = match[1] ?? "";
    const body = match[2] ?? "";
    const start = match.index + match[0].indexOf(body);
    let raw = bytes.subarray(start, start + body.length);
    if (raw.length && raw[raw.length - 1] === 0x0a) raw = raw.subarray(0, raw.length - 1);
    if (raw.length && raw[raw.length - 1] === 0x0d) raw = raw.subarray(0, raw.length - 1);
    const decoded = dict.includes("FlateDecode") ? await inflate(raw) : raw;
    const text = latin1(decoded);
    if (!/Tj|TJ/.test(text)) continue;
    pieces.push(literals(text));
  }
  return pieces.join(" ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function literals(stream: string): string {
  const out: string[] = [];
  const re = /\((?:\\.|[^\\)])*\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stream))) {
    const body = match[0].slice(1, -1);
    const text = unescapePdf(body).trim();
    if (text) out.push(text);
  }
  return out.join(" ");
}

function unescapePdf(body: string): string {
  let out = "";
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char !== "\\") {
      out += char;
      continue;
    }
    const next = body[index + 1];
    if (next == null) break;
    index += 1;
    if (next === "n") out += "\n";
    else if (next === "r") out += "\r";
    else if (next === "t") out += "\t";
    else if (next === "(" || next === ")" || next === "\\") out += next;
    else if (next >= "0" && next <= "7") {
      let octal = next;
      for (let extra = 0; extra < 2 && body[index + 1] >= "0" && body[index + 1] <= "7"; extra += 1) {
        index += 1;
        octal += body[index];
      }
      out += String.fromCharCode(parseInt(octal, 8));
    } else out += next;
  }
  return out;
}

async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  const formats = ["deflate", "deflate-raw"] as const;
  for (const format of formats) {
    try {
      const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream(format));
      const buffer = await new Response(stream).arrayBuffer();
      return new Uint8Array(buffer);
    } catch {
      continue;
    }
  }
  return bytes;
}

export async function textFromDocx(bytes: Uint8Array): Promise<string> {
  const xml = await zipEntry(bytes, "word/document.xml");
  if (!xml) return "";
  return xml
    .replace(/<w:p[ >]/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function zipEntry(bytes: Uint8Array, wanted: string): Promise<string | null> {
  let offset = 0;
  while (offset + 30 < bytes.length) {
    if (bytes[offset] !== 0x50 || bytes[offset + 1] !== 0x4b || bytes[offset + 2] !== 0x03 || bytes[offset + 3] !== 0x04) {
      offset += 1;
      continue;
    }
    const method = bytes[offset + 8] | (bytes[offset + 9] << 8);
    const compressed = bytes[offset + 18] | (bytes[offset + 19] << 8) | (bytes[offset + 20] << 16) | (bytes[offset + 21] << 24);
    const nameLength = bytes[offset + 26] | (bytes[offset + 27] << 8);
    const extraLength = bytes[offset + 28] | (bytes[offset + 29] << 8);
    const nameStart = offset + 30;
    const name = latin1(bytes.subarray(nameStart, nameStart + nameLength));
    const dataStart = nameStart + nameLength + extraLength;
    const dataEnd = dataStart + compressed;
    if (compressed > 0 && dataEnd <= bytes.length && name === wanted) {
      const payload = bytes.subarray(dataStart, dataEnd);
      const decoded = method === 0 ? payload : method === 8 ? await inflate(payload) : null;
      return decoded ? new TextDecoder("utf-8", { fatal: false }).decode(decoded) : null;
    }
    if (compressed > 0 && dataEnd <= bytes.length) offset = dataEnd;
    else offset += 1;
  }
  return null;
}

function latin1(bytes: Uint8Array): string {
  let out = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    out += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return out;
}
