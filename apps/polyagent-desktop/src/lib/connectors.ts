/**
 * Connector presets sit on the existing MCP server records.
 * Tokens are not part of this module. Callers put them in the OS keychain
 * under connectorKeyAccount(id) and never write them into the SQLite config.
 */
import { POLYPAD_MCP_URL, type ConnectorAuth, type McpServerConfig, type McpTool } from "./mcp";
import { secretNeedsAuth } from "./oauth";

export interface ConnectorPreset {
  id: string;
  name: string;
  blurb: string;
  transport: "http" | "stdio";
  url: string;
  auth: ConnectorAuth;
  brokerProvider?: string;
  /** Header that carries the keychain token for auth "apikey". */
  apiKeyHeader?: string;
  secretEnv?: string;
  stdioCommand?: string;
  stdioArgs?: string[];
  /**
   * Set when the connector cannot work yet. The reason is shown in the
   * UI instead of a Sign in button: never present a dead connector as
   * working. Gmail and Drive have no remote MCP server to call, so
   * signing in would store a token the app could never use.
   */
  unavailable?: string;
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
    blurb: "GitHub's remote MCP. Connect opens the browser. It asks for full repository access (the repo scope, including private repos) — you approve that on GitHub. No token to paste.",
    transport: "http",
    url: "https://api.githubcopilot.com/mcp/",
    auth: "broker",
    brokerProvider: "github",
  },
  {
    id: "gmail",
    name: "Gmail",
    blurb: "Gmail has no remote MCP server yet, so there are no Gmail tools to connect.",
    transport: "http",
    url: "",
    auth: "broker",
    brokerProvider: "google",
    unavailable: "Not ready yet — Gmail tools are not built. Signing in would store a token the app cannot use.",
  },
  {
    id: "gdrive",
    name: "Google Drive",
    blurb: "Google Drive has no remote MCP server yet, so there are no Drive tools to connect.",
    transport: "http",
    url: "",
    auth: "broker",
    brokerProvider: "google",
    unavailable: "Not ready yet — Drive tools are not built. Signing in would store a token the app cannot use.",
  },
  {
    id: "slack",
    name: "Slack",
    blurb: "Slack's remote MCP. Connect opens Slack. Read scopes only.",
    transport: "http",
    url: "https://mcp.slack.com/mcp",
    auth: "broker",
    brokerProvider: "slack",
  },
  {
    id: "notion",
    name: "Notion",
    blurb: "Notion's hosted MCP. Connect uses the server's own login when it allows it.",
    transport: "http",
    url: "https://mcp.notion.com/mcp",
    auth: "mcp",
    brokerProvider: "notion",
  },
  {
    id: "x",
    name: "X",
    blurb: "X's remote MCP. Connect opens X. Read scopes only.",
    transport: "http",
    url: "https://api.x.com/mcp",
    auth: "broker",
    brokerProvider: "x",
  },
  {
    id: "vercel",
    name: "Vercel",
    blurb: "Vercel's hosted MCP. Connect uses the server's own login when it allows it.",
    transport: "http",
    url: "https://mcp.vercel.com",
    auth: "mcp",
    brokerProvider: "vercel",
  },
];

export type ConnectorStatus = "connected" | "needs_secret" | "off";

export function connectorKeyAccount(id: string): string {
  return `connector:${id}`;
}

export function presetById(id: string): ConnectorPreset | undefined {
  return CONNECTOR_PRESETS.find((preset) => preset.id === id);
}

/** Presets the UI may offer. Unavailable ones are listed separately, never as Sign in cards. */
export function connectablePresets(): ConnectorPreset[] {
  return CONNECTOR_PRESETS.filter((preset) => !preset.unavailable);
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
    apiKeyHeader: preset.apiKeyHeader,
    preset: preset.id,
    brokerProvider: preset.brokerProvider,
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
  /** Header that carries the key for auth "apikey". The key itself lives in the keychain. */
  apiKeyHeader?: string;
}): McpServerConfig {
  const name = input.name.trim();
  if (!name) throw new Error("Name is required.");
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "server";
  if (input.transport === "http" && !(input.url ?? "").trim()) throw new Error("A remote MCP URL is required.");
  if (input.transport === "stdio" && !(input.command ?? "").trim()) throw new Error("A local command is required.");
  const apiKeyHeader = (input.apiKeyHeader ?? "").trim();
  if (input.auth === "apikey") {
    if (!apiKeyHeader) throw new Error("An API key header name is required.");
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(apiKeyHeader)) throw new Error("That is not a valid header name.");
  }
  return {
    id,
    name,
    transport: input.transport,
    url: (input.url ?? "").trim(),
    command: (input.command ?? "").trim(),
    args: input.args ?? [],
    enabled: (input.auth ?? "none") === "none",
    auth: input.auth ?? "none",
    apiKeyHeader: apiKeyHeader || undefined,
    disabledTools: [],
  };
}

export function connectorStatus(server: McpServerConfig, hasSecret: boolean): ConnectorStatus {
  if (!server.enabled) return "off";
  if (secretNeedsAuth(server.auth) && !hasSecret) return "needs_secret";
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
    apiKeyHeader: server.apiKeyHeader ?? "",
    preset: server.preset ?? "",
    disabledTools: server.disabledTools ?? [],
    secretEnv: server.secretEnv ?? "",
    accountLabel: server.accountLabel ?? "",
    brokerProvider: server.brokerProvider ?? "",
  });
}

export function configContainsSecret(config: string, secret: string): boolean {
  if (!secret) return false;
  return config.includes(secret);
}
