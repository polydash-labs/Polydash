import { describe, expect, it } from "vitest";
import { classifyToolCall, approvalSummary } from "./approvals";
import { executeBuiltin, isBuiltin } from "./builtins";
import type { CloudComputer } from "./computer";
import {
  LocalFiles,
  type GrantedFolder,
  type LocalFilesBackend,
  type LocalFileEntry,
} from "./local-files";
import type { MemoryStore } from "./memory";

/** In-memory stand-in for the Rust commands: never touches the real disk. */
class FakeBackend implements LocalFilesBackend {
  files = new Map<string, string>([
    ["/Users/jon/Documents/projects/notes.md", "# Notes\nhello\n"],
    ["/Users/jon/Documents/projects/app/index.ts", "export const x = 1;\n"],
  ]);
  calls: string[] = [];
  runInput: Parameters<LocalFilesBackend["run"]>[0] | null = null;

  async canonicalize(path: string) {
    return { path, home: "/Users/jon" };
  }

  async list(path: string): Promise<LocalFileEntry[]> {
    this.calls.push(`list:${path}`);
    const entries: LocalFileEntry[] = [];
    for (const file of this.files.keys()) {
      if (file.startsWith(`${path}/`) && !file.slice(path.length + 1).includes("/")) {
        entries.push({ name: file.split("/").pop()!, path: file, kind: "file", size: this.files.get(file)!.length });
      }
    }
    return entries;
  }

  async read(path: string) {
    this.calls.push(`read:${path}`);
    const content = this.files.get(path);
    if (content == null) throw new Error("Could not open that file or folder: " + path);
    return { content, bytes: content.length, truncated: false };
  }

  async write(path: string, content: string) {
    this.calls.push(`write:${path}`);
    this.files.set(path, content);
  }

  async search(query: string) {
    this.calls.push(`search:${query}`);
    const hits: Array<{ path: string; line?: number; snippet: string }> = [];
    for (const [path, content] of this.files) {
      const lines = content.split("\n");
      const index = lines.findIndex((line) => line.toLowerCase().includes(query.toLowerCase()));
      if (index >= 0) hits.push({ path, line: index + 1, snippet: lines[index].trim() });
    }
    return hits;
  }

  async run(input: Parameters<LocalFilesBackend["run"]>[0]) {
    this.calls.push(`run:${input.runtime}`);
    this.runInput = input;
    return { exitCode: 0, stdout: "ok\n", stderr: "", timedOut: false };
  }
}

const GRANTS: GrantedFolder[] = [{ path: "/Users/jon/Documents/projects", addedAt: 1 }];

function service(backend = new FakeBackend(), grants: GrantedFolder[] = GRANTS) {
  return { backend, localFiles: new LocalFiles(backend, () => grants) };
}

describe("local tools: approval classification", () => {
  it("reads run free, writes and runs ask first", () => {
    expect(classifyToolCall({ name: "local_list_files", arguments: { path: "/x" } })).toMatchObject({
      kind: "read",
      requiresApproval: false,
    });
    expect(classifyToolCall({ name: "local_read_file", arguments: { path: "/x" } })).toMatchObject({
      kind: "read",
      requiresApproval: false,
    });
    expect(classifyToolCall({ name: "local_search_files", arguments: { query: "x" } })).toMatchObject({
      kind: "read",
      requiresApproval: false,
    });
    expect(classifyToolCall({ name: "local_write_file", arguments: { path: "/x", content: "y" } })).toMatchObject({
      kind: "mutate",
      requiresApproval: true,
    });
    expect(classifyToolCall({ name: "local_run_code", arguments: { language: "python", code: "print(1)" } })).toMatchObject({
      kind: "mutate",
      requiresApproval: true,
      reason: expect.stringMatching(/runs a program on this computer/),
    });
  });

  it("shows the file and language in the plain-language summary, details collapsed", () => {
    const summary = approvalSummary(
      "local_run_code",
      { language: "python", code: "print(1)", folder: "/Users/jon/Documents/projects" },
      classifyToolCall({ name: "local_run_code", arguments: {} }),
    );
    expect(summary.title).toBe("Approve this change?");
    expect(summary.lines.map((line) => line.label)).toContain("File");
    expect(summary.lines.map((line) => line.label)).toContain("Language");
    expect(JSON.stringify(summary)).not.toContain("print(1)");
  });
});

