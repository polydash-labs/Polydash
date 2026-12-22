/** Pick Polyagent installers out of this monorepo's GitHub releases. */

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
}

export interface GithubRelease {
  tag_name: string;
  published_at?: string | null;
  name?: string | null;
  draft: boolean;
  prerelease: boolean;
  html_url: string;
  assets: ReleaseAsset[];
}

export const RELEASE_TAG_PREFIX = "polyagent-v";
export const RELEASES_PAGE = "https://github.com/polydash-labs/Polydash/releases";

/** The version shown on the homepage, taken from the release tag. "polyagent-v0.1.1" -> "0.1.1". Never invented: null when the tag does not carry a version. */
export function releaseVersion(tag: string): string | null {
  if (!tag.startsWith(RELEASE_TAG_PREFIX)) return null;
  const version = tag.slice(RELEASE_TAG_PREFIX.length);
  return version ? version : null;
}

export type DesktopOs = "mac" | "windows" | "linux";

export function chooseRelease(releases: GithubRelease[]): GithubRelease | null {
  // GitHub's list order is not version order (v0.1.9 was offered over
  // v0.1.12), so pick the highest version; published date breaks ties.
  const candidates = releases.filter(
    (release) =>
      !release.draft &&
      release.tag_name.startsWith(RELEASE_TAG_PREFIX) &&
      release.tag_name !== "polyagent-stable",
  );
  candidates.sort((a, b) => {
    const byVersion = compareVersions(releaseVersion(b.tag_name), releaseVersion(a.tag_name));
    if (byVersion !== 0) return byVersion;
    return (b.published_at ?? "").localeCompare(a.published_at ?? "");
  });
  return candidates[0] ?? null;
}

function compareVersions(a: string | null, b: string | null): number {
  const pa = (a ?? "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = (b ?? "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function pickDownloads(assets: ReleaseAsset[]): Record<DesktopOs, ReleaseAsset | null> {
  return {
    mac: best(assets, macScore),
    windows: best(assets, windowsScore),
    linux: best(assets, linuxScore),
  };
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return "";
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function best(assets: ReleaseAsset[], score: (name: string) => number): ReleaseAsset | null {
  let winner: ReleaseAsset | null = null;
  let high = 0;
  for (const asset of assets) {
    const value = score(asset.name);
    if (value > high) {
      high = value;
      winner = asset;
    }
  }
  return winner;
}

function macScore(name: string): number {
  const lower = name.toLowerCase();
  if (!lower.endsWith(".dmg")) return 0;
  if (lower.includes("universal")) return 100;
  if (lower.includes("aarch64") || lower.includes("arm64")) return 80;
  if (lower.includes("x64") || lower.includes("x86_64") || lower.includes("amd64")) return 70;
  return 60;
}

function windowsScore(name: string): number {
  const lower = name.toLowerCase();
  if (lower.endsWith(".exe") && lower.includes("setup")) return 100;
  if (lower.endsWith(".msi")) return 80;
  return 0;
}

function linuxScore(name: string): number {
  const lower = name.toLowerCase();
  if (lower.endsWith(".deb") && (lower.includes("amd64") || lower.includes("x86_64"))) return 100;
  if (lower.endsWith(".appimage")) return 80;
  if (lower.endsWith(".rpm")) return 60;
  if (lower.endsWith(".deb")) return 50;
  return 0;
}
