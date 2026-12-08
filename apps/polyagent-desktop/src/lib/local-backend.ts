/**
 * The Tauri side of local file access: thin wrappers around the Rust
 * commands in src-tauri/src/lib.rs (`localfs_*`). Same shape as
 * platform.ts — dynamic import of @tauri-apps/api/core, and a plain
 * sentence outside the installed app instead of a crash.
 *
 * Nothing in this file decides what is allowed: the gates live in
 * local-files.ts (lexical, TypeScript) and in the Rust commands
 * (canonical, symlink-safe). This file only carries the call across.
 */

import type { LocalFilesBackend } from "./local-files";
import { inTauri } from "./platform";

const NOT_INSTALLED = "Local files work in the installed desktop app. Open Polyagent from your computer and add a folder in Settings.";

async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: call } = await import("@tauri-apps/api/core");
  return call<T>(command, args);
}

export class TauriLocalFilesBackend implements LocalFilesBackend {
  async canonicalize(path: string): Promise<{ path: string; home: string }> {
    if (!inTauri()) throw new Error(NOT_INSTALLED);
    return invoke<{ path: string; home: string }>("localfs_canonicalize", { path });
  }

  async list(path: string, grants: string[]) {
    if (!inTauri()) throw new Error(NOT_INSTALLED);
    return invoke<Array<{ name: string; path: string; kind: "file" | "folder"; size: number | null }>>("localfs_list", { path, grants });
  }

  async read(path: string, grants: string[]) {
    if (!inTauri()) throw new Error(NOT_INSTALLED);
    return invoke<{ content: string; bytes: number; truncated: boolean }>("localfs_read", { path, grants });
  }

  async write(path: string, content: string, grants: string[]): Promise<void> {
    if (!inTauri()) throw new Error(NOT_INSTALLED);
    await invoke("localfs_write", { path, content, grants });
  }

  async search(query: string, grants: string[]) {
    if (!inTauri()) throw new Error(NOT_INSTALLED);
    return invoke<Array<{ path: string; line?: number; snippet: string }>>("localfs_search", { query, grants });
  }

  async run(input: {
    runtime: "node" | "python3";
    id: string;
    scriptName: string;
    code: string;
    cwd: string;
    timeoutMs: number;
    grants: string[];
  }) {
    if (!inTauri()) throw new Error(NOT_INSTALLED);
    return invoke<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean }>("localfs_run", {
      runtime: input.runtime,
      id: input.id,
      scriptName: input.scriptName,
      code: input.code,
      cwd: input.cwd,
      timeoutMs: input.timeoutMs,
      grants: input.grants,
    });
  }
}
