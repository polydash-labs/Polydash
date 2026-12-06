/**
 * Connector presets sit on the existing MCP server records.
 * Tokens are not part of this module. Callers put them in the OS keychain
 * under connectorKeyAccount(id) and never write them into the SQLite config.
 */
import { POLYPAD_MCP_URL, type ConnectorAuth, type McpServerConfig, type McpTool } from "./mcp";

export interface ConnectorPreset {
  id: string;
  name: string;
  blurb: string;
  transport: "http" | "stdio";
  url: string;
  auth: ConnectorAuth;
  secretEnv?: string;
  stdioCommand?: string;
  stdioArgs?: string[];
}

export const CONNECTOR_PRESETS: readonly ConnectorPreset[] = [
  {
    id: "polypad",
    name: "Polypad",
    blurb: "Polypad MCP on Robinhood Chain. Public reads need no token.",
    transport: "http",
    url: POLYPAD_MCP_URL,
    auth: "none",
  },
  {
    id: "github",
    name: "GitHub",
    blurb: "GitHub's remote MCP. A personal access token stays in the keychain.",
    transport: "http",
    url: "https://api.githubcopilot.com/mcp/",
    auth: "bearer",
    secretEnv: "GITHUB_PERSONAL_ACCESS_TOKEN",
    stdioCommand: "npx",
    stdioArgs: ["-y", "@modelcontextprotocol/server-github"],
  },
  {
    id: "gmail",
    name: "Gmail",
    blurb: "Gmail over MCP. Polyagent does not ship an OAuth client. Paste an access token or set your remote URL.",
    transport: "http",
    url: "",
    auth: "oauth",
    secretEnv: "GMAIL_ACCESS_TOKEN",
  },
  {
    id: "gdrive",
    name: "Google Drive",
    blurb: "Google Drive over MCP. The access token stays in the keychain.",
    transport: "http",
    url: "",
    auth: "oauth",
    secretEnv: "GDRIVE_ACCESS_TOKEN",
    stdioCommand: "npx",
    stdioArgs: ["-y", "@modelcontextprotocol/server-gdrive"],
  },
  {
    id: "slack",
    name: "Slack",
    blurb: "Slack's remote MCP. Connect with a token stored in the keychain.",
    transport: "http",
    url: "https://mcp.slack.com/mcp",
    auth: "oauth",
    secretEnv: "SLACK_BOT_TOKEN",
    stdioCommand: "npx",
    stdioArgs: ["-y", "@modelcontextprotocol/server-slack"],
  },
  {
    id: "notion",
    name: "Notion",
    blurb: "Notion's remote MCP. The OAuth access token stays in the keychain.",
    transport: "http",
    url: "https://mcp.notion.com/mcp",
    auth: "oauth",
  },
  {
    id: "x",
    name: "X",
    blurb: "X over MCP. Add the remote URL your X app provides. The token stays in the keychain.",
    transport: "http",
    url: "",
    auth: "bearer",
    secretEnv: "X_ACCESS_TOKEN",
  },
  {
    id: "vercel",
    name: "Vercel",
    blurb: "Vercel MCP. A token from your Vercel account stays in the keychain.",
    transport: "http",
    url: "https://mcp.vercel.com",
    auth: "bearer",
    secretEnv: "VERCEL_TOKEN",
  },
];

export type ConnectorStatus = "connected" | "needs_secret" | "off";

export function connectorKeyAccount(id: string): string {
  return `connector:${id}`;
}

export function presetById(id: string): ConnectorPreset | undefined {
  return CONNECTOR_PRESETS.find((preset) => preset.id === id);
}

export function serverFromPreset(preset: ConnectorPreset): McpServerConfig {
  return {
    id: preset.id,
    name: preset.name,
    transport: preset.transport,
    url: preset.url,
    command: preset.stdioCommand,
    args: preset.stdioArgs,
    enabled: preset.auth === "none",
    builtin: preset.id === "polypad",
    auth: preset.auth,
    preset: preset.id,
    disabledTools: [],
    secretEnv: preset.secretEnv,
  };
}

export function customServer(input: {
  name: string;
  transport: "http" | "stdio";
  url?: string;
  command?: string;
  args?: string[];
  auth?: ConnectorAuth;
}): McpServerConfig {
  const name = input.name.trim();
  if (!name) throw new Error("Name is required.");
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "server";
  if (input.transport === "http" && !(input.url ?? "").trim()) throw new Error("A remote MCP URL is required.");
  if (input.transport === "stdio" && !(input.command ?? "").trim()) throw new Error("A local command is required.");
  return {
    id,
    name,
    transport: input.transport,
    url: (input.url ?? "").trim(),
    command: (input.command ?? "").trim(),
    args: input.args ?? [],
    enabled: (input.auth ?? "none") === "none",
    auth: input.auth ?? "none",
    disabledTools: [],
  };
}

export function connectorStatus(server: McpServerConfig, hasSecret: boolean): ConnectorStatus {
  if (!server.enabled) return "off";
  if ((server.auth === "bearer" || server.auth === "oauth") && !hasSecret) return "needs_secret";
  return "connected";
}

export function toggleTool(server: McpServerConfig, toolName: string, on: boolean): McpServerConfig {
  const current = new Set(server.disabledTools ?? []);
  if (on) current.delete(toolName);
  else current.add(toolName);
  return { ...server, disabledTools: [...current] };
}

export function enabledTools(tools: McpTool[], disabled: string[] | undefined): McpTool[] {
  const off = new Set(disabled ?? []);
  return tools.filter((tool) => !off.has(tool.name));
}

/** JSON stored in SQLite. Must not contain a token. */
export function persistableConfig(server: McpServerConfig): string {
  return JSON.stringify({
    url: server.url ?? "",
    command: server.command ?? "",
    args: server.args ?? [],
    auth: server.auth ?? "none",
    preset: server.preset ?? "",
    disabledTools: server.disabledTools ?? [],
    secretEnv: server.secretEnv ?? "",
  });
}

export function configContainsSecret(config: string, secret: string): boolean {
  if (!secret) return false;
  return config.includes(secret);
}
