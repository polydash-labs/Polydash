import { runUserCode } from "./code-exec";
import type { CloudComputer } from "./computer";
import type { MemoryStore } from "./memory";
import type { ToolDefinition } from "./router";

export const BUILTIN_TOOLS: ToolDefinition[] = [
  {
    name: "memory_search",
    description: "Search the user's local, editable memory notes. Read-only.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "Words to find in titles or notes." } },
      required: ["query"],
    },
  },
  {
    name: "memory_write",
    description: "Save or replace a memory note the user can see and edit. Requires approval.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        body: { type: "string" },
        id: { type: "string", description: "Set to update an existing note." },
      },
      required: ["title", "body"],
    },
  },
  {
    name: "computer_status",
    description: "Read whether the cloud computer is running. Does not start it.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "computer_start",
    description: "Start the user's E2B desktop sandbox. This can cost money. Requires approval.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "computer_shell",
    description: "Run one shell command on the cloud computer. Read-only commands run; anything else needs approval.",
    parameters: {
      type: "object",
      properties: { command: { type: "string" } },
      required: ["command"],
    },
  },
  {
    name: "computer_read_file",
    description: "Read a text file on the cloud computer.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
  },
  {
    name: "computer_write_file",
    description: "Write a text file on the cloud computer. Requires approval.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"],
    },
  },
  {
    name: "computer_run_code",
    description: "Run one Python or JavaScript program on the E2B cloud computer. The computer must already be running. Requires approval. Returns stdout, stderr, and small files the program writes next to itself.",
    parameters: {
      type: "object",
      properties: {
        language: { type: "string", enum: ["python", "javascript"] },
        code: { type: "string", description: "The full program source." },
      },
      required: ["language", "code"],
    },
  },
  {
    name: "computer_browser",
    description: "Open a URL, click, type, press a key, or take a screenshot on the cloud computer. Requires approval except screenshots.",
    parameters: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["open", "click", "type", "key", "screenshot"] },
        url: { type: "string" },
        x: { type: "number" },
        y: { type: "number" },
        text: { type: "string" },
        key: { type: "string" },
      },
      required: ["type"],
    },
  },
];

export interface BuiltinContext {
  memory: MemoryStore;
  computer: CloudComputer;
  projectId?: string | null;
  onScreenshot?: (imageBase64: string) => void;
}

const BUILTIN_NAMES = new Set(BUILTIN_TOOLS.map((tool) => tool.name));

export function isBuiltin(name: string): boolean {
  return BUILTIN_NAMES.has(name);
}

export async function executeBuiltin(name: string, args: Record<string, unknown>, ctx: BuiltinContext): Promise<string | null> {
  if (!isBuiltin(name)) return null;
  switch (name) {
    case "memory_search": {
      const query = String(args.query ?? "").trim();
      const scope = ctx.projectId ?? null;
      const found = (query ? ctx.memory.searchMemories(query) : ctx.memory.listMemories()).filter(
        (memory) => (memory.projectId ?? null) === scope,
      );
      return JSON.stringify(found.map((memory) => ({ id: memory.id, title: memory.title, body: memory.body })));
    }
    case "memory_write": {
      const title = String(args.title ?? "");
      const body = String(args.body ?? "");
      const id = typeof args.id === "string" ? args.id : "";
      const scope = ctx.projectId ?? null;
      if (id) {
        const existing = ctx.memory.listMemories().find((memory) => memory.id === id);
        if (existing && (existing.projectId ?? null) !== scope) return "That note belongs to another project.";
      }
      const saved = id
        ? ctx.memory.updateMemory(id, { title, body })
        : ctx.memory.createMemory({ title, body, projectId: scope });
      return `Saved memory "${saved.title}" (${saved.id}). The user can edit it in the Memory panel.`;
    }
    case "computer_status":
      return JSON.stringify(await ctx.computer.status());
    case "computer_run_code":
      return await runUserCode(ctx.computer, String(args.language ?? ""), String(args.code ?? ""));
    case "computer_start":
      return JSON.stringify(await ctx.computer.start());
    case "computer_shell": {
      const result = await ctx.computer.shell(String(args.command ?? ""));
      return JSON.stringify(result);
    }
    case "computer_read_file":
      return await ctx.computer.readFile(String(args.path ?? ""));
    case "computer_write_file":
      await ctx.computer.writeFile(String(args.path ?? ""), String(args.content ?? ""));
      return `Wrote ${String(args.path ?? "")}.`;
    case "computer_browser": {
      const result = await ctx.computer.browser({
        type: (args.type as "open" | "click" | "type" | "key" | "screenshot") ?? "screenshot",
        url: typeof args.url === "string" ? args.url : undefined,
        x: typeof args.x === "number" ? args.x : undefined,
        y: typeof args.y === "number" ? args.y : undefined,
        text: typeof args.text === "string" ? args.text : undefined,
        key: typeof args.key === "string" ? args.key : undefined,
      });
      if (result.imageBase64) ctx.onScreenshot?.(result.imageBase64);
      return result.detail || (result.ok ? "Done." : "Browser action failed.");
    }
    default:
      return null;
  }
}
