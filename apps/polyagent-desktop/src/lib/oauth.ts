/**
 * MCP authorization (OAuth 2.1 + RFC 9728 + RFC 8414 + RFC 7591) and PKCE S256.
 * This module does not perform network I/O and never stores a token.
 */
import type { ConnectorAuth } from "./mcp";

export const OAUTH_ORIGIN = "https://polyagent.cloud";

export const BROKER_PROVIDERS = ["github", "google", "slack", "x", "notion", "vercel"] as const;
export type BrokerProvider = (typeof BROKER_PROVIDERS)[number];

export interface ConnectorSecret {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  tier: "mcp" | "broker";
  provider?: string;
  connector?: string;
  clientId?: string;
  tokenEndpoint?: string;
  revocationEndpoint?: string;
  resource?: string;
  account?: string;
}

export interface ProtectedResourceMetadata {
  resource?: string;
  authorization_servers?: string[];
  scopes_supported?: string[];
}

export interface AuthorizationServerMetadata {
  issuer?: string;
  authorization_endpoint?: string;
  token_endpoint?: string;
  registration_endpoint?: string;
  revocation_endpoint?: string;
  userinfo_endpoint?: string;
  scopes_supported?: string[];
  code_challenge_methods_supported?: string[];
  token_endpoint_auth_methods_supported?: string[];
  response_types_supported?: string[];
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return base64UrlEncode(new Uint8Array(digest));
}

/** RFC 7636 S256. The verifier is not the challenge. */
export async function codeChallengeS256(verifier: string): Promise<string> {
  return sha256Base64Url(verifier);
}

export function randomUrlSafe(bytes = 32): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return base64UrlEncode(buffer);
}

export async function createPkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomUrlSafe(32);
  return { verifier, challenge: await codeChallengeS256(verifier) };
}

export function parseWwwAuthenticate(header: string | null): { resourceMetadata?: string; scope?: string } {
  if (!header) return {};
  const resource = /resource_metadata="([^"]+)"/.exec(header);
  const scope = /(?:^|[,\s])scope="([^"]+)"/.exec(header);
  return {
    resourceMetadata: resource?.[1],
    scope: scope?.[1],
  };
}

/** Header URL first, otherwise RFC 9728 well-known paths for this MCP URL. */
export function resourceMetadataUrls(mcpUrl: string, headerUrl?: string): string[] {
  if (headerUrl) return [headerUrl];
  const url = new URL(mcpUrl);
  const path = url.pathname.replace(/\/$/, "");
  const urls: string[] = [];
  if (path && path !== "/") urls.push(`${url.origin}/.well-known/oauth-protected-resource${path}`);
  urls.push(`${url.origin}/.well-known/oauth-protected-resource`);
  return urls;
}

/** RFC 8414 discovery order, including path-inserted issuers. */
export function authorizationServerMetadataUrls(issuer: string): string[] {
  const url = new URL(issuer);
  const path = url.pathname.replace(/\/$/, "");
  if (path && path !== "/") {
    return [
      `${url.origin}/.well-known/oauth-authorization-server${path}`,
      `${url.origin}/.well-known/openid-configuration${path}`,
      `${url.origin}${path}/.well-known/openid-configuration`,
    ];
  }
  return [
    `${url.origin}/.well-known/oauth-authorization-server`,
    `${url.origin}/.well-known/openid-configuration`,
  ];
}

export function canonicalResource(mcpUrl: string, advertised?: string): string {
  const value = (advertised || mcpUrl).trim();
  const url = new URL(value);
  url.hash = "";
  url.username = "";
  url.password = "";
  return url.toString();
}

/**
 * Challenge scope wins, capped to the protected-resource scope list when
 * one is advertised — a server must not widen access beyond what its own
 * resource metadata declares (Linear challenges `read write` while its
 * resource advertises only `read`; we stay read-only). If capping would
 * leave nothing, fall back to the advertised list.
 */