describe("local tools: gating through the service", () => {
  it("lists and reads inside a shared folder", async () => {
    const { localFiles } = service();
    expect(await localFiles.listFiles("/Users/jon/Documents/projects")).toContain("notes.md");
    expect(await localFiles.readFile("/Users/jon/Documents/projects/notes.md")).toContain("hello");
  });

  it("refuses reads outside the shared folders without calling the backend", async () => {
    const { backend, localFiles } = service();
    const result = await localFiles.readFile("/Users/jon/.ssh/id_ed25519");
    expect(result).toMatch(/outside the folders you shared/);
    expect(backend.calls).toEqual([]);
  });

  it("refuses traversal escapes without calling the backend", async () => {
    const { backend, localFiles } = service();
    const result = await localFiles.readFile("/Users/jon/Documents/projects/../../../etc/passwd");
    expect(result).toMatch(/outside the folders you shared/);
    expect(backend.calls).toEqual([]);
  });

  it("refuses writes outside the shared folders", async () => {
    const { backend, localFiles } = service();
    expect(await localFiles.writeFile("/tmp/evil.txt", "x")).toMatch(/outside the folders you shared/);
    expect(backend.calls).toEqual([]);
    expect(await localFiles.writeFile("/Users/jon/Documents/projects/new.md", "hi")).toMatch(/Saved/);
    expect(backend.files.get("/Users/jon/Documents/projects/new.md")).toBe("hi");
  });

  it("searches only inside shared folders", async () => {
    const { localFiles } = service();
    expect(await localFiles.searchFiles("hello")).toContain("notes.md:2: hello");
    expect(await localFiles.searchFiles("hello", "/etc")).toMatch(/outside the folders you shared/);
    expect(await localFiles.searchFiles("hello", "/Users/jon/Documents/projects")).toContain("notes.md");
  });

  it("runs code only inside a shared folder, via the backend", async () => {
    const { backend, localFiles } = service();
    const result = await localFiles.runCode({ language: "python", code: "print('hi')" });
    expect(result).toContain("ok");
    expect(backend.runInput?.runtime).toBe("python3");
    expect(backend.runInput?.cwd).toBe("/Users/jon/Documents/projects");
    expect(backend.runInput?.code).toBe("print('hi')");
    // A run outside the shared folders never reaches the backend.
    backend.runInput = null;
    expect(await localFiles.runCode({ language: "python", code: "print(1)", folder: "/tmp" })).toMatch(
      /outside the folders you shared/,
    );
    expect(backend.runInput).toBeNull();
  });

  it("says plainly what to do when no folder is shared", async () => {
    const { localFiles } = service(new FakeBackend(), []);
    expect(await localFiles.readFile("/Users/jon/Documents/projects/notes.md")).toMatch(
      /Settings → Your files on this computer/,
    );
  });
});

describe("local tools: wired into executeBuiltin", () => {
  const ctx = (localFiles: LocalFiles) => ({
    memory: {} as MemoryStore,
    computer: {} as CloudComputer,
    localFiles,
  });

  it("runs the local tools like any other builtin", async () => {
    const { localFiles } = service();
    expect(await executeBuiltin("local_list_files", { path: "/Users/jon/Documents/projects" }, ctx(localFiles))).toContain(
      "notes.md",
    );
    expect(await executeBuiltin("local_read_file", { path: "/Users/jon/Documents/projects/notes.md" }, ctx(localFiles))).toContain(
      "hello",
    );
    expect(await executeBuiltin("local_search_files", { query: "hello" }, ctx(localFiles))).toContain("notes.md");
    expect(await executeBuiltin("local_write_file", { path: "/Users/jon/Documents/projects/a.txt", content: "b" }, ctx(localFiles))).toMatch(
      /Saved/,
    );
    expect(await executeBuiltin("local_run_code", { language: "python", code: "print(1)" }, ctx(localFiles))).toContain(
      "POLYAGENT_CODE_RESULT",
    );
  });

  it("refuses a read outside the shared folders from the chat path too", async () => {
    const { backend, localFiles } = service();
    const result = await executeBuiltin("local_read_file", { path: "/etc/passwd" }, ctx(localFiles));
    expect(result).toMatch(/outside the folders you shared/);
    expect(backend.calls).toEqual([]);
  });

  it("says what to do when local files are not set up in this build", async () => {
    const result = await executeBuiltin("local_read_file", { path: "/x" }, {
      memory: {} as MemoryStore,
      computer: {} as CloudComputer,
    });
    expect(result).toMatch(/add a folder in Settings/);
  });

  it("isBuiltin covers the new tools and nothing else new", async () => {
    for (const name of ["local_list_files", "local_read_file", "local_search_files", "local_write_file", "local_run_code"]) {
      expect(isBuiltin(name)).toBe(true);
    }
    expect(isBuiltin("local_bogus")).toBe(false);
    const { localFiles } = service();
    expect(await executeBuiltin("local_bogus", {}, ctx(localFiles))).toBeNull();
  });
});
