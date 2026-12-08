import { runUserCode } from "./code-exec";
import type { CloudComputer } from "./computer";
import { type LocalFiles } from "./local-files";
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
    name: "local_list_files",
    description: "List the files in a folder on this computer. Only works inside folders the user shared in Settings — anything else is refused. Read-only.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "The full folder path." } },
      required: ["path"],
    },
  },
  {
    name: "local_read_file",
    description: "Read a text file on this computer. Only works inside folders the user shared in Settings. Read-only.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "The full file path." } },
      required: ["path"],
    },
  },
  {
    name: "local_search_files",
    description: "Search file names and file contents inside the folders the user shared on this computer. Read-only.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to find in file names or file contents." },
        folder: { type: "string", description: "One shared folder to search inside. Searches all shared folders when left out." },
      },
      required: ["query"],
    },
  },
  {
    name: "local_write_file",
    description: "Write or replace a text file on this computer. Only works inside folders the user shared in Settings. Requires approval.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "The full file path." },
        content: { type: "string", description: "The full new contents of the file." },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "local_run_code",
    description: "Run one Python or JavaScript program on this computer, in the first folder the user shared (or the folder given). Runs with no network by default and stops after 30 seconds. Requires approval. Returns stdout and stderr.",
    parameters: {
      type: "object",
      properties: {
        language: { type: "string", enum: ["python", "javascript"] },
        code: { type: "string", description: "The full program source." },
        folder: { type: "string", description: "A shared folder to run inside. Uses the first shared folder when left out." },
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
  /** Local files on this computer. Absent outside the installed app. */
  localFiles?: LocalFiles;
  projectId?: string | null;
  onScreenshot?: (imageBase64: string) => void;
}

const LOCAL_FILES_UNAVAILABLE =
  "Local file access is not set up here. Open the installed desktop app and add a folder in Settings → Your files on this computer.";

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
    case "local_list_files": {
      if (!ctx.localFiles) return LOCAL_FILES_UNAVAILABLE;
      return ctx.localFiles.listFiles(String(args.path ?? ""));
    }
    case "local_read_file": {
      if (!ctx.localFiles) return LOCAL_FILES_UNAVAILABLE;
      return ctx.localFiles.readFile(String(args.path ?? ""));
    }
    case "local_search_files": {
      if (!ctx.localFiles) return LOCAL_FILES_UNAVAILABLE;
      return ctx.localFiles.searchFiles(String(args.query ?? ""), typeof args.folder === "string" ? args.folder : undefined);
    }
    case "local_write_file": {
      if (!ctx.localFiles) return LOCAL_FILES_UNAVAILABLE;
      return ctx.localFiles.writeFile(String(args.path ?? ""), String(args.content ?? ""));
    }
    case "local_run_code": {
      if (!ctx.localFiles) return LOCAL_FILES_UNAVAILABLE;
      return ctx.localFiles.runCode({
        language: String(args.language ?? ""),
        code: String(args.code ?? ""),
        folder: typeof args.folder === "string" ? args.folder : undefined,
      });
    }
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
