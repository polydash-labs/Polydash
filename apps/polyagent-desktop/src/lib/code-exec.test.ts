import { describe, expect, it } from "vitest";
import { runTurn } from "./agent";
import { classifyToolCall } from "./approvals";
import type { CloudComputer, ComputerStatus, ShellResult } from "./computer";
import { codeRunCommand, modelToolContent, parseCodeResult, runUserCode } from "./code-exec";

class FakeComputer implements CloudComputer {
  readonly provider = "fake";
  commands: string[] = [];
  files = new Map<string, string>();
  running: boolean;

  constructor(running = true) {
    this.running = running;
  }

  async status(): Promise<ComputerStatus> {
    return this.running
      ? { status: "running", sandboxId: "sb", liveViewUrl: null }
      : { status: "stopped", message: "off" };
  }

  async start(): Promise<ComputerStatus> {
    return this.status();
  }

  async stop(): Promise<ComputerStatus> {
    return { status: "stopped", message: "off" };
  }

  async shell(command: string): Promise<ShellResult> {
    this.commands.push(command);
    if (command.startsWith("mkdir")) return { stdout: "", stderr: "", exitCode: 0 };
    if (command.startsWith("ls")) return { stdout: "main.py\nplot.png\n", stderr: "", exitCode: 0 };
    if (command.includes(" -c ") || command.includes(" -e ")) return { stdout: btoa("pixels"), stderr: "", exitCode: 0 };
    return { stdout: "ran\n", stderr: "", exitCode: 0 };
  }

  async readFile(): Promise<string> {
    return "";
  }

  async writeFile(path: string, content: string): Promise<void> {
    this.files.set(path, content);
  }

  async browser() {
    return { ok: true, detail: "" };
  }
}

describe("code execution", () => {
  it("requires approval and keeps the source out of the shell command", () => {
    expect(classifyToolCall({ name: "computer_run_code", arguments: { language: "python", code: "print(1)" } })).toMatchObject({
      kind: "mutate",
      requiresApproval: true,
    });
    const planned = codeRunCommand("abcdef0123456789", "python");
    expect(planned.command).toBe("python3 /tmp/polyagent-run/abcdef0123456789/main.py");
    expect(planned.command).not.toContain("print");
  });

  it("writes the program, runs it, and returns stdout plus a generated file", async () => {
    const computer = new FakeComputer();
    const raw = await runUserCode(computer, "python", "print('secret-source')", "abcdef0123456789");
    expect(computer.files.get("/tmp/polyagent-run/abcdef0123456789/main.py")).toBe("print('secret-source')");
    expect(computer.commands.some((command) => command.includes("secret-source"))).toBe(false);
    expect(computer.commands).toContain("python3 /tmp/polyagent-run/abcdef0123456789/main.py");
    const parsed = parseCodeResult(raw);
    expect(parsed?.stdout).toBe("ran\n");
    expect(parsed?.exitCode).toBe(0);
    expect(parsed?.files[0]).toMatchObject({ name: "plot.png", mediaType: "image/png" });
    expect(parsed?.files[0].dataUrl).toContain("data:image/png;base64,");
    expect(modelToolContent(raw)).toContain("exit 0");
    expect(modelToolContent(raw)).toContain("plot.png");
    expect(modelToolContent(raw)).not.toContain("base64");
  });

  it("does not run a shell when the computer is stopped", async () => {
    const computer = new FakeComputer(false);
    const text = await runUserCode(computer, "javascript", "console.log(1)", "abcdef0123456789");
    expect(text).toMatch(/not running/);
    expect(computer.commands).toEqual([]);
  });

  it("does not execute code the user denies", async () => {
    let ran = false;
    const result = await runTurn({
      messages: [{ role: "user", content: "run it" }],
      tools: [],
      approve: async () => false,
      execute: async () => {
        ran = true;
        return "ran";
      },
      complete: async (messages) => {
        if (messages.some((message) => message.role === "tool")) return { content: "done", toolCalls: [] };
        return {
          content: "",
          toolCalls: [{ id: "call_1", name: "computer_run_code", arguments: "{\"language\":\"python\",\"code\":\"print(1)\"}" }],
        };
      },
    });
    expect(ran).toBe(false);
    expect(result.denied.map((call) => call.name)).toEqual(["computer_run_code"]);
  });
});
