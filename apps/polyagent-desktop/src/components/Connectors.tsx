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
import { parseConnectorSecret } from "../lib/oauth";
import { connectServer, revokeConnectorSecret } from "../lib/oauth-flow";
import { keychainGet, keychainHas, oauthListen, oauthWait, openExternal } from "../lib/platform";
import { useAgent } from "../state";

export function Connectors() {
  const agent = useAgent();
  const [secrets, setSecrets] = useState<Record<string, boolean>>({});
  const [setup, setSetup] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>("polypad");
  const [custom, setCustom] = useState({ name: "", transport: "http" as "http" | "stdio", url: "", command: "", auth: "none" as "none" | "mcp" });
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

  async function connect(server: McpServerConfig) {
    setFormError(null);
    setBusy(server.id);
    try {
      if (!server.auth || server.auth === "none") {
        agent.saveServer({ ...server, enabled: true });
        return;
      }
      const outcome = await connectServer(server, { listen: oauthListen, wait: oauthWait, open: openExternal });
      if (outcome.kind === "setup_needed") {
        setSetup((current) => ({ ...current, [server.id]: true }));
        return;
      }
      await agent.saveKey(connectorKeyAccount(server.id), JSON.stringify(outcome.secret));
      setSecrets((current) => ({ ...current, [server.id]: true }));
      setSetup((current) => ({ ...current, [server.id]: false }));
      agent.saveServer({ ...server, enabled: true, accountLabel: outcome.account });
      await agent.refreshTools();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not connect.");
    } finally {
      setBusy(null);
    }
  }

  async function disconnect(server: McpServerConfig) {
    const secret = parseConnectorSecret(await keychainGet(connectorKeyAccount(server.id)));
    if (secret) await revokeConnectorSecret(secret);
    await agent.clearKey(connectorKeyAccount(server.id));
    setSecrets((current) => ({ ...current, [server.id]: false }));
    agent.saveServer({ ...server, enabled: false, accountLabel: "" });
  }

  return (
    <div className="stage">
      <div className="panel">
        <h3>Connect a service</h3>
        <p>Signing in opens the browser. You approve there, and the app comes back signed in. Tokens stay in the OS keychain.</p>
        {formError && <p className="error">{formError}</p>}
        <div className="cards">
          {CONNECTOR_PRESETS.filter((preset) => !added.has(preset.id)).map((preset) => (
            <button key={preset.id} className="card" type="button" onClick={() => { const server = serverFromPreset(preset); agent.saveServer(server); void connect(server); }}>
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
              <span className={status === "connected" ? "ok" : ""}>{setup[server.id] ? "Setup needed" : status === "connected" ? "Connected" : "Off"}</span>
            </div>
            <p>{preset?.blurb ?? `${server.transport} connector`}</p>
            {server.accountLabel && <p>{server.accountLabel}</p>}
            <details className="details">
              <summary>Details</summary>
              <p className="mono">{server.transport === "stdio" ? server.command : server.url || "No remote address yet"}</p>
            </details>
            <div className="row">
              <button className="ghost" type="button" onClick={() => setOpenId(openId === server.id ? null : server.id)}>
                {openId === server.id ? "Hide tools" : "Tools"}
              </button>
              {status === "connected" ? (
                <>
                  <button className="ghost" type="button" disabled={busy === server.id} onClick={() => void connect(server)}>Sign in again</button>
                  <button className="danger" type="button" onClick={() => void disconnect(server)}>Disconnect</button>
                </>
              ) : (
                <button className="primary" type="button" disabled={busy === server.id} onClick={() => void connect(server)}>
                  {busy === server.id ? "Waiting for the browser" : server.auth && server.auth !== "none" ? "Sign in" : "Add"}
                </button>
              )}
              {!server.builtin && <button className="ghost" type="button" onClick={() => agent.deleteServer(server.id)}>Remove</button>}
            </div>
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
        <h3>Add a custom service</h3>
        <label className="field">Name<input value={custom.name} onChange={(event) => setCustom({ ...custom, name: event.target.value })} /></label>
        <label className="field">Transport
          <select value={custom.transport} onChange={(event) => setCustom({ ...custom, transport: event.target.value as "http" | "stdio" })}>
            <option value="http">Remote URL</option>
            <option value="stdio">Local stdio</option>
          </select>
        </label>
        <label className="field">Auth
          <select value={custom.auth} onChange={(event) => setCustom({ ...custom, auth: event.target.value as "none" | "mcp" })}>
            <option value="none">None</option>
            <option value="mcp">Sign in with the service</option>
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
