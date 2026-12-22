import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chooseRelease, pickDownloads, releaseVersion, type GithubRelease } from "./releases.ts";

const sample: GithubRelease[] = [
  {
    tag_name: "v1.4.0",
    draft: false,
    prerelease: false,
    html_url: "https://github.com/polydash-labs/Polydash/releases/tag/v1.4.0",
    assets: [{ name: "checksums.txt", browser_download_url: "https://example.com/c", size: 10 }],
  },
  {
    tag_name: "polyagent-v0.1.0",
    draft: false,
    prerelease: false,
    html_url: "https://github.com/polydash-labs/Polydash/releases/tag/polyagent-v0.1.0",
    assets: [
      { name: "Polyagent_0.1.0_universal.dmg", browser_download_url: "https://example.com/mac", size: 80_000_000 },
      { name: "Polyagent_0.1.0_aarch64.dmg", browser_download_url: "https://example.com/arm", size: 40_000_000 },
      { name: "Polyagent_0.1.0_x64-setup.exe", browser_download_url: "https://example.com/win", size: 10_000_000 },
      { name: "Polyagent_0.1.0_x64_en-US.msi", browser_download_url: "https://example.com/msi", size: 12_000_000 },
      { name: "Polyagent_0.1.0_amd64.deb", browser_download_url: "https://example.com/deb", size: 70_000_000 },
      { name: "Polyagent_0.1.0_amd64.AppImage", browser_download_url: "https://example.com/appimage", size: 90_000_000 },
      { name: "Polyagent_0.1.0_amd64.AppImage.sig", browser_download_url: "https://example.com/sig", size: 400 },
      { name: "latest.json", browser_download_url: "https://example.com/latest", size: 800 },
    ],
  },
];

describe("releases", () => {
  it("ignores contract releases and drafts", () => {
    const chosen = chooseRelease(sample);
    assert.equal(chosen?.tag_name, "polyagent-v0.1.0");
    assert.equal(
      chooseRelease([
        { ...sample[1], draft: true },
        sample[0],
      ]),
      null,
    );
  });

  it("picks the highest version regardless of list order", () => {
    const rel = (tag: string, published_at: string): GithubRelease => ({
      tag_name: tag, draft: false, prerelease: false, published_at,
      html_url: `https://github.com/polydash-labs/Polydash/releases/tag/${tag}`, assets: [],
    });
    // GitHub returned v0.1.9 first while v0.1.12 existed (Dec 21, 2026).
    const chosen = chooseRelease([
      rel("polyagent-v0.1.9", "2026-12-10T00:00:00Z"),
      rel("polyagent-v0.1.12", "2026-12-16T06:49:00Z"),
      rel("polyagent-v0.1.10", "2026-12-12T00:00:00Z"),
    ]);
    assert.equal(chosen?.tag_name, "polyagent-v0.1.12");
  });

  it("reads the version from the release tag", () => {
    assert.equal(releaseVersion("polyagent-v0.1.1"), "0.1.1");
    assert.equal(releaseVersion("polyagent-v0.1.0"), "0.1.0");
    assert.equal(releaseVersion("v1.4.0"), null);
    assert.equal(releaseVersion("polyagent-v"), null);
  });

  it("picks one installer per operating system", () => {
    const downloads = pickDownloads(sample[1].assets);
    assert.equal(downloads.mac?.name, "Polyagent_0.1.0_universal.dmg");
    assert.equal(downloads.windows?.name, "Polyagent_0.1.0_x64-setup.exe");
    assert.equal(downloads.linux?.name, "Polyagent_0.1.0_amd64.deb");
  });
});
