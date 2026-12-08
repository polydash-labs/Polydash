/**
 * Local files on this computer: per-folder permission, plain words.
 *
 * The rule is simple: Polyagent can read files only inside folders the user
 * chose in Settings, and it always asks before changing, deleting, or
 * running anything. Nothing here is a default — no folder is shared until
 * the user adds it, and the home folder and the whole disk can never be
 * shared. Revoking a folder is one click in Settings.
 *
 * Two gates enforce this. This file does the lexical gate (pure functions,
 * fully testable): it normalises paths and refuses anything outside the
 * granted folders, including `..` escapes. The Rust commands in
 * src-tauri/src/lib.rs do the second gate: they canonicalise the path
 * (which resolves symlinks) and check containment again before touching
 * the disk. A path has to pass both gates.
 *
 * Granted folders live in the local SQLite settings store under the
 * `localFolders` key, as JSON. They never leave this computer.
 */

export interface GrantedFolder {
  /** Canonical absolute path, as returned by the desktop backend. */
  path: string;
  /** Unix milliseconds when the user shared the folder. */
  addedAt: number;
}

export const LOCAL_FOLDERS_SETTING = "localFolders";

/** Reads are capped so one big file cannot flood a chat turn. */
export const MAX_LOCAL_READ_BYTES = 1_048_576;
export const MAX_LOCAL_READ_CHARS = 20_000;
export const MAX_LOCAL_LIST_ENTRIES = 200;
export const MAX_LOCAL_SEARCH_RESULTS = 50;

export interface LocalFileEntry {
  name: string;
  path: string;
  kind: "file" | "folder";
  /** Bytes, or null for folders and unreadable entries. */
  size: number | null;
}

export interface LocalSearchHit {
  path: string;
  /** 1-based line number for a content match; omitted for a name match. */
  line?: number;
  snippet: string;
}

export interface LocalRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** The native side. Implemented by the Tauri commands in src-tauri/src/lib.rs. */
export interface LocalFilesBackend {
  /** Resolve a typed path to its real absolute path, plus the user's home folder. */
  canonicalize(path: string): Promise<{ path: string; home: string }>;
  list(path: string, grants: string[]): Promise<LocalFileEntry[]>;
  read(path: string, grants: string[]): Promise<{ content: string; bytes: number; truncated: boolean }>;
  write(path: string, content: string, grants: string[]): Promise<void>;
  search(query: string, grants: string[]): Promise<LocalSearchHit[]>;
  run(input: {
    runtime: "node" | "python3";
    id: string;
    scriptName: string;
    code: string;
    cwd: string;
    timeoutMs: number;
    grants: string[];
  }): Promise<LocalRunResult>;
}

export type GateResult = { ok: true; folder: GrantedFolder } | { ok: false; message: string };

function isWindowsPath(value: string): boolean {
  return /^[a-zA-Z]:/.test(value) || value.includes("\\");
}

/**
 * Normalise a path for comparison: backslashes become slashes, `.` and
 * `..` segments resolve lexically, duplicate and trailing slashes go away,
 * and a Windows `\\?\` prefix is stripped. The result is absolute when the
 * input was absolute; a relative input stays relative.
 */
export function normalizePath(value: string): string {
  let text = value.trim();
  // Strip the Windows extended-length prefix (\\?\) before anything else.
  if (text.startsWith("\\\\?\\")) text = text.slice(4);
  text = text.replace(/\\/g, "/");
  const drive = /^[a-zA-Z]:/.exec(text);
  const prefix = drive ? `${drive[0].toLowerCase()}` : "";
  if (drive) text = text.slice(2);
  const absolute = text.startsWith("/");
  const parts: string[] = [];
  for (const part of text.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length && parts[parts.length - 1] !== "..") parts.pop();
      else if (!absolute) parts.push("..");
      continue;
    }
    parts.push(part);
  }
  const joined = parts.join("/");
  if (absolute) return `${prefix}/${joined}`;
  if (prefix) return joined ? `${prefix}/${joined}` : prefix;
  return joined || ".";
}

