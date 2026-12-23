import { describe, expect, it } from "vitest";
import {
  CONNECTOR_PRESETS,
  configContainsSecret,
  connectablePresets,
  connectorKeyAccount,
  connectorStatus,
  customServer,
  enabledTools,
  persistableConfig,
  brokerConnectorFor,
  presetById,
  serverFromPreset,
  toggleTool,
} from "./connectors";
import type { McpTool } from "./mcp";
import { secretNeedsAuth } from "./oauth";

const tools: McpTool[] = [
  { name: "list", description: "List", inputSchema: {} },
  { name: "send", description: "Send", inputSchema: {} },
];

describe("connectors", () => {
  it("lists the supported presets, including Polypad", () => {
    expect(CONNECTOR_PRESETS.map((preset) => preset.id)).toEqual([
      "polypad",
      "github",
      "gmail",
      "gdrive",
      "gcal",
      "slack",
      "notion",
      "x",
      "vercel",
      "telegram",
      "discord",
      "linear",
      "spotify",
    ]);
  });

  it("only offers connectors that can actually work", () => {
    expect(connectablePresets().map((preset) => preset.id)).toEqual([
      "polypad",
      "github",
      "gmail",
      "gdrive",
      "gcal",
      "slack",
      "notion",
      "x",
      "vercel",
      "telegram",
      "discord",
      "linear",
      "spotify",
    ]);
    // Gmail and Drive have local read-only tools (no remote MCP server),
    // so they are offered as Sign in cards behind the Google broker.
    expect(presetById("gmail")?.unavailable).toBeUndefined();
    expect(presetById("gdrive")?.unavailable).toBeUndefined();
    expect(presetById("gmail")?.brokerProvider).toBe("google");
    expect(presetById("gdrive")?.brokerProvider).toBe("google");
    expect(serverFromPreset(presetById("gmail")!)).toMatchObject({ url: "", auth: "broker" });
    // Calendar shares the Google broker with Gmail and Drive.
    expect(presetById("gcal")?.brokerProvider).toBe("google");
    expect(serverFromPreset(presetById("gcal")!)).toMatchObject({ url: "", auth: "broker" });
    // Telegram and Discord take a pasted bot token, kept in the keychain.
    expect(presetById("telegram")?.auth).toBe("apikey");
    expect(presetById("telegram")?.keyPlaceholder).toContain("BotFather");
    expect(presetById("discord")?.auth).toBe("apikey");
    expect(presetById("discord")?.keyPlaceholder).toContain("Discord developer portal");
    expect(serverFromPreset(presetById("telegram")!)).toMatchObject({ url: "", auth: "apikey", enabled: false });
    // Linear signs in natively (MCP DCR, read-only endpoint); Spotify broker.
    expect(presetById("linear")?.brokerProvider).toBe("linear");
    expect(presetById("spotify")?.brokerProvider).toBe("spotify");
    expect(serverFromPreset(presetById("linear")!)).toMatchObject({ url: "https://mcp.linear.app/mcp/readonly", auth: "mcp" });
    expect(brokerConnectorFor("gmail")).toBe("google");
    expect(brokerConnectorFor("gdrive")).toBe("google");
    expect(brokerConnectorFor("github")).toBe("github");
    expect(presetById("telegram")?.guide?.openUrl).toContain("BotFather");
    expect(serverFromPreset(presetById("spotify")!)).toMatchObject({ url: "", auth: "broker" });
  });

  it("adds a preset without putting the token in the saved config", () => {
    const github = serverFromPreset(CONNECTOR_PRESETS[1]);
    expect(github.id).toBe("github");
    expect(github.auth).toBe("broker");
    expect(github.brokerProvider).toBe("github");
    expect(github.enabled).toBe(false);
    const secret = "ghp_this_must_not_be_stored";
    const saved = persistableConfig(github);
    expect(configContainsSecret(saved, secret)).toBe(false);
    expect(saved).not.toContain("ghp_");
    expect(connectorKeyAccount(github.id)).toBe("connector:github");
  });

  it("treats Polypad as connected with no secret, and GitHub as needing one", () => {
    const polypad = serverFromPreset(CONNECTOR_PRESETS[0]);
    expect(polypad.enabled).toBe(true);
    expect(connectorStatus(polypad, false)).toBe("connected");
    const github = { ...serverFromPreset(CONNECTOR_PRESETS[1]), enabled: true };
    expect(connectorStatus(github, false)).toBe("needs_secret");
    expect(connectorStatus(github, true)).toBe("connected");
    expect(connectorStatus({ ...github, enabled: false }, true)).toBe("connected"); // saved token is the connection; flag heals
  });

  it("toggles tools and builds a custom server", () => {
    const server = serverFromPreset(CONNECTOR_PRESETS[4]);
    const hidden = toggleTool(server, "send", false);
    expect(enabledTools(tools, hidden.disabledTools).map((tool) => tool.name)).toEqual(["list"]);
    const shown = toggleTool(hidden, "send", true);
    expect(enabledTools(tools, shown.disabledTools)).toHaveLength(2);
    const custom = customServer({ name: "Local notes", transport: "stdio", command: "notes-mcp", auth: "none" });
    expect(custom.id).toBe("local-notes");
    expect(custom.enabled).toBe(true);
    expect(() => customServer({ name: "Web", transport: "http", url: "" })).toThrow(/URL/);
  });

  it("says plainly that GitHub asks for full repository access", () => {
    expect(presetById("github")?.blurb).toMatch(/repo scope/);
    expect(presetById("github")?.blurb).toMatch(/private repos/);
  });

  it("supports API-key-header auth without storing the key in the config", () => {
    expect(secretNeedsAuth("apikey")).toBe(true);
    const server = customServer({
      name: "Keyed",
      transport: "http",
      url: "https://mcp.example/mcp",
      auth: "apikey",
      apiKeyHeader: "x-api-key",
    });
    expect(server.apiKeyHeader).toBe("x-api-key");
    expect(server.enabled).toBe(false);
    const enabled = { ...server, enabled: true };
    expect(connectorStatus(enabled, false)).toBe("needs_secret");
    expect(connectorStatus(enabled, true)).toBe("connected");
    const saved = persistableConfig(server);
    expect(saved).toContain("x-api-key");
    expect(configContainsSecret(saved, "sk-secret-value")).toBe(false);
    expect(() => customServer({ name: "Keyed", transport: "http", url: "https://mcp.example/mcp", auth: "apikey" })).toThrow(/header name/);
    expect(() =>
      customServer({ name: "Keyed", transport: "http", url: "https://mcp.example/mcp", auth: "apikey", apiKeyHeader: "bad header" }),
    ).toThrow(/valid header/);
  });
});