export function selectScopes(challenge: string | undefined, supported: string[] | undefined): string {
  const advertised = (supported ?? []).filter(Boolean);
  if (challenge?.trim()) {
    const requested = challenge.trim().split(/\s+/);
    if (advertised.length === 0) return requested.join(" ");
    const capped = requested.filter((scope) => advertised.includes(scope));
    return (capped.length > 0 ? capped : advertised).join(" ");
  }
  return advertised.join(" ");
}

export function supportsPublicDcr(metadata: AuthorizationServerMetadata): boolean {
  if (!metadata.registration_endpoint || !metadata.authorization_endpoint || !metadata.token_endpoint) return false;
  const methods = metadata.token_endpoint_auth_methods_supported;
  if (!methods || methods.length === 0) return true;
  return methods.includes("none");
}

export function dynamicClientRegistrationBody(redirectUri: string): Record<string, unknown> {
  return {
    client_name: "Poly",
    redirect_uris: [redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    application_type: "native",
  };
}

export function authorizationUrl(input: {
  endpoint: string;
  clientId: string;
  redirectUri: string;
  challenge: string;
  state: string;
  resource: string;
  scope?: string;
  extra?: Record<string, string>;
}): string {
  const url = new URL(input.endpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("code_challenge", input.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", input.state);
  url.searchParams.set("resource", input.resource);
  if (input.scope) url.searchParams.set("scope", input.scope);
  for (const [key, value] of Object.entries(input.extra ?? {})) url.searchParams.set(key, value);
  return url.toString();
}

export function tokenRequestBody(input: {
  grantType: "authorization_code" | "refresh_token";
  code?: string;
  refreshToken?: string;
  verifier?: string;
  clientId?: string;
  redirectUri?: string;
  resource?: string;
}): URLSearchParams {
  const body = new URLSearchParams();
  body.set("grant_type", input.grantType);
  if (input.grantType === "authorization_code") {
    body.set("code", input.code ?? "");
    body.set("code_verifier", input.verifier ?? "");
    body.set("redirect_uri", input.redirectUri ?? "");
  } else {
    body.set("refresh_token", input.refreshToken ?? "");
  }
  if (input.clientId) body.set("client_id", input.clientId);
  if (input.resource) body.set("resource", input.resource);
  return body;
}

export function tokenNeedsRefresh(expiresAt: number | undefined, now: number): boolean {
  if (!expiresAt) return false;
  return now >= expiresAt - 60_000;
}

export function expiresAtFrom(expiresIn: number | undefined, now: number): number | undefined {
  if (!expiresIn || expiresIn <= 0) return undefined;
  return now + expiresIn * 1000;
}

export function parseConnectorSecret(raw: string | null): ConnectorSecret | null {
  if (!raw?.trim()) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{")) return { accessToken: trimmed, tier: "broker" };
  try {
    const data = JSON.parse(trimmed) as Partial<ConnectorSecret>;
    if (typeof data.accessToken !== "string" || !data.accessToken) return null;
    return {
      accessToken: data.accessToken,
      refreshToken: typeof data.refreshToken === "string" ? data.refreshToken : undefined,
      expiresAt: typeof data.expiresAt === "number" ? data.expiresAt : undefined,
      tier: data.tier === "mcp" ? "mcp" : "broker",
      provider: data.provider,
      connector: data.connector,
      clientId: data.clientId,
      tokenEndpoint: data.tokenEndpoint,
      revocationEndpoint: data.revocationEndpoint,
      resource: data.resource,
      account: data.account,
    };
  } catch {
    return null;
  }
}

export function secretNeedsAuth(auth: ConnectorAuth | undefined): boolean {
  return auth === "bearer" || auth === "apikey" || auth === "oauth" || auth === "mcp" || auth === "broker";
}

export function brokerRedirectUri(provider: BrokerProvider): string {
  return `${OAUTH_ORIGIN}/api/oauth/${provider}/callback`;
}

export function isBrokerProvider(value: string): value is BrokerProvider {
  return (BROKER_PROVIDERS as readonly string[]).includes(value);
}