function samePath(a: string, b: string): boolean {
  if (isWindowsPath(a) || isWindowsPath(b)) return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

/** True when `target` is the folder itself or lives inside it. */
export function isPathInside(folder: string, target: string): boolean {
  const base = normalizePath(folder);
  const path = normalizePath(target);
  if (samePath(base, path)) return true;
  const baseSlash = base.endsWith("/") ? base : `${base}/`;
  if (isWindowsPath(base) || isWindowsPath(path)) {
    return path.toLowerCase().startsWith(baseSlash.toLowerCase());
  }
  return path.startsWith(baseSlash);
}

/** Folders that can never be shared, even if the user types them. */
const NEVER_GRANTABLE = [
  "/",
  "/system",
  "/etc",
  "/usr",
  "/bin",
  "/sbin",
  "/private",
  "/windows",
  "c:/windows",
  "c:/windows/system32",
];

/**
 * A folder can be shared when it is a real folder below the user's home
 * folder tree — never the disk root, never the home folder itself, never
 * a parent of home, and never a system folder. Returns a plain-language
 * reason when it cannot be shared.
 */
export function grantableFolder(path: string, home: string): { ok: true } | { ok: false; message: string } {
  const folder = normalizePath(path);
  const homePath = home ? normalizePath(home) : "";
  if (!folder || folder === "." || !folder.startsWith("/") && !/^[a-z]:\//.test(folder)) {
    return { ok: false, message: "Type the full folder path, starting from the top of the disk — for example /Users/you/Documents/projects." };
  }
  if (NEVER_GRANTABLE.some((blocked) => folder.toLowerCase() === blocked)) {
    return { ok: false, message: "That is a system folder. Polyagent never reads system folders." };
  }
  if (homePath) {
    if (samePath(folder, homePath)) {
      return { ok: false, message: "Your whole home folder is too broad. Share one folder inside it instead, like Documents or a project folder." };
    }
    if (isPathInside(folder, homePath)) {
      return { ok: false, message: "That folder contains your whole home folder. Share one folder inside your home folder instead." };
    }
  }
  return { ok: true };
}

export function parseGrantedFolders(raw: string | null): GrantedFolder[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    const folders: GrantedFolder[] = [];
    for (const item of value) {
      if (!item || typeof item !== "object") continue;
      const record = item as Partial<GrantedFolder>;
      if (typeof record.path !== "string" || !record.path.trim()) continue;
      folders.push({ path: normalizePath(record.path), addedAt: typeof record.addedAt === "number" ? record.addedAt : 0 });
    }
    return folders;
  } catch {
    return [];
  }
}

export function serializeGrantedFolders(folders: GrantedFolder[]): string {
  return JSON.stringify(folders.map((folder) => ({ path: folder.path, addedAt: folder.addedAt })));
}

export function addGrantedFolder(folders: GrantedFolder[], path: string, now = Date.now()): GrantedFolder[] {
  const normalized = normalizePath(path);
  if (folders.some((folder) => samePath(folder.path, normalized))) return folders;
  return [...folders, { path: normalized, addedAt: now }];
}

export function removeGrantedFolder(folders: GrantedFolder[], path: string): GrantedFolder[] {
  const normalized = normalizePath(path);
  return folders.filter((folder) => !samePath(folder.path, normalized));
}

function noFoldersMessage(action: "read" | "change"): string {
  return action === "read"
    ? "Polyagent can't read files on this computer yet. Add a folder in Settings → Your files on this computer, then ask again."
    : "Polyagent can't change files on this computer yet. Add a folder in Settings → Your files on this computer, then ask again.";
}

function outsideMessage(action: "read" | "change", folders: GrantedFolder[]): string {
  const list = folders.map((folder) => folder.path).join(", ");
  return action === "read"
    ? `That file is outside the folders you shared (${list}). Polyagent can only read files inside those folders. Add the folder in Settings first, or pick a file inside one you already shared.`
    : `That file is outside the folders you shared (${list}). Polyagent can only change files inside those folders. Add the folder in Settings first.`;
}

/** The lexical gate for reads: the path must sit inside a granted folder. */
export function checkLocalRead(folders: GrantedFolder[], path: string): GateResult {
  if (!folders.length) return { ok: false, message: noFoldersMessage("read") };
  const found = folders.find((folder) => isPathInside(folder.path, path));
  if (!found) return { ok: false, message: outsideMessage("read", folders) };
  return { ok: true, folder: found };
}

/** The lexical gate for writes: same containment rule, stricter wording. */
export function checkLocalWrite(folders: GrantedFolder[], path: string): GateResult {
  if (!folders.length) return { ok: false, message: noFoldersMessage("change") };
  const found = folders.find((folder) => isPathInside(folder.path, path));
  if (!found) return { ok: false, message: outsideMessage("change", folders) };
  return { ok: true, folder: found };
}

export function describeGrantedFolders(folders: GrantedFolder[]): string {
  if (!folders.length) return "No folders are shared yet.";
  return folders.map((folder) => folder.path).join(", ");
}

