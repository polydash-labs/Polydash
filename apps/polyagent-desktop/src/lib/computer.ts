/** A per-user cloud computer. E2B is one provider behind this interface. */

export type ComputerStatus =
  | { status: "needs_key"; message: string }
  | { status: "stopped"; message: string }
  | { status: "running"; sandboxId: string; liveViewUrl: string | null }
  | { status: "error"; message: string };

export interface ShellResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface BrowserAction {
  type: "open" | "click" | "type" | "key" | "screenshot";
  url?: string;
  x?: number;
  y?: number;
  text?: string;
  key?: string;
}

export interface BrowserResult {
  ok: boolean;
  detail: string;
  imageBase64?: string;
}

export interface CloudComputer {
  readonly provider: string;
  status(): Promise<ComputerStatus>;
  start(): Promise<ComputerStatus>;
  stop(): Promise<ComputerStatus>;
  shell(command: string): Promise<ShellResult>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  browser(action: BrowserAction): Promise<BrowserResult>;
}

export interface ComputerHost {
  call(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

/** E2B desktop sandbox. The Node host holds the API key; this class does not. */
export class E2bDesktopComputer implements CloudComputer {
  readonly provider = "e2b-desktop";

  constructor(private readonly host: ComputerHost) {}

  async status(): Promise<ComputerStatus> {
    return asStatus(await this.host.call("status"));
  }

  async start(): Promise<ComputerStatus> {
    return asStatus(await this.host.call("start"));
  }

  async stop(): Promise<ComputerStatus> {
    return asStatus(await this.host.call("stop"));
  }

  async shell(command: string): Promise<ShellResult> {
    const result = (await this.host.call("shell", { command })) as Partial<ShellResult>;
    return {
      stdout: String(result.stdout ?? ""),
      stderr: String(result.stderr ?? ""),
      exitCode: Number(result.exitCode ?? 1),
    };
  }

  async readFile(path: string): Promise<string> {
    const result = (await this.host.call("readFile", { path })) as { content?: string };
    return String(result.content ?? "");
  }

  async writeFile(path: string, content: string): Promise<void> {
    await this.host.call("writeFile", { path, content });
  }

  async browser(action: BrowserAction): Promise<BrowserResult> {
    const result = (await this.host.call("browser", action as unknown as Record<string, unknown>)) as Partial<BrowserResult>;
    return {
      ok: result.ok !== false,
      detail: String(result.detail ?? ""),
      imageBase64: result.imageBase64,
    };
  }
}

export class SetupComputer implements CloudComputer {
  readonly provider = "e2b-desktop";

  constructor(private readonly message: string) {}

  async status(): Promise<ComputerStatus> {
    return { status: "needs_key", message: this.message };
  }

  async start(): Promise<ComputerStatus> {
    return this.status();
  }

  async stop(): Promise<ComputerStatus> {
    return { status: "stopped", message: "The computer is not running." };
  }

  async shell(): Promise<ShellResult> {
    throw new Error(this.message);
  }

  async readFile(): Promise<string> {
    throw new Error(this.message);
  }

  async writeFile(): Promise<void> {
    throw new Error(this.message);
  }

  async browser(): Promise<BrowserResult> {
    return { ok: false, detail: this.message };
  }
}

export const COMPUTER_SETUP_MESSAGE =
  "Add an E2B API key in Settings. Polyagent will start a desktop sandbox for this install when you press Start. Nothing is provisioned until then.";

function asStatus(value: unknown): ComputerStatus {
  if (!value || typeof value !== "object") return { status: "error", message: "The computer host returned nothing." };
  const record = value as ComputerStatus;
  if (record.status === "running" || record.status === "needs_key" || record.status === "stopped" || record.status === "error") {
    return record;
  }
  return { status: "error", message: "The computer host returned an unknown status." };
}
