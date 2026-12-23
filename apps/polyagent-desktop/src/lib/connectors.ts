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
  /** Placeholder for the paste-key row, for auth "apikey" presets whose token is not a header key. */
  keyPlaceholder?: string;
  secretEnv?: string;
  stdioCommand?: string;
  stdioArgs?: string[];
  /**
   * Set when the connector cannot work yet. The reason is shown in the
   * UI instead of a Sign in button: never present a dead connector as
   * working. (Gmail and Drive used to carry this flag — they have local
   * read-only tools now, so they no longer do.)
   */
  unavailable?: string;
  /** Guided setup for pasted-token presets (Telegram/Discord bots). */
  guide?: { openUrl: string; openLabel: string; steps: string[] };
  /** Where the user creates the OAuth app when broker setup is needed. */
  setupUrl?: string;
}

export const GOOGLE_PRESET_IDS = ["gmail", "gdrive", "gcal"] as const;
export function isGooglePresetId(id: string | undefined): boolean {
  return Boolean(id && (GOOGLE_PRESET_IDS as readonly string[]).includes(id));
}
/** Broker connector name: Google presets share one combined grant. */
export function brokerConnectorFor(presetOrId: string | undefined): string {
  return isGooglePresetId(presetOrId) ? "google" : (presetOrId ?? "");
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
    blurb: "Gmail, read-only. Connect opens Google. The model can search and read your mail; it cannot send or delete anything.",
    transport: "http",
    url: "",
    auth: "broker",
    brokerProvider: "google",
  },
  {
    id: "gdrive",
    name: "Google Drive",
    blurb: "Google Drive, read-only. Connect opens Google. The model can list and read text files; it cannot modify, share, or upload anything.",
    transport: "http",
    url: "",
    auth: "broker",
    brokerProvider: "google",
  },
  {
    id: "gcal",
    name: "Google Calendar",
    blurb: "Google Calendar, read-only. Connect opens Google — the same sign-in as Gmail and Drive. The model can list and read your events; it cannot create, change, or delete anything.",
    transport: "http",
    url: "",
    auth: "broker",
    brokerProvider: "google",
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
    blurb: "X's remote MCP. Connect opens X. Read scopes only, plus offline access so it stays signed in.",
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
  {
    id: "telegram",
    name: "Telegram",
    blurb: "Telegram, read-only plus approval-gated sends. Paste a bot token from @BotFather — it stays in the OS keychain. The model can list your chats and read recent messages. Sending a message always asks you first.",
    transport: "http",
    url: "",
    auth: "apikey",
    keyPlaceholder: "Bot token from @BotFather",
    guide: { openUrl: "https://t.me/BotFather", openLabel: "Open @BotFather", steps: ["Tap Open @BotFather and send /newbot.", "Pick a name and username for your bot.", "Copy the token BotFather gives you and paste it below."] },
  },
  {
    id: "discord",
    name: "Discord",
    blurb: "Discord, read-only plus approval-gated sends. Paste a bot token from the Discord developer portal — it stays in the OS keychain. The model can list your servers and channels and read recent messages. Sending a message always asks you first.",
    transport: "http",
    url: "",
    auth: "apikey",
    keyPlaceholder: "Bot token from the Discord developer portal",
    guide: { openUrl: "https://discord.com/developers/applications", openLabel: "Open Discord developer portal", steps: ["Create an application, then open Bot in the left menu.", "Click Reset Token and copy the bot token.", "Paste it below — we check it before saving."] },
  },
  {
    id: "linear",
    name: "Linear",
    blurb: "Linear, read-only. Connect opens Linear's own sign-in — no setup needed. The model can list and search issues and projects; it cannot create or change anything.",
    transport: "http",
    url: "https://mcp.linear.app/mcp/readonly",
    auth: "mcp",
    brokerProvider: "linear",
  },
  {
    id: "spotify",
    name: "Spotify",
    blurb: "Spotify, read-only plus approval-gated playback. Connect opens Spotify. The model can search music, list your playlists, and see what is playing. Play and pause always ask you first — the login also asks for playback control, which is only ever used after you approve.",
    transport: "http",
    url: "",
    auth: "broker",
    brokerProvider: "spotify",
    setupUrl: "https://developer.spotify.com/dashboard",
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
  // A saved token IS the connection. Disconnect deletes the token, so
  // secret-present + enabled=false only happens when the enabled flag
  // was lost (restart mid-save, older build) — showing "Not connected"
  // then strands a working login. The panel heals the flag on sight.
  if (secretNeedsAuth(server.auth) && hasSecret) return "connected";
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
