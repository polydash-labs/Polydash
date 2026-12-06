import { useEffect, useState } from "react";
import {
  CONNECTOR_PRESETS,
  connectorKeyAccount,
  connectorStatus,
  customServer,
  presetById,
  serverFromPreset,
  toggleTool,
} from "../lib/connectors";
import type { McpServerConfig } from "../lib/mcp";
import { keychainHas } from "../lib/platform";
import { useAgent } from "../state";

export function Connectors() {
  const agent = useAgent();
  const [secrets, setSecrets] = useState<Record<string, boolean>>({});
  const [token, setToken] = useState<Record<string, string>>({});
  const [openId, setOpenId] = useState<string | null>("polypad");
  const [custom, setCustom] = useState({ name: "", transport: "http" as "http" | "stdio", url: "", command: "", auth: "none" as "none" | "bearer" | "oauth" });
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.all(
      agent.servers.map(async (server) => [server.id, await keychainHas(connectorKeyAccount(server.id))] as const),
    ).then((pairs) => {
      if (!cancelled) setSecrets(Object.fromEntries(pairs));
    });
    return () => {
      cancelled = true;
    };
  }, [agent.servers]);

  const added = new Set(agent.servers.map((server) => server.preset ?? server.id));

  function connect(server: McpServerConfig) {
    const value = (token[server.id] ?? "").trim();
    if ((server.auth === "bearer" || server.auth === "oauth") && !value && !secrets[server.id]) {
      setFormError("Paste an access token. It is saved in the OS keychain and not shown again.");
      return;
    }
    setFormError(null);
    const finish = () => {
      agent.saveServer({ ...server, enabled: true });
      setToken((current) => ({ ...current, [server.id]: "" }));
      void agent.refreshTools();
    };
    if (value) {
      void agent.saveKey(connectorKeyAccount(server.id), value).then(() => {
        setSecrets((current) => ({ ...current, [server.id]: true }));
        finish();
      }).catch((err: Error) => setFormError(err.message));
      return;
    }
    finish();
  }

  function disconnect(server: McpServerConfig) {
    void agent.clearKey(connectorKeyAccount(server.id));
    setSecrets((current) => ({ ...current, [server.id]: false }));
    agent.saveServer({ ...server, enabled: false });
  }

  return (
    <div className="stage">
      <div className="panel">
        <h3>Connectors</h3>
        <p>Each connector is an MCP server. Tokens stay in the OS keychain. This app does not include vendor OAuth client ids, so connecting Gmail, Drive, Slack, Notion, X, GitHub, or Vercel means pasting an access token or pointing at a URL you control.</p>
        {formError && <p className="error">{formError}</p>}
        <div className="cards">
          {CONNECTOR_PRESETS.filter((preset) => !added.has(preset.id)).map((preset) => (
            <button key={preset.id} className="card" type="button" onClick={() => agent.saveServer(serverFromPreset(preset))}>
              <strong>{preset.name}</strong>
              <span>{preset.blurb}</span>
            </button>
          ))}
        </div>
      </div>
      {agent.servers.map((server) => {
        const status = connectorStatus(server, Boolean(secrets[server.id]));
        const preset = server.preset ? presetById(server.preset) : undefined;
        const disabled = new Set(server.disabledTools ?? []);
        const tools = agent.tools.filter((tool) => tool.serverId === server.id && !disabled.has(tool.name));
        return (
          <div className="panel" key={server.id}>
            <div className="row">
              <h3>{server.name}</h3>
              <span className={status === "connected" ? "ok" : ""}>{status === "needs_secret" ? "Needs a token" : status === "connected" ? "Connected" : "Off"}</span>
            </div>
            <p>{preset?.blurb ?? `${server.transport} connector`}</p>
            <p className="mono">{server.transport === "stdio" ? server.command : server.url || "No URL yet"}</p>
            <div className="row">
              <button className="ghost" type="button" onClick={() => setOpenId(openId === server.id ? null : server.id)}>
                {openId === server.id ? "Hide tools" : "Tools"}
              </button>
              {status === "connected" ? (
                <button className="danger" type="button" onClick={() => disconnect(server)}>Disconnect</button>
              ) : (
                <button className="primary" type="button" onClick={() => connect(server)}>Connect</button>
              )}
              {!server.builtin && <button className="ghost" type="button" onClick={() => agent.deleteServer(server.id)}>Remove</button>}
            </div>
            {status !== "connected" && server.auth !== "none" && (
              <label className="field">Access token
                <input type="password" autoComplete="off" value={token[server.id] ?? ""} placeholder="Stored in the keychain. Not shown again." onChange={(event) => setToken((current) => ({ ...current, [server.id]: event.target.value }))} />
              </label>
            )}
            {openId === server.id && (
              <div className="list">
                {tools.length === 0 && <p>No tools yet. Connect, then refresh.</p>}
                {tools.map((tool) => (
                  <div className="item" key={tool.publicName}>
                    <div>
                      <strong className="mono">{tool.name}</strong>
                      <div>{tool.description.slice(0, 160)}</div>
                    </div>
                    <button className="ghost" type="button" onClick={() => agent.saveServer(toggleTool(server, tool.name, false))}>Off</button>
                  </div>
                ))}
                {(server.disabledTools ?? []).map((name) => (
                  <div className="item" key={name}>
                    <div><strong className="mono">{name}</strong><div>Off</div></div>
                    <button className="ghost" type="button" onClick={() => agent.saveServer(toggleTool(server, name, true))}>On</button>
                  </div>
                ))}
                <button className="ghost" type="button" onClick={() => void agent.refreshTools()}>Refresh tools</button>
              </div>
            )}
          </div>
        );
      })}
      <div className="panel">
        <h3>Custom server</h3>
        <label className="field">Name<input value={custom.name} onChange={(event) => setCustom({ ...custom, name: event.target.value })} /></label>
        <label className="field">Transport
          <select value={custom.transport} onChange={(event) => setCustom({ ...custom, transport: event.target.value as "http" | "stdio" })}>
            <option value="http">Remote URL</option>
            <option value="stdio">Local stdio</option>
          </select>
        </label>
        <label className="field">Auth
          <select value={custom.auth} onChange={(event) => setCustom({ ...custom, auth: event.target.value as "none" | "bearer" | "oauth" })}>
            <option value="none">None</option>
            <option value="bearer">Bearer token</option>
            <option value="oauth">OAuth token</option>
          </select>
        </label>
        {custom.transport === "http" ? (
          <label className="field">URL<input value={custom.url} onChange={(event) => setCustom({ ...custom, url: event.target.value })} placeholder="https://example.com/mcp" /></label>
        ) : (
          <label className="field">Command<input value={custom.command} onChange={(event) => setCustom({ ...custom, command: event.target.value })} placeholder="npx" /></label>
        )}
        <button className="primary" type="button" onClick={() => {
          try {
            const parts = custom.command.trim().split(/\s+/);
            agent.saveServer(customServer({
              name: custom.name,
              transport: custom.transport,
              url: custom.url,
              command: custom.transport === "stdio" ? parts[0] : "",
              args: custom.transport === "stdio" ? parts.slice(1) : [],
              auth: custom.auth,
            }));
            setFormError(null);
            setCustom({ name: "", transport: "http", url: "", command: "", auth: "none" });
          } catch (err) {
            setFormError(err instanceof Error ? err.message : "Could not add the server.");
          }
        }}>Add connector</button>
      </div>
    </div>
  );
}
