/**
 * Runs MCP dynamic-client OAuth, or the polyagent.cloud broker, then returns a
 * keychain bundle. Tokens are not logged.
 */
import type { McpServerConfig } from "./mcp";
import { brokerConnectorFor } from "./connectors";
import { APP_VERSION } from "./version";
import {
  authorizationServerMetadataUrls,
  authorizationUrl,
  canonicalResource,
  createPkce,
  dynamicClientRegistrationBody,
  expiresAtFrom,
  parseWwwAuthenticate,
  randomUrlSafe,
  resourceMetadataUrls,
  selectScopes,
  supportsPublicDcr,
  tokenNeedsRefresh,
  tokenRequestBody,
  type AuthorizationServerMetadata,
  type ConnectorSecret,
  type ProtectedResourceMetadata,
} from "./oauth";

export const BROKER_ORIGIN = "https://polyagent.cloud";

export interface OAuthDeps {
  fetchImpl?: typeof fetch;
  listen: () => Promise<number>;
  wait: (timeoutMs: number) => Promise<{ code: string; state: string; ticket: string; error?: string }>;
  open: (url: string) => Promise<void>;
  now?: () => number;
}

export type ConnectOutcome =
  | { kind: "setup_needed" }
  | { kind: "connected"; secret: ConnectorSecret; account: string };

interface PreparedMcp {
  authorizationUrl: string;
  clientId: string;
  verifier: string;
  state: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  userinfoEndpoint?: string;
  resource: string;
  redirectUri: string;
}

export async function prepareMcpOauth(mcpUrl: string, redirectUri: string, fetchImpl: typeof fetch): Promise<PreparedMcp | null> {
  const probe = await fetchImpl(mcpUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "polyagent", version: APP_VERSION } },
    }),
  });
  const header = probe.headers.get("WWW-Authenticate") ?? probe.headers.get("www-authenticate");
  const challenge = parseWwwAuthenticate(header);
  if (probe.status !== 401 && !challenge.resourceMetadata) return null;

  let resourceMeta: ProtectedResourceMetadata | null = null;
  for (const url of resourceMetadataUrls(mcpUrl, challenge.resourceMetadata)) {
    const response = await fetchImpl(url, { headers: { Accept: "application/json" } });
    if (!response.ok) continue;
    resourceMeta = (await response.json()) as ProtectedResourceMetadata;
    break;
  }
  const issuer = resourceMeta?.authorization_servers?.[0];
  if (!issuer) return null;

  let serverMeta: AuthorizationServerMetadata | null = null;
  for (const url of authorizationServerMetadataUrls(issuer)) {
    const response = await fetchImpl(url, { headers: { Accept: "application/json" } });
    if (!response.ok) continue;
    serverMeta = (await response.json()) as AuthorizationServerMetadata;
    break;
  }
  if (!serverMeta || !supportsPublicDcr(serverMeta)) return null;

  const registration = await fetchImpl(serverMeta.registration_endpoint!, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(dynamicClientRegistrationBody(redirectUri)),
  });
  if (!registration.ok) return null;
  const registered = (await registration.json()) as { client_id?: string };
  if (!registered.client_id) return null;

  const pkce = await createPkce();
  const state = randomUrlSafe(16);
  const resource = canonicalResource(mcpUrl, resourceMeta?.resource);
  const scope = selectScopes(challenge.scope, resourceMeta?.scopes_supported);
  return {
    authorizationUrl: authorizationUrl({
      endpoint: serverMeta.authorization_endpoint!,
      clientId: registered.client_id,
      redirectUri,
      challenge: pkce.challenge,
      state,
      resource,
      scope,
    }),
    clientId: registered.client_id,
    verifier: pkce.verifier,
    state,
    tokenEndpoint: serverMeta.token_endpoint!,
    revocationEndpoint: serverMeta.revocation_endpoint,
    userinfoEndpoint: serverMeta.userinfo_endpoint,
    resource,
    redirectUri,
  };
}

export async function finishMcpOauth(prepared: PreparedMcp, code: string, fetchImpl: typeof fetch, now: number): Promise<ConnectorSecret> {
  const response = await fetchImpl(prepared.tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: tokenRequestBody({
      grantType: "authorization_code",
      code,
      verifier: prepared.verifier,
      clientId: prepared.clientId,
      redirectUri: prepared.redirectUri,
      resource: prepared.resource,
    }),
  });
  const payload = (await response.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (!response.ok || !payload.access_token) throw new Error(payload.error || "The authorization server did not return a token.");
  let account = "";
  if (prepared.userinfoEndpoint) account = await accountFromUserinfo(prepared.userinfoEndpoint, payload.access_token, fetchImpl);
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    expiresAt: expiresAtFrom(payload.expires_in, now),
    tier: "mcp",
    clientId: prepared.clientId,
    tokenEndpoint: prepared.tokenEndpoint,
    revocationEndpoint: prepared.revocationEndpoint,
    resource: prepared.resource,
    account,
  };
}

async function accountFromUserinfo(url: string, accessToken: string, fetchImpl: typeof fetch): Promise<string> {
  try {
    const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" } });
    if (!response.ok) return "";
    const body = (await response.json()) as { email?: string; name?: string; preferred_username?: string; login?: string };
    return body.email || body.preferred_username || body.login || body.name || "";
  } catch {
    return "";
  }
}

export async function brokerStatus(provider: string, fetchImpl: typeof fetch): Promise<"ready" | "setup_needed"> {
  const response = await fetchImpl(`${BROKER_ORIGIN}/api/oauth/${provider}/status`, { headers: { Accept: "application/json" } });
  if (!response.ok) return "setup_needed";
  const body = (await response.json()) as { configured?: boolean };
  return body.configured ? "ready" : "setup_needed";
}

