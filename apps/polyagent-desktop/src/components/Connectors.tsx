import { useEffect, useState } from "react";
import {
  CONNECTOR_PRESETS,
  GOOGLE_PRESET_IDS,
  isGooglePresetId,
  connectablePresets,
  connectorKeyAccount,
  connectorStatus,
  customServer,
  presetById,
  serverFromPreset,
  toggleTool,
} from "../lib/connectors";
import type { McpServerConfig } from "../lib/mcp";
import { parseConnectorSecret } from "../lib/oauth";
import { validateBotToken } from "../lib/bot-validate";
import { brokerStatus, connectServer, revokeConnectorSecret } from "../lib/oauth-flow";
import { keychainGet, keychainHas, oauthListen, oauthWait, openExternal } from "../lib/platform";
import { APP_VERSION } from "../lib/version";
import { useAgent } from "../state";

export function Connectors() {
  const agent = useAgent();
  const [secrets, setSecrets] = useState<Record<string, boolean>>({});
  const [setup, setSetup] = useState<Record<string, boolean>>({});
  const [brokerSetupNeeded, setBrokerSetupNeeded] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>("polypad");
  const [custom, setCustom] = useState({ name: "", transport: "http" as "http" | "stdio", url: "", command: "", auth: "none" as "none" | "mcp" | "apikey", apiKeyHeader: "x-api-key", apiKey: "" });
  const [formError, setFormError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [keyDraftFor, setKeyDraftFor] = useState<string | null>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [cardError, setCardError] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      void Promise.all(
        agent.servers.map(async (server) => {
          // A keychain read error must not flip Connected to Not
          // connected: keep the last known value on failure.
          const has = await keychainHas(connectorKeyAccount(server.id)).catch(() => null);
          return [server.id, has] as const;
        }),
      ).then((pairs) => {
        if (cancelled) return;
        const known = pairs.filter(([, has]) => has !== null) as [string, boolean][];
        setSecrets((current) => ({ ...current, ...Object.fromEntries(known) }));
        // Heal: token saved but enabled flag lost (restart mid-save or
        // an older build) reads as Not connected forever. Disconnect
        // deletes the token, so secret + disabled is always safe to
        // re-enable.
        for (const [id, has] of known) {
          if (!has) continue;
          const server = agent.servers.find((item) => item.id === id);
          if (server && !server.enabled) agent.saveServer({ ...server, enabled: true });
        }
      });
    };
    refresh();
    // OAuth finishes in the browser while this panel may already be open.
    // Poll the keychain and refresh on focus so Connected appears without
    // leaving/reopening Connectors (all providers, incl. GitHub and X).
    const timer = window.setInterval(refresh, 2000);
    const onFocus = () => refresh();
    const onVisible = () => { if (!document.hidden) refresh(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [agent.servers]);

  // Broker-only presets need the web side to have that provider's OAuth
  // client configured. Check once so a dead preset reads "Not set up yet"
  // before anyone taps it, instead of failing after the browser opens.
  // A failed check fails open: the connect attempt reports setup_needed then.
  // Native-OAuth presets (Notion, Vercel) are skipped: the broker is only
  // their fallback, so its status says nothing about whether they work.
  useEffect(() => {
    let cancelled = false;
    const providers = [
      ...new Set(
        connectablePresets()
          .filter((preset) => preset.auth === "broker" && preset.brokerProvider)
          .map((preset) => preset.brokerProvider as string),
      ),
    ];
    void Promise.all(
      providers.map(async (provider) => [provider, await brokerStatus(provider, fetch).catch(() => "ready" as const)] as const),
    ).then((pairs) => {
      if (!cancelled) {
        setBrokerSetupNeeded(
          Object.fromEntries(pairs.filter(([, status]) => status === "setup_needed").map(([provider]) => [provider, true])),
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const added = new Set(agent.servers.map((server) => server.preset ?? server.id));
  const googleServers = GOOGLE_PRESET_IDS.map((id) => agent.servers.find((item) => item.id === id)).filter(Boolean);
  const googleConnected = googleServers.length === GOOGLE_PRESET_IDS.length && googleServers.every((item) => item!.enabled && secrets[item!.id]);
  const googleAccount = googleServers.find((item) => item!.accountLabel)?.accountLabel ?? "";

  async function connect(server: McpServerConfig) {
    setFormError(null);
    setCardError((current) => ({ ...current, [server.id]: "" }));
    setBusy(server.id);
    try {
      if (!server.auth || server.auth === "none") {
        agent.saveServer({ ...server, enabled: true });
        return;
      }
      // Pasted-key servers (Telegram, Discord) have no sign-in flow:
      // the server is saved and the key is pasted in the panel below.
      // connectServer would throw for them, so stop here.
      if (server.auth === "apikey" || server.auth === "bearer") {
        agent.saveServer(server);
        return;
      }
      const outcome = await connectServer(server, { listen: oauthListen, wait: oauthWait, open: openExternal });
      if (outcome.kind === "setup_needed") {
        setSetup((current) => ({ ...current, [server.id]: true }));
        return;
      }
      // One Google sign-in covers Gmail, Drive, and Calendar: share the
      // combined grant with all three and enable them together.
      const targets = isGooglePresetId(server.preset ?? server.id)
        ? GOOGLE_PRESET_IDS.map((id) => agent.servers.find((item) => item.id === id) ?? serverFromPreset(presetById(id)!))
        : [server];
      for (const target of targets) {
        await agent.saveKey(connectorKeyAccount(target.id), JSON.stringify(outcome.secret));
        agent.saveServer({ ...target, enabled: true, accountLabel: outcome.account });
      }
      // Show Connected immediately: saveKey resolved, so do not let a
      // slow keychain re-read or tool refresh hide a successful sign-in.
      setSecrets((current) => ({ ...current, ...Object.fromEntries(targets.map((t) => [t.id, true])) }));
      const verified = await Promise.all(targets.map(async (t) => [t.id, await keychainHas(connectorKeyAccount(t.id)).catch(() => true)] as const));
      if (verified.some(([, ok]) => !ok)) throw new Error("Signed in, but the token could not be saved to the keychain. Try Connect again.");
      setSetup((current) => ({ ...current, [server.id]: false }));
      setInfo(`${server.name} connected${outcome.account ? ` as ${outcome.account}` : ""}.`);
      await agent.refreshTools().catch(() => undefined);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not connect.";
      setFormError(message);
      // Also on the card itself: the top-of-panel error is off-screen
      // when the user is scrolled down to X/Vercel, so a failed
      // sign-in looked like nothing happened.
      setCardError((current) => ({ ...current, [server.id]: message }));
    } finally {
      setBusy(null);
    }
  }

  async function disconnect(server: McpServerConfig) {
    const secret = parseConnectorSecret(await keychainGet(connectorKeyAccount(server.id)));
    if (secret) await revokeConnectorSecret(secret);
    const siblings = isGooglePresetId(server.preset ?? server.id)
      ? agent.servers.filter((item) => isGooglePresetId(item.preset ?? item.id))
      : [server];
    for (const item of siblings) {
      await agent.clearKey(connectorKeyAccount(item.id));
      agent.saveServer({ ...item, enabled: false, accountLabel: "" });
    }
    setSecrets((current) => ({ ...current, ...Object.fromEntries(siblings.map((t) => [t.id, false])) }));
    // A token from Notion's own sign-in (native DCR, public client) cannot
    // be revoked from here: Notion's revoke endpoint needs the OAuth
    // client secret, which a public client never has. Say so plainly.
    if (secret?.tier === "mcp" && server.brokerProvider === "notion") {
      setInfo("Disconnected in this app. Also remove Poly in Notion → Settings → My connections — the token itself is still valid until you do.");
    } else if (secret?.tier === "broker" && (server.brokerProvider === "linear" || server.brokerProvider === "spotify")) {
      // Neither Linear nor Spotify offers a token-revocation endpoint,
      // so the broker cannot kill the token server-side. The keychain
      // copy is gone; the live token stays valid until it expires or
      // the user removes Polyagent in the provider's settings.
      setInfo(
        server.brokerProvider === "linear"
          ? "Disconnected in this app. Also remove Poly in Linear → Settings → Security — the token itself is still valid until you do."
          : "Disconnected in this app. Also remove Poly in Spotify → Account → Apps — the token itself is still valid until you do.",
      );
    } else {
      setInfo(null);
    }
  }

  /** Save a pasted key for a bearer / API-key server. The key goes to the
   * OS keychain, never into the saved server config. */
  async function savePastedKey(server: McpServerConfig) {
    const key = keyDraft.trim();
    if (!key) {
      setFormError("Paste a key first.");
      return;
    }
    setFormError(null);
    if (server.id === "telegram" || server.id === "discord") {
      const check = await validateBotToken(server.id, key);
      if (!check.ok) { setFormError(check.error); return; }
      await agent.saveKey(connectorKeyAccount(server.id), key);
      setSecrets((current) => ({ ...current, [server.id]: true }));
      setKeyDraft(""); setKeyDraftFor(null);
      agent.saveServer({ ...server, enabled: true, accountLabel: check.label });
      setInfo(`${server.name} connected as ${check.label}.`);
      await agent.refreshTools();
      return;
    }
    await agent.saveKey(connectorKeyAccount(server.id), key);
    setSecrets((current) => ({ ...current, [server.id]: true }));
    setKeyDraft("");
    setKeyDraftFor(null);
    agent.saveServer({ ...server, enabled: true });
    await agent.refreshTools();
  }

  async function addCustom() {
    try {
      const parts = custom.command.trim().split(/\s+/);
      const server = customServer({
        name: custom.name,
        transport: custom.transport,
        url: custom.url,
        command: custom.transport === "stdio" ? parts[0] : "",
        args: custom.transport === "stdio" ? parts.slice(1) : [],
        auth: custom.auth,
        apiKeyHeader: custom.transport === "http" && custom.auth === "apikey" ? custom.apiKeyHeader : undefined,
      });
      if (custom.auth === "apikey" && !custom.apiKey.trim()) throw new Error("Paste the API key for this server.");
      agent.saveServer(server);
      if (custom.auth === "apikey") {
        await agent.saveKey(connectorKeyAccount(server.id), custom.apiKey.trim());
        setSecrets((current) => ({ ...current, [server.id]: true }));
        agent.saveServer({ ...server, enabled: true });
        await agent.refreshTools();
      }
      setFormError(null);
      setCustom({ name: "", transport: "http", url: "", command: "", auth: "none", apiKeyHeader: "x-api-key", apiKey: "" });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not add the server.");
    }
  }

  return (
    <div className="stage">
      <div className="panel">
        <h3>Connect a service</h3>
        <p>Signing in opens the browser. You approve there, and the app comes back signed in. Tokens stay in the OS keychain. <span className="mono">Poly v{APP_VERSION}</span></p>
        {formError && <p className="error">{formError}</p>}
        {info && <p>{info}</p>}
        <div className="cards">
          {googleConnected ? (
            <div className="card" aria-label="Google connected">
              <strong>Google — Gmail, Drive &amp; Calendar</strong>
              <span className="ok">✓ Connected{googleAccount ? ` as ${googleAccount}` : ""}</span>
              <span>All three are connected below. No need to sign in again.</span>
            </div>
          ) : (
            <button className="card" type="button" disabled={busy !== null} onClick={() => { const servers = GOOGLE_PRESET_IDS.map((id) => agent.servers.find((item) => item.id === id) ?? serverFromPreset(presetById(id)!)); servers.forEach((item) => agent.saveServer(item)); void connect(servers[0]); }}>
              <strong>Google — Gmail, Drive &amp; Calendar</strong>
              <span>One sign-in connects all three, read-only.</span>
              <span>{busy ? "Waiting for browser…" : "Connect"}</span>
            </button>
          )}
          {connectablePresets().filter((preset) => !added.has(preset.id) && !isGooglePresetId(preset.id)).map((preset) => {
            const setupNeeded = Boolean(preset.brokerProvider && brokerSetupNeeded[preset.brokerProvider]);
            if (setupNeeded) {
              return (
                <div key={preset.id} className="card" aria-disabled="true">
                  <strong>{preset.name}</strong>
                  <span>Not set up yet — Poly does not have this login configured.</span>
                  {preset.setupUrl && <button className="ghost" type="button" onClick={() => void openExternal(preset.setupUrl!)}>Create app</button>}
                </div>
              );
            }
            return (
              <button key={preset.id} className="card" type="button" disabled={busy !== null} onClick={() => { const server = serverFromPreset(preset); agent.saveServer(server); if (preset.guide) { setKeyDraftFor(server.id); setKeyDraft(""); } else void connect(server); }}>
                <strong>{preset.name}</strong>
                <span>{preset.blurb}</span>
                <span>{busy === preset.id ? "Waiting for browser…" : "Connect"}</span>
              </button>
            );
          })}
        </div>
        {CONNECTOR_PRESETS.some((preset) => preset.unavailable) && (
          <p>Coming soon: {CONNECTOR_PRESETS.filter((preset) => preset.unavailable).map((preset) => preset.name).join(", ")}.</p>
        )}
      </div>
      {agent.servers.map((server) => {
        const status = connectorStatus(server, Boolean(secrets[server.id]));
        const preset = server.preset ? presetById(server.preset) : undefined;
        const unavailable = preset?.unavailable;
        const brokerNotReady = Boolean(preset?.brokerProvider && brokerSetupNeeded[preset.brokerProvider]);
        const disabled = new Set(server.disabledTools ?? []);
        const tools = agent.tools.filter((tool) => tool.serverId === server.id && !disabled.has(tool.name));
        return (
          <div className="panel" key={server.id}>
            <div className="row">
              <h3>{server.name}</h3>
              <span className={status === "connected" ? "connected-pill" : ""}>{setup[server.id] ? "Setup needed" : status === "connected" ? `✓ Connected${server.accountLabel ? ` as ${server.accountLabel}` : ""}` : "Not connected"}</span>
            </div>
            <p>{preset?.blurb ?? `${server.transport} connector`}</p>
            {unavailable && <p>{unavailable}</p>}
            {brokerNotReady && !unavailable && <p>Not set up yet — Poly does not have this login configured.</p>}
            {setup[server.id] && <p>Not set up yet — Poly has no login configured for this service, and the service's own sign-in didn't work either. It needs setup on polyagent.cloud before it can connect.</p>}
            {status === "connected" && <p className="ok">✓ This connector is connected and ready to use.</p>}
            {cardError[server.id] && <p className="error">{cardError[server.id]}</p>}
            <details className="details">
              <summary>Details</summary>
              <p className="mono">{server.transport === "stdio" ? server.command : server.url || "No remote address yet"}</p>
            </details>
            <div className="row">
              {!unavailable && (
                <button className="ghost" type="button" onClick={() => setOpenId(openId === server.id ? null : server.id)}>
                  {openId === server.id ? "Hide tools" : "Tools"}
                </button>
              )}
              {unavailable ? null : status === "connected" ? (
                <>
                  {(server.auth === "apikey" || server.auth === "bearer") ? (
                    <button className="ghost" type="button" onClick={() => { setKeyDraftFor(server.id); setKeyDraft(""); }}>Replace key</button>
                  ) : (
                    <button className="ghost" type="button" disabled={busy === server.id} onClick={() => void connect(server)}>Reconnect</button>
                  )}
                  <button className="danger" type="button" onClick={() => void disconnect(server)}>Disconnect</button>
                </>
              ) : brokerNotReady ? (
                <button className="primary" type="button" disabled>Not set up yet</button>
              ) : (server.auth === "apikey" || server.auth === "bearer") ? (
                <button className="primary" type="button" onClick={() => { setKeyDraftFor(server.id); setKeyDraft(""); }}>
                  Paste API key
                </button>
              ) : (
                <button className="primary" type="button" disabled={busy === server.id} onClick={() => void connect(server)}>
                  {busy === server.id ? "Waiting for the browser" : server.auth && server.auth !== "none" ? "Sign in" : "Add"}
                </button>
              )}
              {!server.builtin && <button className="ghost" type="button" onClick={() => agent.deleteServer(server.id)}>Remove</button>}
            </div>
            {keyDraftFor === server.id && preset?.guide && (
              <div>
                <ol>{preset.guide.steps.map((step) => <li key={step}>{step}</li>)}</ol>
                <button className="ghost" type="button" onClick={() => void openExternal(preset.guide!.openUrl)}>{preset.guide.openLabel}</button>
              </div>
            )}
            {keyDraftFor === server.id && (server.auth === "apikey" || server.auth === "bearer") && (
              <div className="row">
                <label className="field">API key
                  <input type="password" autoComplete="off" placeholder={preset?.keyPlaceholder ?? (server.auth === "apikey" ? `Key sent as ${server.apiKeyHeader ?? "x-api-key"}` : "Bearer token")} value={keyDraft} onChange={(event) => setKeyDraft(event.target.value)} />
                </label>
                <button className="primary" type="button" onClick={() => void savePastedKey(server)}>Save key</button>
              </div>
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
        <details>
        <summary>Add custom</summary>
        <h3>Add a custom service</h3>
        <label className="field">Name<input value={custom.name} onChange={(event) => setCustom({ ...custom, name: event.target.value })} /></label>
        <label className="field">Transport
          <select value={custom.transport} onChange={(event) => setCustom({ ...custom, transport: event.target.value as "http" | "stdio" })}>
            <option value="http">Remote URL</option>
            <option value="stdio">Local stdio</option>
          </select>
        </label>
        <label className="field">Auth
          <select value={custom.auth} onChange={(event) => setCustom({ ...custom, auth: event.target.value as "none" | "mcp" | "apikey" })}>
            <option value="none">None</option>
            <option value="mcp">Sign in with the service</option>
            <option value="apikey">API key header</option>
          </select>
        </label>
        {custom.transport === "http" ? (
          <label className="field">URL<input value={custom.url} onChange={(event) => setCustom({ ...custom, url: event.target.value })} placeholder="https://example.com/mcp" /></label>
        ) : (
          <label className="field">Command<input value={custom.command} onChange={(event) => setCustom({ ...custom, command: event.target.value })} placeholder="npx" /></label>
        )}
        {custom.transport === "http" && custom.auth === "apikey" && (
          <>
            <label className="field">Key header<input value={custom.apiKeyHeader} onChange={(event) => setCustom({ ...custom, apiKeyHeader: event.target.value })} placeholder="x-api-key" /></label>
            <label className="field">API key<input type="password" autoComplete="off" value={custom.apiKey} onChange={(event) => { const next = event.target.value; setCustom({ ...custom, apiKey: next }); }} placeholder="Paste the key — it goes to the OS keychain, not the config" /></label>
          </>
        )}
        <button className="primary" type="button" onClick={() => void addCustom()}>Add connector</button>
        </details>
      </div>
    </div>
  );
}
