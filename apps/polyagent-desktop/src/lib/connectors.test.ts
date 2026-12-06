import { describe, expect, it } from "vitest";
import {
  CONNECTOR_PRESETS,
  configContainsSecret,
  connectorKeyAccount,
  connectorStatus,
  customServer,
  enabledTools,
  persistableConfig,
  serverFromPreset,
  toggleTool,
} from "./connectors";
import type { McpTool } from "./mcp";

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
      "slack",
      "notion",
      "x",
      "vercel",
    ]);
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
    expect(connectorStatus({ ...github, enabled: false }, true)).toBe("off");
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
});
