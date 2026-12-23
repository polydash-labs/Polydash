/**
 * Attach-a-file reading for Polyagent chat (Dec 22, 2026).
 * Extraction happens entirely on the user's device: the file never
 * uploads anywhere — only the extracted text (capped) rides the one
 * chat request, fenced as untrusted data. Supports txt/md/csv/json/
 * log/xml/html (plain text), .docx (zip + document.xml), and text
 * PDFs (FlateDecode streams, Tj/TJ operators). Scanned/image PDFs
 * have no text layer — the caller tells the user to use Camera.
 */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_FILE_TEXT_CHARS = 28_000;
export const FILE_ACCEPT = ".pdf,.docx,.txt,.md,.markdown,.csv,.tsv,.json,.log,.xml,.html,.htm,.rtf,text/*,application/pdf,application/json";

export interface ExtractedFile { name: string; text: string; truncated: boolean; }

function cap(name: string, text: string): ExtractedFile {
  const clean = text.replace(/\u0000/g, "").trim();
  return { name, text: clean.slice(0, MAX_FILE_TEXT_CHARS), truncated: clean.length > MAX_FILE_TEXT_CHARS };
}

export function stripXml(xml: string): string {
  return xml
    .replace(/<w:p[\s>]/g, "\n<w:p ")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
}

/** Minimal zip reader: find one entry, inflate it (docx = zip). */
async function unzipEntry(bytes: Uint8Array, wanted: string): Promise<Uint8Array | null> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 0;
  while (off + 30 <= bytes.length && view.getUint32(off, true) === 0x04034b50) {
    const method = view.getUint16(off + 8, true);
    const compSize = view.getUint32(off + 18, true);
    const nameLen = view.getUint16(off + 26, true);
    const extraLen = view.getUint16(off + 28, true);
    const name = new TextDecoder().decode(bytes.slice(off + 30, off + 30 + nameLen));
    const dataStart = off + 30 + nameLen + extraLen;
    const data = bytes.slice(dataStart, dataStart + compSize);
    if (name === wanted) {
      if (method === 0) return data;
      if (method !== 8) return null;
      const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    off = dataStart + compSize;
  }
  return null;
}

function pdfUnescape(s: string): string {
  return s.replace(/\\n/g, "\n").replace(/\\r/g, "").replace(/\\t/g, " ")
    .replace(/\\([()\\])/g, "$1").replace(/\\[0-7]{1,3}/g, " ");
}

/** Pull shown text out of one PDF content stream. */
export function pdfStreamText(content: string): string {
  const out: string[] = [];
  const re = /\((?:\\.|[^()\\])*\)\s*(?:Tj|'|")|\[(?:\\.|[^\]])*\]\s*TJ/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    const strings = m[0].match(/\((?:\\.|[^()\\])*\)/g) ?? [];
    out.push(strings.map((x) => pdfUnescape(x.slice(1, -1))).join(""));
  }
  return out.join("\n");
}

async function extractPdf(bytes: Uint8Array): Promise<string> {
  // Byte-preserving decode (TextDecoder "latin1" is really windows-1252
  // and would corrupt compressed streams).
  let raw = "";
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  const texts: string[] = [];
  const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const chunk = m[1];
    let content = chunk;
    try {
      const data = Uint8Array.from(chunk, (c) => c.charCodeAt(0) & 0xff);
      const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate"));
      const out = new Uint8Array(await new Response(stream).arrayBuffer());
      content = "";
      for (let i = 0; i < out.length; i += 8192) content += String.fromCharCode(...out.subarray(i, i + 8192));
    } catch { /* uncompressed stream: use as-is */ }
    const t = pdfStreamText(content);
    if (t.trim()) texts.push(t);
  }
  return texts.join("\n\n");
}

export async function extractFileText(file: File): Promise<ExtractedFile> {
  if (file.size > MAX_FILE_BYTES) throw new Error("That file is over 10 MB — send a smaller file or split it.");
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (["txt", "md", "markdown", "csv", "tsv", "json", "log", "xml", "html", "htm", "rtf"].includes(ext) || file.type.startsWith("text/")) {
    return cap(file.name, await file.text());
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (ext === "docx") {
    const xml = await unzipEntry(bytes, "word/document.xml");
    if (!xml) throw new Error("That Word file could not be read — try saving it as PDF or text.");
    return cap(file.name, stripXml(new TextDecoder().decode(xml)));
  }
  if (ext === "pdf" || file.type === "application/pdf") {
    const text = await extractPdf(bytes);
    if (!text.trim()) throw new Error("No readable text in that PDF (it may be a scan) — use Camera to photograph the page instead.");
    return cap(file.name, text);
  }
  throw new Error("That file type is not supported yet — send PDF, Word (.docx), text, Markdown, CSV, or JSON. For images, use Camera or Photo.");
}