export async function connectWithBroker(input: {
  provider: string;
  connector: string;
  deps: OAuthDeps;
}): Promise<ConnectOutcome> {
  const fetchImpl = input.deps.fetchImpl ?? fetch;
  if ((await brokerStatus(input.provider, fetchImpl)) === "setup_needed") return { kind: "setup_needed" };
  const pkce = await createPkce();
  const state = randomUrlSafe(16);
  const port = await input.deps.listen();
  const desktop = `http://127.0.0.1:${port}/callback`;
  const start = new URL(`${BROKER_ORIGIN}/api/oauth/${input.provider}/start`);
  start.searchParams.set("state", state);
  start.searchParams.set("code_challenge", pkce.challenge);
  start.searchParams.set("connector", input.connector);
  start.searchParams.set("desktop_redirect", desktop);
  await input.deps.open(start.toString());
  const back = await input.deps.wait(180_000);
  if (back.error) throw new Error(back.error === "access_denied" ? "Connection cancelled." : "The provider declined the connection.");
  if (back.state !== state) throw new Error("OAuth state did not match. The connection was discarded.");
  const response = await fetchImpl(`${BROKER_ORIGIN}/api/oauth/${input.provider}/redeem`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ code: back.code, code_verifier: pkce.verifier, ticket: back.ticket }),
  });
  const payload = (await response.json()) as { accessToken?: string; refreshToken?: string; expiresIn?: number; account?: string; error?: string };
  if (!response.ok || !payload.accessToken) throw new Error(payload.error || "The login broker did not return a token.");
  const now = input.deps.now?.() ?? Date.now();
  const secret: ConnectorSecret = {
    accessToken: payload.accessToken,
    refreshToken: payload.refreshToken,
    expiresAt: expiresAtFrom(payload.expiresIn, now),
    tier: "broker",
    provider: input.provider,
    connector: input.connector,
    account: payload.account || "",
  };
  return { kind: "connected", secret, account: secret.account || "" };
}

export async function connectMcpServer(mcpUrl: string, deps: OAuthDeps): Promise<ConnectOutcome | null> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const port = await deps.listen();
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const prepared = await prepareMcpOauth(mcpUrl, redirectUri, fetchImpl);
  if (!prepared) return null;
  await deps.open(prepared.authorizationUrl);
  const back = await deps.wait(180_000);
  if (back.error) throw new Error(back.error === "access_denied" ? "Connection cancelled." : "The provider declined the connection.");
  if (back.state !== prepared.state) throw new Error("OAuth state did not match. The connection was discarded.");
  const now = deps.now?.() ?? Date.now();
  const secret = await finishMcpOauth(prepared, back.code, fetchImpl, now);
  return { kind: "connected", secret, account: secret.account || "" };
}

export async function connectServer(server: McpServerConfig, deps: OAuthDeps): Promise<ConnectOutcome> {
  if (server.auth === "mcp" && server.url) {
    const native = await connectMcpServer(server.url, deps);
    if (native) return native;
  }
  const provider = server.brokerProvider;
  if (!provider) throw new Error("This server does not support one-click connect.");
  return connectWithBroker({ provider, connector: brokerConnectorFor(server.preset || server.id), deps });
}

export async function refreshConnectorSecret(secret: ConnectorSecret, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<ConnectorSecret | null> {
  if (!secret.refreshToken || !tokenNeedsRefresh(secret.expiresAt, now)) return secret;
  if (secret.tier === "mcp") {
    if (!secret.tokenEndpoint || !secret.clientId) return null;
    const response = await fetchImpl(secret.tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: tokenRequestBody({
        grantType: "refresh_token",
        refreshToken: secret.refreshToken,
        clientId: secret.clientId,
        resource: secret.resource,
      }),
    });
    const payload = (await response.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
    if (!response.ok || !payload.access_token) return null;
    return {
      ...secret,
      accessToken: payload.access_token,
      refreshToken: payload.refresh_token || secret.refreshToken,
      expiresAt: expiresAtFrom(payload.expires_in, now) ?? secret.expiresAt,
    };
  }
  if (!secret.provider) return null;
  const response = await fetchImpl(`${BROKER_ORIGIN}/api/oauth/${secret.provider}/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ refresh_token: secret.refreshToken }),
  });
  const payload = (await response.json()) as { accessToken?: string; refreshToken?: string; expiresIn?: number };
  if (!response.ok || !payload.accessToken) return null;
  return {
    ...secret,
    accessToken: payload.accessToken,
    refreshToken: payload.refreshToken || secret.refreshToken,
    expiresAt: expiresAtFrom(payload.expiresIn, now) ?? secret.expiresAt,
  };
}

export async function revokeConnectorSecret(secret: ConnectorSecret, fetchImpl: typeof fetch = fetch): Promise<void> {
  if (secret.tier === "broker" && secret.provider) {
    // Send the refresh token too when there is one: for X the broker
    // revokes both, so a disconnect does not leave a live refresh token
    // behind. Other providers ignore the extra field.
    await fetchImpl(`${BROKER_ORIGIN}/api/oauth/${secret.provider}/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: secret.accessToken, refresh_token: secret.refreshToken }),
    }).catch(() => undefined);
    return;
  }
  if (secret.revocationEndpoint) {
    await fetchImpl(secret.revocationEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: secret.accessToken, client_id: secret.clientId ?? "" }),
    }).catch(() => undefined);
  }
}
