/**
 * Desktop update flow.
 *
 * The old check only *reported* an available version and, worse, reported
 * "No update is available" when the check itself failed (missing manifest,
 * offline, bad signature) — a false all-clear. Now a found update is
 * downloaded, installed, and the app relaunches; a failed check says so.
 */

export interface UpdateHandle {
  version: string;
  downloadAndInstall: () => Promise<void>;
}

export interface UpdaterDeps {
  check: () => Promise<UpdateHandle | null>;
  relaunch: () => Promise<void>;
}

export async function runUpdateCheck(deps: UpdaterDeps): Promise<string> {
  let update: UpdateHandle | null;
  try {
    update = await deps.check();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return `Could not check for updates${detail ? `: ${detail}` : "."} You may not be on the latest version.`;
  }
  if (!update) return "No update is available. You are on the latest version.";
  try {
    await update.downloadAndInstall();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return `Version ${update.version} is available, but the install did not finish${detail ? `: ${detail}` : "."} Try again, or download it from the Polyagent GitHub release.`;
  }
  await deps.relaunch();
  return `Version ${update.version} installed. Restarting Polyagent…`;
}
