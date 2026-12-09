import { describe, expect, it } from "vitest";
import {
  addGrantedFolder,
  checkLocalRead,
  checkLocalWrite,
  grantableFolder,
  isPathInside,
  normalizePath,
  parseGrantedFolders,
  removeGrantedFolder,
  serializeGrantedFolders,
  type GrantedFolder,
} from "./local-files";

const HOME = "/Users/jon";
const GRANTS: GrantedFolder[] = [{ path: "/Users/jon/Documents/projects", addedAt: 1 }];

describe("normalizePath", () => {
  it("collapses . and .. lexically and strips trailing slashes", () => {
    expect(normalizePath("/Users/jon/Documents/../Documents/projects/")).toBe("/Users/jon/Documents/projects");
    expect(normalizePath("/Users/jon/./Documents/projects")).toBe("/Users/jon/Documents/projects");
  });

  it("handles Windows separators, drive letters, and the \\\\?\\ prefix", () => {
    expect(normalizePath("C:\\Users\\jon\\projects")).toBe("c:/Users/jon/projects");
    expect(normalizePath("\\\\?\\C:\\Users\\jon\\projects")).toBe("c:/Users/jon/projects");
  });

  it("keeps a relative path relative", () => {
    expect(normalizePath("projects/../notes")).toBe("notes");
  });
});

describe("isPathInside", () => {
  it("accepts the folder itself and anything below it", () => {
    expect(isPathInside("/Users/jon/Documents/projects", "/Users/jon/Documents/projects")).toBe(true);
    expect(isPathInside("/Users/jon/Documents/projects", "/Users/jon/Documents/projects/app/index.ts")).toBe(true);
  });

  it("refuses a sibling whose name only shares a prefix", () => {
    expect(isPathInside("/Users/jon/Documents/projects", "/Users/jon/Documents/projects-evil/x")).toBe(false);
    expect(isPathInside("/Users/jon/Documents/projects", "/Users/jon/Documents/other")).toBe(false);
  });

  it("refuses .. escapes even when the string starts inside", () => {
    expect(isPathInside("/Users/jon/Documents/projects", "/Users/jon/Documents/projects/../../.ssh/id_ed25519")).toBe(false);
    expect(isPathInside("/Users/jon/Documents/projects", "/Users/jon/Documents/projects/../secret.txt")).toBe(false);
  });

  it("compares Windows paths without caring about case", () => {
    expect(isPathInside("C:/Users/jon/projects", "c:/users/jon/projects/app/x.ts")).toBe(true);
    expect(isPathInside("C:/Users/jon/projects", "C:/Users/jon/other/x.ts")).toBe(false);
  });
});

describe("grantableFolder", () => {
  it("allows an ordinary folder inside home", () => {
    expect(grantableFolder("/Users/jon/Documents/projects", HOME)).toEqual({ ok: true });
  });

  it("refuses the disk root, system folders, home itself, and parents of home", () => {
    expect(grantableFolder("/", HOME).ok).toBe(false);
    expect(grantableFolder("/etc", HOME).ok).toBe(false);
    expect(grantableFolder("/System", HOME).ok).toBe(false);
    expect(grantableFolder("/Users/jon", HOME).ok).toBe(false);
    expect(grantableFolder("/Users", HOME).ok).toBe(false);
    expect(grantableFolder("/Users/jon/Documents", "/Users/jon/Documents").ok).toBe(false);
  });

  it("refuses a relative path with a plain-language reason", () => {
    const result = grantableFolder("projects", HOME);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/full folder path/i);
  });
});

describe("granted folder storage", () => {
  it("round-trips through JSON and drops bad rows", () => {
    const folders = addGrantedFolder([], "/Users/jon/Documents/projects", 42);
    const raw = serializeGrantedFolders(folders);
    expect(parseGrantedFolders(raw)).toEqual([{ path: "/Users/jon/Documents/projects", addedAt: 42 }]);
    expect(parseGrantedFolders("not json")).toEqual([]);
    expect(parseGrantedFolders(JSON.stringify([{ path: "  " }, { path: "/a/b", addedAt: 7 }]))).toEqual([
      { path: "/a/b", addedAt: 7 },
    ]);
  });

  it("does not add the same folder twice and removes by path", () => {
    const once = addGrantedFolder(GRANTS, "/Users/jon/Documents/projects/");
    expect(once).toHaveLength(1);
    expect(removeGrantedFolder(once, "/Users/jon/Documents/projects")).toHaveLength(0);
  });
});

describe("read/write gates", () => {
  it("refuses everything when no folder is shared, in plain words", () => {
    const read = checkLocalRead([], "/Users/jon/Documents/projects/x.txt");
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.message).toMatch(/Settings → Your files on this computer/);
    expect(checkLocalWrite([], "/x").ok).toBe(false);
  });

  it("allows reads and writes inside a granted folder", () => {
    expect(checkLocalRead(GRANTS, "/Users/jon/Documents/projects/notes.md")).toMatchObject({ ok: true });
    expect(checkLocalWrite(GRANTS, "/Users/jon/Documents/projects/notes.md")).toMatchObject({ ok: true });
  });

  it("refuses paths outside the granted folders, including traversal", () => {
    const outside = checkLocalRead(GRANTS, "/Users/jon/.ssh/id_ed25519");
    expect(outside.ok).toBe(false);
    if (!outside.ok) expect(outside.message).toMatch(/outside the folders you shared/);
    const traversal = checkLocalWrite(GRANTS, "/Users/jon/Documents/projects/../../.ssh/id_ed25519");
    expect(traversal.ok).toBe(false);
  });
});
