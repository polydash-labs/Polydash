/**
 * Run code on this computer, in a sandbox with hard limits.
 *
 * The shape mirrors the E2B runner in code-exec.ts, but the program runs
 * locally instead of in a cloud sandbox. The model never supplies a shell
 * string: the runner is always an argv pair — the interpreter plus the path
 * of a script file the app wrote. No pipes, no redirects, no `&&`, no
 * interpolation of user code into a command line.
 *
 * Limits, enforced on both sides:
 * - Only `node` (JavaScript) and `python3` (Python). Anything else is refused.
 * - The working folder must sit inside a folder the user shared.
 * - 30 seconds, then the process is killed.
 * - Stdout is capped at 8,000 characters, stderr at 4,000.
 * - No network by default: the Rust side starts the process with a clean
 *   environment (no proxy variables, no inherited secrets) and the program
 *   runs as the user's own account with no extra privileges. That is not a
 *   network firewall — a program that really wants the network can still
 *   reach it, which is why every run asks the user first.
 * - Every run asks first: local_run_code classifies as `mutate`.
 */

import { formatCodeResult } from "./code-exec";
import { checkLocalRead, normalizePath, type GrantedFolder, type LocalFilesBackend } from "./local-files";

export const LOCAL_RUN_TIMEOUT_MS = 30_000;
export const MAX_LOCAL_CODE_CHARS = 20_000;
export const MAX_LOCAL_RUN_STDOUT = 8_000;
export const MAX_LOCAL_RUN_STDERR = 4_000;

export type LocalLanguage = "python" | "javascript";

export interface LocalRunPlan {
  runtime: "node" | "python3";
  language: LocalLanguage;
  /** 16 hex chars, same shape as the E2B run ids. */
  id: string;
  scriptName: string;
  /** Working folder, normalised. */
  cwd: string;
}

const RUN_ID = /^[a-f0-9]{16}$/;

export function newLocalRunId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Plan a local run without executing anything. Returns a plain-language
 * refusal when the request breaks a rule, so the tool result can say why.
 */
export function planLocalRun(input: {
  language: string;
  code: string;
  folder?: string;
  grants: GrantedFolder[];
  id?: string;
}): { ok: true; plan: LocalRunPlan } | { ok: false; message: string } {
  const language = input.language.trim().toLowerCase();
  if (language !== "python" && language !== "javascript") {
    return { ok: false, message: "Polyagent can run Python or JavaScript on this computer. Pick one of those." };
  }
  const code = input.code ?? "";
  if (!code.trim()) return { ok: false, message: "There is no code to run." };
  if (code.length > MAX_LOCAL_CODE_CHARS) {
    return { ok: false, message: "That program is longer than 20,000 characters. Shorten it and try again." };
  }
  if (!input.grants.length) {
    return { ok: false, message: "Polyagent can't run code on this computer yet. Add a folder in Settings → Your files on this computer, then ask again." };
  }
  const folder = input.folder?.trim() ? normalizePath(input.folder) : input.grants[0].path;
  const gate = checkLocalRead(input.grants, folder);
  if (!gate.ok) return { ok: false, message: gate.message };
  const id = input.id ?? newLocalRunId();
  if (!RUN_ID.test(id)) return { ok: false, message: "Bad code run id." };
  return {
    ok: true,
    plan: {
      runtime: language === "python" ? "python3" : "node",
      language,
      id,
      scriptName: language === "python" ? "main.py" : "main.mjs",
      cwd: folder,
    },
  };
}

export function clipRunOutput(text: string, cap: number): string {
  if (text.length <= cap) return text;
  return `${text.slice(0, cap)}\n…[output cut off]`;
}

/**
 * Run the planned program through the backend and shape the result the
 * same way the E2B runner does, so the model sees the same format.
 * The argv the backend receives is only [runtime, script path] — the
 * source itself is passed as a file body, never as a command argument.
 */
export async function runLocalCode(
  backend: LocalFilesBackend,
  plan: LocalRunPlan,
  code: string,
  grants: GrantedFolder[],
): Promise<string> {
  const result = await backend.run({
    runtime: plan.runtime,
    id: plan.id,
    scriptName: plan.scriptName,
    code,
    cwd: plan.cwd,
    timeoutMs: LOCAL_RUN_TIMEOUT_MS,
    grants: grants.map((folder) => folder.path),
  });
  const stdout = clipRunOutput(result.stdout, MAX_LOCAL_RUN_STDOUT);
  const stderr = clipRunOutput(result.stderr, MAX_LOCAL_RUN_STDERR);
  const timedOut = result.timedOut
    ? `\n[Stopped after ${LOCAL_RUN_TIMEOUT_MS / 1000} seconds — the program was still running.]`
    : "";
  return formatCodeResult({
    language: plan.language,
    exitCode: result.exitCode,
    stdout: `${stdout}${timedOut}`,
    stderr,
    files: [],
  });
}