/**
 * The service the chat tools call. It owns the grant list (read fresh on
 * every call, so a revoke in Settings takes effect immediately) and runs
 * the lexical gate before any backend call. The backend runs the second,
 * canonical gate in Rust before touching the disk.
 */
export class LocalFiles {
  constructor(
    private readonly backend: LocalFilesBackend,
    private readonly getGrants: () => GrantedFolder[],
  ) {}

  grants(): GrantedFolder[] {
    return this.getGrants();
  }

  grantPaths(): string[] {
    return this.getGrants().map((folder) => folder.path);
  }

  /** Resolve what the user typed to the real folder path, for the grant flow. */
  canonicalize(path: string): Promise<{ path: string; home: string }> {
    return this.backend.canonicalize(path);
  }

  async listFiles(path: string): Promise<string> {
    const grants = this.getGrants();
    const gate = checkLocalRead(grants, path);
    if (!gate.ok) return gate.message;
    try {
      const entries = await this.backend.list(path, this.grantPaths());
      if (!entries.length) return `The folder ${normalizePath(path)} is empty.`;
      const lines = entries.map((entry) =>
        entry.kind === "folder"
          ? `${entry.name}/`
          : entry.size == null
            ? entry.name
            : `${entry.name} (${entry.size} bytes)`,
      );
      return `Files in ${normalizePath(path)}:\n${lines.join("\n")}`;
    } catch (error) {
      return localErrorText(error);
    }
  }

  async readFile(path: string): Promise<string> {
    const grants = this.getGrants();
    const gate = checkLocalRead(grants, path);
    if (!gate.ok) return gate.message;
    try {
      const result = await this.backend.read(path, this.grantPaths());
      const clipped = result.content.length > MAX_LOCAL_READ_CHARS
        ? `${result.content.slice(0, MAX_LOCAL_READ_CHARS)}\n…[truncated]`
        : result.content;
      const note = result.truncated || result.content.length > MAX_LOCAL_READ_CHARS
        ? "\n[This file is longer than shown — the first part is above.]"
        : "";
      return `File ${normalizePath(path)} (${result.bytes} bytes):\n${clipped}${note}`;
    } catch (error) {
      return localErrorText(error);
    }
  }

  async searchFiles(query: string, folder?: string): Promise<string> {
    const grants = this.getGrants();
    if (!grants.length) return noFoldersMessage("read");
    const needle = query.trim();
    if (!needle) return "Tell me what to search for.";
    if (folder) {
      const gate = checkLocalRead(grants, folder);
      if (!gate.ok) return gate.message;
    }
    try {
      const hits = await this.backend.search(needle, folder ? [folder] : this.grantPaths());
      if (!hits.length) return `Nothing matched "${needle}" in the folders you shared.`;
      const lines = hits.map((hit) => (hit.line ? `${hit.path}:${hit.line}: ${hit.snippet}` : `${hit.path}: ${hit.snippet}`));
      return `Matches for "${needle}":\n${lines.join("\n")}`;
    } catch (error) {
      return localErrorText(error);
    }
  }

  async writeFile(path: string, content: string): Promise<string> {
    const grants = this.getGrants();
    const gate = checkLocalWrite(grants, path);
    if (!gate.ok) return gate.message;
    try {
      await this.backend.write(path, content, this.grantPaths());
      return `Saved ${normalizePath(path)}.`;
    } catch (error) {
      return localErrorText(error);
    }
  }

  /**
   * Run Python or JavaScript on this computer. The caller (the approval
   * classifier) must have asked the user first — this method does not
   * re-prompt, it only enforces the sandbox rules. The runner is imported
   * lazily because it imports the gates from this file.
   */
  async runCode(input: { language: string; code: string; folder?: string }): Promise<string> {
    const { planLocalRun, runLocalCode } = await import("./local-runner");
    const grants = this.getGrants();
    const planned = planLocalRun({ language: input.language, code: input.code, folder: input.folder, grants });
    if (!planned.ok) return planned.message;
    try {
      return await runLocalCode(this.backend, planned.plan, input.code, grants);
    } catch (error) {
      return localErrorText(error);
    }
  }
}

/**
 * Backend errors are already plain-language on the Rust side. Anything else
 * (for example a missing command in an older build) becomes a next step
 * instead of a raw dump.
 */
export function localErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/localfs_|not found|unknown command|Cannot find|no such command/i.test(message)) {
    return "Local file access needs the newest desktop app. Check for updates in Settings, then try again.";
  }
  return message || "That did not work. Try again, or pick a different file.";
}
