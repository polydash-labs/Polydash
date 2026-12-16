import { COMPUTER_SETUP_MESSAGE } from "./computer";
import { PersistQueue } from "./persist-queue";
import { runUpdateCheck } from "./updater";

const previewKeys = new Map<string, string>();

export function inTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: call } = await import("@tauri-apps/api/core");
  return call<T>(command, args);
}

export async function keychainSet(account: string, secret: string): Promise<void> {
  if (!secret.trim()) throw new Error("Enter a value to save.");
  if (!inTauri()) {
    previewKeys.set(account, secret.trim());
    return;
  }
  await invoke("keychain_set", { account, secret: secret.trim() });
}

export async function keychainGet(account: string): Promise<string | null> {
  if (!inTauri()) return previewKeys.get(account) ?? null;
  return invoke<string | null>("keychain_get", { account });
}

export async function keychainHas(account: string): Promise<boolean> {
  if (!inTauri()) return previewKeys.has(account);
  return invoke<boolean>("keychain_has", { account });
}

export async function keychainDelete(account: string): Promise<void> {
  if (!inTauri()) {
    previewKeys.delete(account);
    return;
  }
  await invoke("keychain_delete", { account });
}

export async function readDatabase(): Promise<Uint8Array | null> {
  if (!inTauri()) {
    const raw = localStorage.getItem("polyagent.sqlite.b64");
    if (!raw) return null;
    const binary = atob(raw);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  const bytes = await invoke<number[] | null>("app_file_read", { name: "polyagent.sqlite" });
  return bytes ? Uint8Array.from(bytes) : null;
}

async function writeDatabaseNow(bytes: Uint8Array): Promise<void> {
  if (!inTauri()) {
    let binary = "";
    const size = 0x8000;
    for (let i = 0; i < bytes.length; i += size) {
      binary += String.fromCharCode(...bytes.subarray(i, i + size));
    }
    localStorage.setItem("polyagent.sqlite.b64", btoa(binary));
    return;
  }
  await invoke("app_file_write", { name: "polyagent.sqlite", bytes: Array.from(bytes) });
}

// One write at a time, latest snapshot wins: concurrent persist() calls
// used to race, and a slow older write could roll the database backwards.
const databaseWrites = new PersistQueue(writeDatabaseNow);

export function writeDatabase(bytes: Uint8Array): Promise<void> {
  return databaseWrites.enqueue(bytes);
}

export async function backupCorruptDatabase(bytes: Uint8Array): Promise<void> {
  if (!inTauri()) return;
  await invoke("app_file_write", { name: `polyagent.sqlite.corrupt-${Date.now()}`, bytes: Array.from(bytes) });
}

export async function computerCall(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  if (!inTauri()) {
    if (method === "status" || method === "start") {
      return { status: "needs_key", message: `${COMPUTER_SETUP_MESSAGE} Open the desktop app to run the sandbox host.` };
    }
    if (method === "stop") return { status: "stopped", message: "The computer is not running." };
    throw new Error("The cloud computer runs in the desktop app.");
  }
  return invoke("computer_call", { method, params });
}

export async function stdioStart(id: string, command: string, args: string[], env: Record<string, string>): Promise<void> {
  if (!inTauri()) throw new Error("Stdio MCP servers run in the desktop app.");
  await invoke("mcp_stdio_start", { id, command, args, env });
}

export async function stdioRequest(id: string, message: Record<string, unknown>): Promise<unknown> {
  if (!inTauri()) throw new Error("Stdio MCP servers run in the desktop app.");
  return invoke("mcp_stdio_request", { id, message });
}

export async function oauthListen(): Promise<number> {
  if (!inTauri()) throw new Error("Connect from the installed Polyagent app so the browser can return here.");
  return invoke<number>("oauth_loopback_start");
}

export async function oauthWait(timeoutMs: number): Promise<{ code: string; state: string; ticket: string; error: string; email: string }> {
  if (!inTauri()) throw new Error("Connect from the installed Polyagent app so the browser can return here.");
  return invoke("oauth_loopback_wait", { timeoutMs });
}

export async function openExternal(url: string): Promise<void> {
  if (!inTauri()) throw new Error("Connect from the installed Polyagent app so the browser can return here.");
  await invoke("open_external", { url });
}

export async function stdioStop(id: string): Promise<void> {
  if (!inTauri()) return;
  await invoke("mcp_stdio_stop", { id });
}

export async function notify(title: string, body: string): Promise<void> {
  const clipped = body.slice(0, 240);
  if (!inTauri()) {
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      new Notification(title, { body: clipped });
    }
    return;
  }
  const { sendNotification, isPermissionGranted, requestPermission } = await import("@tauri-apps/plugin-notification");
  let granted = await isPermissionGranted();
  if (!granted) {
    const permission = await requestPermission();
    granted = permission === "granted";
  }
  if (granted) sendNotification({ title, body: clipped });
}

export async function checkForUpdate(): Promise<string> {
  if (!inTauri()) return "Updates are checked in the installed app.";
  const { check } = await import("@tauri-apps/plugin-updater");
  const { relaunch } = await import("@tauri-apps/plugin-process");
  return runUpdateCheck({
    check: async () => {
      const update = await check();
      if (!update) return null;
      return { version: update.version, downloadAndInstall: () => update.downloadAndInstall() };
    },
    relaunch,
  });
}
