import { describe, expect, it, vi } from "vitest";
import { runUpdateCheck } from "./updater";

describe("runUpdateCheck", () => {
  it("downloads, installs and relaunches when an update exists", async () => {
    const downloadAndInstall = vi.fn(async () => {});
    const relaunch = vi.fn(async () => {});
    const message = await runUpdateCheck({
      check: async () => ({ version: "0.2.0", downloadAndInstall }),
      relaunch,
    });
    expect(downloadAndInstall).toHaveBeenCalledOnce();
    expect(relaunch).toHaveBeenCalledOnce();
    expect(message).toContain("0.2.0");
  });

  it("says so when there is genuinely no update", async () => {
    const message = await runUpdateCheck({ check: async () => null, relaunch: async () => {} });
    expect(message).toContain("latest version");
  });

  it("never claims no update when the check itself failed", async () => {
    const message = await runUpdateCheck({
      check: async () => {
        throw new Error("manifest 404");
      },
      relaunch: async () => {},
    });
    expect(message).toContain("Could not check for updates");
    expect(message).not.toContain("No update is available");
  });

  it("reports a failed install without relaunching", async () => {
    const relaunch = vi.fn(async () => {});
    const message = await runUpdateCheck({
      check: async () => ({
        version: "0.2.0",
        downloadAndInstall: async () => {
          throw new Error("signature mismatch");
        },
      }),
      relaunch,
    });
    expect(message).toContain("did not finish");
    expect(relaunch).not.toHaveBeenCalled();
  });
});
