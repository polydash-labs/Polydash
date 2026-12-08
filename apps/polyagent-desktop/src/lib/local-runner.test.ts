import { describe, expect, it, vi } from "vitest";
import { formatCodeResult, parseCodeResult } from "./code-exec";
import type { GrantedFolder, LocalFilesBackend, LocalRunResult } from "./local-files";
import {
  clipRunOutput,
  LOCAL_RUN_TIMEOUT_MS,
  MAX_LOCAL_CODE_CHARS,
  newLocalRunId,
  planLocalRun,
  runLocalCode,
} from "./local-runner";

const GRANTS: GrantedFolder[] = [{ path: "/Users/jon/Documents/projects", addedAt: 1 }];

describe("planLocalRun", () => {
  it("plans python as python3 main.py and javascript as node main.mjs", () => {
    const python = planLocalRun({ language: "python", code: "print(1)", grants: GRANTS, id: "abcdef0123456789" });
    expect(python).toEqual({
      ok: true,
      plan: { runtime: "python3", language: "python", id: "abcdef0123456789", scriptName: "main.py", cwd: "/Users/jon/Documents/projects" },
    });
    const js = planLocalRun({ language: "javascript", code: "console.log(1)", grants: GRANTS, id: "abcdef0123456789" });
    expect(js).toMatchObject({ ok: true, plan: { runtime: "node", scriptName: "main.mjs" } });
  });

  it("refuses other languages, empty code, and oversized code", () => {
    expect(planLocalRun({ language: "ruby", code: "puts 1", grants: GRANTS })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Python or JavaScript/),
    });
    expect(planLocalRun({ language: "python", code: "  ", grants: GRANTS })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/no code to run/i),
    });
    expect(planLocalRun({ language: "python", code: "x".repeat(MAX_LOCAL_CODE_CHARS + 1), grants: GRANTS })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/20,000 characters/),
    });
  });

  it("refuses to run with no shared folder or outside one", () => {
    expect(planLocalRun({ language: "python", code: "print(1)", grants: [] })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Settings → Your files on this computer/),
    });
    expect(planLocalRun({ language: "python", code: "print(1)", folder: "/etc", grants: GRANTS })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/outside the folders you shared/),
    });
    expect(planLocalRun({ language: "python", code: "print(1)", folder: "/Users/jon/Documents/projects/../..", grants: GRANTS })).toMatchObject({
      ok: false,
    });
  });

  it("defaults to the first shared folder and mints 16-hex ids", () => {
    const planned = planLocalRun({ language: "python", code: "print(1)", grants: GRANTS });
    expect(planned.ok).toBe(true);
    if (planned.ok) {
      expect(planned.plan.cwd).toBe("/Users/jon/Documents/projects");
      expect(planned.plan.id).toMatch(/^[a-f0-9]{16}$/);
    }
    expect(newLocalRunId()).toMatch(/^[a-f0-9]{16}$/);
  });
});

describe("clipRunOutput", () => {
  it("passes short output through and cuts long output with a note", () => {
    expect(clipRunOutput("hi", 8000)).toBe("hi");
    expect(clipRunOutput("x".repeat(9000), 8000)).toBe(`${"x".repeat(8000)}\n…[output cut off]`);
  });
});

describe("runLocalCode", () => {
  it("passes argv as runtime + script only, with the source as a file body", async () => {
    const run = vi.fn(async (): Promise<LocalRunResult> => ({ exitCode: 0, stdout: "ran\n", stderr: "", timedOut: false }));
    const backend = { run } as unknown as LocalFilesBackend;
    const planned = planLocalRun({ language: "python", code: "print('hi')", grants: GRANTS, id: "abcdef0123456789" });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    const text = await runLocalCode(backend, planned.plan, "print('hi')", GRANTS);
    expect(run).toHaveBeenCalledWith({
      runtime: "python3",
      id: "abcdef0123456789",
      scriptName: "main.py",
      code: "print('hi')",
      cwd: "/Users/jon/Documents/projects",
      timeoutMs: LOCAL_RUN_TIMEOUT_MS,
      grants: ["/Users/jon/Documents/projects"],
    });
    // The result uses the same shape as the E2B runner, so the model sees one format.
    expect(parseCodeResult(text)).toMatchObject({ language: "python", exitCode: 0, stdout: "ran\n" });
    expect(parseCodeResult(formatCodeResult({ language: "python", exitCode: 0, stdout: "ran\n", stderr: "", files: [] }))).toEqual(
      parseCodeResult(text),
    );
  });

  it("marks a timeout in the result instead of hiding it", async () => {
    const backend = {
      run: async (): Promise<LocalRunResult> => ({ exitCode: 124, stdout: "partial", stderr: "", timedOut: true }),
    } as unknown as LocalFilesBackend;
    const planned = planLocalRun({ language: "javascript", code: "while(true){}", grants: GRANTS, id: "abcdef0123456789" });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    const parsed = parseCodeResult(await runLocalCode(backend, planned.plan, "while(true){}", GRANTS));
    expect(parsed?.stdout).toMatch(/Stopped after 30 seconds/);
    expect(parsed?.exitCode).toBe(124);
  });
});
