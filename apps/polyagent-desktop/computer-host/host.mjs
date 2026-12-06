/**
 * E2B desktop provider. Speaks newline-delimited JSON on stdin/stdout.
 * The API key arrives in E2B_API_KEY from the OS keychain via the Tauri host.
 * Logs go to stderr so they never corrupt the protocol.
 */
import { Sandbox } from "@e2b/desktop";
import readline from "node:readline";

let sandbox = null;
let liveViewUrl = null;

function reply(id, result, error) {
  const payload = error ? { id, error: String(error) } : { id, result };
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function status() {
  if (!process.env.E2B_API_KEY) {
    return {
      status: "needs_key",
      message: "Add an E2B API key in Settings. Polyagent starts a desktop sandbox only after you press Start.",
    };
  }
  if (!sandbox) return { status: "stopped", message: "The cloud computer is off." };
  return { status: "running", sandboxId: sandbox.sandboxId, liveViewUrl };
}

async function start() {
  if (!process.env.E2B_API_KEY) return status();
  if (sandbox) return status();
  sandbox = await Sandbox.create({
    apiKey: process.env.E2B_API_KEY,
    resolution: [1280, 800],
    dpi: 96,
    timeoutMs: 10 * 60 * 1000,
  });
  await sandbox.stream.start({ requireAuth: true });
  const authKey = sandbox.stream.getAuthKey();
  liveViewUrl = sandbox.stream.getUrl({ autoConnect: true, viewOnly: false, resize: "scale", authKey });
  return status();
}

async function stop() {
  if (sandbox) {
    try {
      await sandbox.stream.stop();
    } catch {
      /* already stopped */
    }
    try {
      await sandbox.kill();
    } catch {
      /* already dead */
    }
  }
  sandbox = null;
  liveViewUrl = null;
  return status();
}

function requireSandbox() {
  if (!process.env.E2B_API_KEY) {
    const err = new Error("E2B API key is not set.");
    throw err;
  }
  if (!sandbox) throw new Error("The cloud computer is not running.");
  return sandbox;
}

async function handle(method, params) {
  if (method === "status") return status();
  if (method === "start") return start();
  if (method === "stop") return stop();
  const desktop = requireSandbox();
  if (method === "shell") {
    const command = String(params.command ?? "");
    if (!command.trim()) throw new Error("Missing command.");
    if (command.length > 8_000) throw new Error("Command is too long.");
    try {
      const result = await desktop.commands.run(command, { timeoutMs: 60_000 });
      return {
        stdout: String(result.stdout ?? "").slice(0, 16_000),
        stderr: String(result.stderr ?? "").slice(0, 8_000),
        exitCode: Number(result.exitCode ?? 0),
      };
    } catch (error) {
      if (error && typeof error === "object" && "exitCode" in error) {
        const failed = error;
        return {
          stdout: String(failed.stdout ?? "").slice(0, 16_000),
          stderr: String(failed.stderr ?? failed.error ?? "").slice(0, 8_000),
          exitCode: Number(failed.exitCode ?? 1),
        };
      }
      throw error;
    }
  }
  if (method === "readFile") {
    const content = await desktop.files.read(String(params.path ?? ""));
    return { content: String(content).slice(0, 64_000) };
  }
  if (method === "writeFile") {
    await desktop.files.write(String(params.path ?? ""), String(params.content ?? ""));
    return { ok: true };
  }
  if (method === "browser") {
    const type = String(params.type ?? "");
    if (type === "open") {
      const url = String(params.url ?? "");
      if (!/^https?:\/\//i.test(url)) throw new Error("Only http and https URLs can be opened.");
      await desktop.open(url);
      return { ok: true, detail: `Opened ${url}` };
    }
    if (type === "click") {
      await desktop.leftClick(Number(params.x), Number(params.y));
      return { ok: true, detail: `Clicked ${params.x}, ${params.y}` };
    }
    if (type === "type") {
      await desktop.write(String(params.text ?? ""));
      return { ok: true, detail: "Typed into the desktop." };
    }
    if (type === "key") {
      await desktop.press(String(params.key ?? "enter"));
      return { ok: true, detail: `Pressed ${params.key ?? "enter"}` };
    }
    if (type === "screenshot") {
      const bytes = await desktop.screenshot("bytes");
      const imageBase64 = Buffer.from(bytes).toString("base64");
      return { ok: true, detail: "Screenshot updated in the Computer panel.", imageBase64 };
    }
    throw new Error(`Unknown browser action ${type}.`);
  }
  throw new Error(`Unknown method ${method}.`);
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    reply(null, null, "Host expected one JSON object per line.");
    return;
  }
  handle(message.method, message.params ?? {})
    .then((result) => reply(message.id, result))
    .catch((error) => reply(message.id, null, error instanceof Error ? error.message : String(error)));
});
