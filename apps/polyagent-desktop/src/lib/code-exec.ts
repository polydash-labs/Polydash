/**
 * Run Python or JavaScript on the existing E2B computer. The source is
 * written to a file. The shell command is only the interpreter and that
 * path, so the user's code is not interpolated into the shell.
 */

import type { CloudComputer } from "./computer";

export const CODE_RESULT_PREFIX = "POLYAGENT_CODE_RESULT\n";
const MAX_CODE_CHARS = 20_000;
const MAX_OUTPUT_FILES = 3;
const MAX_FILE_BASE64 = 160_000;

export interface CodeFile {
  name: string;
  mediaType: string;
  text?: string;
  dataUrl?: string;
}

export interface CodeResult {
  language: "python" | "javascript";
  exitCode: number;
  stdout: string;
  stderr: string;
  files: CodeFile[];
}

export function formatCodeResult(result: CodeResult): string {
  return CODE_RESULT_PREFIX + JSON.stringify(result);
}

export function parseCodeResult(content: string): CodeResult | null {
  if (!content.startsWith(CODE_RESULT_PREFIX)) return null;
  try {
    const value = JSON.parse(content.slice(CODE_RESULT_PREFIX.length)) as Partial<CodeResult>;
    if (value.language !== "python" && value.language !== "javascript") return null;
    if (typeof value.exitCode !== "number" || typeof value.stdout !== "string" || typeof value.stderr !== "string") return null;
    const files = Array.isArray(value.files) ? value.files.filter(isCodeFile) : [];
    return { language: value.language, exitCode: value.exitCode, stdout: value.stdout, stderr: value.stderr, files };
  } catch {
    return null;
  }
}

function isCodeFile(value: unknown): value is CodeFile {
  if (!value || typeof value !== "object") return false;
  const file = value as CodeFile;
  return typeof file.name === "string" && typeof file.mediaType === "string";
}

/** Drop image bytes before the tool result is sent back to the model. */
export function modelToolContent(content: string): string {
  const parsed = parseCodeResult(content);
  if (!parsed) return content;
  const files = parsed.files.map((file) => {
    if (file.dataUrl) return `file ${file.name} (${file.mediaType})`;
    return file.text ? `file ${file.name}:\n${file.text}` : `file ${file.name}`;
  });
  return [`exit ${parsed.exitCode}`, parsed.stdout, parsed.stderr, ...files].filter((part) => part.trim().length > 0).join("\n");
}

export function codeRunCommand(id: string, language: "python" | "javascript"): { dir: string; script: string; command: string } {
  if (!/^[a-f0-9]{16}$/.test(id)) throw new Error("Bad code run id.");
  const dir = `/tmp/polyagent-run/${id}`;
  const script = language === "python" ? "main.py" : "main.mjs";
  const runtime = language === "python" ? "python3" : "node";
  return { dir, script, command: `${runtime} ${dir}/${script}` };
}

function mediaTypeFor(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".md")) return "text/markdown";
  return "text/plain";
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function encodeCommand(language: "python" | "javascript", path: string): string {
  if (language === "python") {
    return `python3 -c "import base64,pathlib,sys; sys.stdout.write(base64.b64encode(pathlib.Path(sys.argv[1]).read_bytes()).decode())" ${path}`;
  }
  return `node -e "process.stdout.write(require('fs').readFileSync(process.argv[1]).toString('base64'))" ${path}`;
}

export async function runUserCode(computer: CloudComputer, language: string, code: string, id = newRunId()): Promise<string> {
  if (language !== "python" && language !== "javascript") return "Language must be python or javascript.";
  const source = code ?? "";
  if (!source.trim()) return "There is no code to run.";
  if (source.length > MAX_CODE_CHARS) return "That program is longer than 20,000 characters.";
  const current = await computer.status();
  if (current.status !== "running") {
    return "The cloud computer is not running. Start it from the Computer panel before running code.";
  }
  const planned = codeRunCommand(id, language);
  await computer.shell(`mkdir -p ${planned.dir}`);
  await computer.writeFile(`${planned.dir}/${planned.script}`, source);
  const ran = await computer.shell(planned.command);
  const listed = await computer.shell(`ls -1 --color=never ${planned.dir}`);
  const names = listed.stdout.split("\n").map((name) => name.trim()).filter((name) => /^[\w.-]+$/.test(name) && name !== planned.script);
  const files: CodeFile[] = [];
  for (const name of names.slice(0, MAX_OUTPUT_FILES)) {
    const encoded = await computer.shell(encodeCommand(language, `${planned.dir}/${name}`));
    const b64 = encoded.stdout.trim();
    if (!b64 || b64.length > MAX_FILE_BASE64) continue;
    const mediaType = mediaTypeFor(name);
    if (mediaType.startsWith("image/")) {
      files.push({ name, mediaType, dataUrl: `data:${mediaType};base64,${b64}` });
      continue;
    }
    const text = new TextDecoder("utf-8", { fatal: false }).decode(decodeBase64(b64)).slice(0, 8_000);
    files.push({ name, mediaType, text });
  }
  return formatCodeResult({
    language,
    exitCode: ran.exitCode,
    stdout: ran.stdout.slice(0, 8_000),
    stderr: ran.stderr.slice(0, 4_000),
    files,
  });
}

export function newRunId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
