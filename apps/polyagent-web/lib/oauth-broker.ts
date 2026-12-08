/**
 * OAuth broker for providers that do not offer dynamic client registration.
 * Client secrets stay in the environment. Tokens are returned to the desktop
 * and are not written to a database, cookie, or log.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const BROKER_PROVIDERS = ["github", "google", "slack", "x", "notion", "vercel", "linear", "spotify"] as const;
export type BrokerProvider = (typeof BROKER_PROVIDERS)[number];

export const TICKET_TTL_SECONDS = 600;

/** Scopes requested at authorize time. Google is split by connector. Notion has none. */
export const CONNECTOR_SCOPES: Record<string, readonly string[]> = {
  github: ["read:user", "user:email", "read:org", "repo"],
  gmail: ["openid", "email", "https://www.googleapis.com/auth/gmail.readonly"],
  gdrive: ["openid", "email", "https://www.googleapis.com/auth/drive.readonly"],
  gcal: ["openid", "email", "https://www.googleapis.com/auth/calendar.readonly"],
  slack: [
    "channels:history",
    "channels:read",
    "groups:history",
    "groups:read",
    "im:history",
    "im:read",
    "mpim:history",
    "mpim:read",
    "users:read",
    "users:read.email",
    "files:read",
    "search:read.public",
    "reactions:read",
  ],
  x: ["tweet.read", "users.read", "offline.access"],
  notion: [],
  vercel: ["openid", "email", "offline_access"],
  // Linear has one read scope for everything read-only; there is no
  // finer split. No write scope is ever requested.
  linear: ["read"],
  // Spotify: read-only scopes, plus user-modify-playback-state so the
  // approval-gated play/pause tools can work at all. That scope is only
  // ever used after the user approves a play or pause; the login screen
  // and the Spotify card both say so plainly.
  spotify: [
    "user-read-private",
    "user-read-email",
    "playlist-read-private",
    "playlist-read-collaborative",
    "user-read-playback-state",
    "user-library-read",
    "user-modify-playback-state",
  ],
};

const AUTHORIZE: Record<BrokerProvider, string> = {
  github: "https://github.com/login/oauth/authorize",
  google: "https://accounts.google.com/o/oauth2/v2/auth",
  slack: "https://slack.com/oauth/v2_user/authorize",
  x: "https://x.com/i/oauth2/authorize",
  notion: "https://api.notion.com/v1/oauth/authorize",
  vercel: "https://vercel.com/oauth/authorize",
  linear: "https://linear.app/oauth/authorize",
  spotify: "https://accounts.spotify.com/authorize",
};

const TOKEN: Record<BrokerProvider, string> = {
  github: "https://github.com/login/oauth/access_token",
  google: "https://oauth2.googleapis.com/token",
  slack: "https://slack.com/api/oauth.v2.user.access",
  x: "https://api.x.com/2/oauth2/token",
  notion: "https://api.notion.com/v1/oauth/token",
  vercel: "https://api.vercel.com/login/oauth/token",
  linear: "https://api.linear.app/oauth/token",
  spotify: "https://accounts.spotify.com/api/token",
};

export function isProvider(value: string): value is BrokerProvider {
  return (BROKER_PROVIDERS as readonly string[]).includes(value);
}

export function redirectUri(provider: BrokerProvider): string {
  return `https://polyagent.cloud/api/oauth/${provider}/callback`;
}

export function envNames(provider: BrokerProvider): { id: string; secret: string } {
  const name = provider.toUpperCase();
  return { id: `POLYAGENT_OAUTH_${name}_CLIENT_ID`, secret: `POLYAGENT_OAUTH_${name}_CLIENT_SECRET` };
}

export function credentials(provider: BrokerProvider, env: Record<string, string | undefined>): { id: string; secret: string } | null {
  const names = envNames(provider);
  const id = env[names.id]?.trim() ?? "";
  const secret = env[names.secret]?.trim() ?? "";
  if (!id || !secret) return null;
  return { id, secret };
}

export function connectorFor(provider: BrokerProvider, connector: string | null): string | null {
  if (provider === "google") return connector === "gmail" || connector === "gdrive" || connector === "gcal" ? connector : null;
  if (!connector || connector === provider) return provider;
  return null;
}

export function scopeList(connector: string): readonly string[] {
  return CONNECTOR_SCOPES[connector] ?? [];
}

export function isAllowedDesktopRedirect(value: string): boolean {
  if (value === "polyagent://oauth/callback") return true;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" || url.pathname !== "/callback") return false;
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return false;
  if (url.username || url.password || url.hash) return false;
  const port = Number(url.port);
  return Number.isInteger(port) && port > 0 && port < 65536;
}

interface Ticket {
  p: BrokerProvider;
  s: string;
  c: string;
  n: string;
  e: number;
  r: string;
}

function b64url(bytes: Buffer | string): string {
  const buffer = typeof bytes === "string" ? Buffer.from(bytes) : bytes;
  return buffer.toString("base64url");
}

export function signTicket(ticket: Ticket, secret: string): string {
  const body = b64url(JSON.stringify(ticket));
  const mac = createHmac("sha256", secret).update(body).digest();
  return `${body}.${b64url(mac)}`;
}

export function verifyTicket(token: string, secret: string, nowSeconds: number): Ticket | null {
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const expected = createHmac("sha256", secret).update(body).digest();
  const got = Buffer.from(mac, "base64url");
  if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
  let ticket: Ticket;
  try {
    ticket = JSON.parse(Buffer.from(body, "base64url").toString()) as Ticket;
  } catch {
    return null;
  }
  if (!isProvider(ticket.p) || typeof ticket.s !== "string" || typeof ticket.c !== "string") return null;
  if (typeof ticket.e !== "number" || ticket.e < nowSeconds) return null;
  if (!isAllowedDesktopRedirect(ticket.r)) return null;
  return ticket;
}

export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  return createHash("sha256").update(verifier).digest("base64url") === challenge;
}

export function authorizeRedirect(input: {
  provider: BrokerProvider;
  clientId: string;
  connector: string;
  state: string;
  challenge: string;
}): string {
  const url = new URL(AUTHORIZE[input.provider]);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", redirectUri(input.provider));
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  const scopes = scopeList(input.connector);
  if (input.provider === "slack") {
    if (scopes.length) url.searchParams.set("user_scope", scopes.join(","));
  } else if (input.provider === "notion") {
    url.searchParams.set("owner", "user");
  } else if (scopes.length) {
    url.searchParams.set("scope", scopes.join(" "));
  }
  if (input.provider === "google") {
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("include_granted_scopes", "true");
  }
  return url.toString();
}

function setupHtml(provider: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Setup needed</title></head><body style="margin:0;background:#0a0a0a;color:#fff;font-family:Inter,sans-serif"><main style="max-width:36rem;margin:4rem auto;padding:1rem"><h1>Setup needed</h1><p>Polyagent does not have a ${provider} OAuth client configured yet.</p></main></body></html>`;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

export async function handleStatus(providerName: string, env: Record<string, string | undefined>): Promise<Response> {
  if (!isProvider(providerName)) return json({ error: "Unknown provider." }, 404);
  return json({ provider: providerName, configured: credentials(providerName, env) !== null });
}

export async function handleStart(request: Request, providerName: string, env: Record<string, string | undefined>, nowSeconds = Math.floor(Date.now() / 1000)): Promise<Response> {
  if (!isProvider(providerName)) return json({ error: "Unknown provider." }, 404);
  const creds = credentials(providerName, env);
  const wantsJson = (request.headers.get("accept") ?? "").includes("application/json");
  if (!creds) {
    if (wantsJson) return json({ status: "setup_needed", provider: providerName });
    return new Response(setupHtml(providerName), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
  const url = new URL(request.url);
  const state = url.searchParams.get("state") ?? "";
  const challenge = url.searchParams.get("code_challenge") ?? "";
  const connectorName = connectorFor(providerName, url.searchParams.get("connector"));
  const desktop = url.searchParams.get("desktop_redirect") ?? "";
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(state) || !/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) {
    return json({ error: "Missing PKCE challenge or state." }, 400);
  }
  if (!connectorName) return json({ error: "Unknown connector." }, 400);
  if (!isAllowedDesktopRedirect(desktop)) return json({ error: "Redirect not allowed." }, 400);
  const ticket = signTicket({ p: providerName, s: state, c: challenge, n: connectorName, e: nowSeconds + TICKET_TTL_SECONDS, r: desktop }, creds.secret);
  const location = authorizeRedirect({ provider: providerName, clientId: creds.id, connector: connectorName, state: ticket, challenge });
  return Response.redirect(location, 302);
}

export async function handleCallback(request: Request, providerName: string, env: Record<string, string | undefined>, nowSeconds = Math.floor(Date.now() / 1000)): Promise<Response> {
  if (!isProvider(providerName)) return json({ error: "Unknown provider." }, 404);
  const creds = credentials(providerName, env);
  if (!creds) return new Response(setupHtml(providerName), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
  const url = new URL(request.url);
  const ticketToken = url.searchParams.get("state") ?? "";
  const ticket = verifyTicket(ticketToken, creds.secret, nowSeconds);
  if (!ticket || ticket.p !== providerName) return json({ error: "This login expired. Connect again." }, 400);
  const target = new URL(ticket.r);
  const error = url.searchParams.get("error");
  if (error) {
    target.searchParams.set("error", error === "access_denied" ? "access_denied" : "provider_error");
    target.searchParams.set("state", ticket.s);
    return Response.redirect(target.toString(), 302);
  }
  const code = url.searchParams.get("code") ?? "";
  if (!code) return json({ error: "The provider did not return a code." }, 400);
  target.searchParams.set("code", code);
  target.searchParams.set("state", ticket.s);
  target.searchParams.set("ticket", ticketToken);
  return Response.redirect(target.toString(), 302);
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = (await request.json()) as Record<string, unknown>;
    return body && typeof body === "object" ? body : {};
  } catch {
    return {};
  }
}

export async function exchangeCode(input: {
  provider: BrokerProvider;
  creds: { id: string; secret: string };
  code: string;
  verifier: string;
  fetchImpl: typeof fetch;
}): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number; account?: string }> {
  const redirect = redirectUri(input.provider);
  const headers: Record<string, string> = { Accept: "application/json" };
  let body: string;
  if (input.provider === "notion") {
    headers.Authorization = `Basic ${Buffer.from(`${input.creds.id}:${input.creds.secret}`).toString("base64")}`;
    headers["Content-Type"] = "application/json";
    body = JSON.stringify({ grant_type: "authorization_code", code: input.code, redirect_uri: redirect });
  } else if (input.provider === "x") {
    headers.Authorization = `Basic ${Buffer.from(`${input.creds.id}:${input.creds.secret}`).toString("base64")}`;
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: redirect,
      code_verifier: input.verifier,
      client_id: input.creds.id,
    }).toString();
  } else {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: redirect,
      client_id: input.creds.id,
      client_secret: input.creds.secret,
      code_verifier: input.verifier,
    });
    body = form.toString();
  }
  const response = await input.fetchImpl(TOKEN[input.provider], { method: "POST", headers, body });
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return normalizeToken(input.provider, payload, response.ok);
}

export function normalizeToken(provider: BrokerProvider, payload: Record<string, unknown>, ok: boolean): { accessToken: string; refreshToken?: string; expiresIn?: number; account?: string } {
  if (provider === "slack") {
    const user = (payload.authed_user ?? {}) as { access_token?: string; refresh_token?: string; expires_in?: number; id?: string };
    const team = (payload.team ?? {}) as { name?: string };
    if (payload.ok === false || !user.access_token) throw new Error(typeof payload.error === "string" ? payload.error : "Slack did not return a token.");
    return { accessToken: user.access_token, refreshToken: user.refresh_token, expiresIn: user.expires_in, account: team.name || user.id };
  }
  if (provider === "notion") {
    const token = typeof payload.access_token === "string" ? payload.access_token : "";
    if (!ok || !token) throw new Error(typeof payload.error === "string" ? payload.error : "Notion did not return a token.");
    const owner = payload.owner as { user?: { person?: { email?: string } } } | undefined;
    const workspace = typeof payload.workspace_name === "string" ? payload.workspace_name : "";
    return {
      accessToken: token,
      refreshToken: typeof payload.refresh_token === "string" ? payload.refresh_token : undefined,
      account: owner?.user?.person?.email || workspace,
    };
  }
  const token = typeof payload.access_token === "string" ? payload.access_token : "";
  if (!ok || !token || typeof payload.error === "string") {
    throw new Error(typeof payload.error === "string" ? payload.error : "The provider did not return a token.");
  }
  return {
    accessToken: token,
    refreshToken: typeof payload.refresh_token === "string" ? payload.refresh_token : undefined,
    expiresIn: typeof payload.expires_in === "number" ? payload.expires_in : undefined,
  };
}

async function accountFor(provider: BrokerProvider, accessToken: string, fetchImpl: typeof fetch): Promise<string> {
  try {
    if (provider === "google") {
      const response = await fetchImpl("https://www.googleapis.com/oauth2/v2/userinfo", { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!response.ok) return "";
      const body = (await response.json()) as { email?: string };
      return body.email ?? "";
    }
    if (provider === "github") {
      const response = await fetchImpl("https://api.github.com/user", { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/vnd.github+json", "User-Agent": "Polyagent" } });
      if (!response.ok) return "";
      const body = (await response.json()) as { login?: string };
      return body.login ?? "";
    }
    if (provider === "x") {
      const response = await fetchImpl("https://api.x.com/2/users/me", { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!response.ok) return "";
      const body = (await response.json()) as { data?: { username?: string } };
      return body.data?.username ? `@${body.data.username}` : "";
    }
    if (provider === "vercel") {
      const response = await fetchImpl("https://api.vercel.com/login/oauth/userinfo", { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!response.ok) return "";
      const body = (await response.json()) as { email?: string; preferred_username?: string };
      return body.email || body.preferred_username || "";
    }
    if (provider === "linear") {
      // Linear has no /me endpoint: the viewer query is the identity call.
      const response = await fetchImpl("https://api.linear.app/graphql", {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ query: "query { viewer { name email } }" }),
      });
      if (!response.ok) return "";
      const body = (await response.json()) as { data?: { viewer?: { name?: string; email?: string } } };
      const viewer = body.data?.viewer;
      return viewer?.email || viewer?.name || "";
    }
    if (provider === "spotify") {
      const response = await fetchImpl("https://api.spotify.com/v1/me", { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!response.ok) return "";
      const body = (await response.json()) as { display_name?: string; id?: string; email?: string };
      return body.display_name || body.email || body.id || "";
    }
  } catch {
    return "";
  }
  return "";
}

export async function handleRedeem(request: Request, providerName: string, env: Record<string, string | undefined>, fetchImpl: typeof fetch = fetch, nowSeconds = Math.floor(Date.now() / 1000)): Promise<Response> {
  if (!isProvider(providerName)) return json({ error: "Unknown provider." }, 404);
  const creds = credentials(providerName, env);
  if (!creds) return json({ status: "setup_needed", provider: providerName });
  const body = await readJson(request);
  const code = typeof body.code === "string" ? body.code : "";
  const verifier = typeof body.code_verifier === "string" ? body.code_verifier : "";
  const ticketToken = typeof body.ticket === "string" ? body.ticket : "";
  const ticket = verifyTicket(ticketToken, creds.secret, nowSeconds);
  if (!ticket || ticket.p !== providerName) return json({ error: "This login expired. Connect again." }, 400);
  if (!pkceMatches(verifier, ticket.c)) return json({ error: "PKCE check failed." }, 400);
  if (!code) return json({ error: "Missing authorization code." }, 400);
  try {
    const tokens = await exchangeCode({ provider: providerName, creds, code, verifier, fetchImpl });
    const account = tokens.account || (await accountFor(providerName, tokens.accessToken, fetchImpl));
    return json({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresIn: tokens.expiresIn, account });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Token exchange failed.";
    return json({ error: message.slice(0, 180) }, 400);
  }
}

export async function refreshWithProvider(input: {
  provider: BrokerProvider;
  creds: { id: string; secret: string };
  refreshToken: string;
  fetchImpl: typeof fetch;
}): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number }> {
  const headers: Record<string, string> = { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" };
  const form = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: input.refreshToken,
    client_id: input.creds.id,
    client_secret: input.creds.secret,
  });
  if (input.provider === "x" || input.provider === "notion") {
    headers.Authorization = `Basic ${Buffer.from(`${input.creds.id}:${input.creds.secret}`).toString("base64")}`;
  }
  if (input.provider === "notion") {
    headers["Content-Type"] = "application/json";
    const response = await input.fetchImpl(TOKEN.notion, {
      method: "POST",
      headers,
      body: JSON.stringify({ grant_type: "refresh_token", refresh_token: input.refreshToken }),
    });
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return normalizeToken("notion", payload, response.ok);
  }
  // Slack refreshes against oauth.v2.access, not the initial-exchange
  // oauth.v2.user.access endpoint (the refresh response still carries
  // authed_user, which normalizeToken reads).
  const refreshUrl = input.provider === "slack" ? "https://slack.com/api/oauth.v2.access" : TOKEN[input.provider];
  const response = await input.fetchImpl(refreshUrl, { method: "POST", headers, body: form.toString() });
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return normalizeToken(input.provider, payload, response.ok);
}

export async function handleRefresh(request: Request, providerName: string, env: Record<string, string | undefined>, fetchImpl: typeof fetch = fetch): Promise<Response> {
  if (!isProvider(providerName)) return json({ error: "Unknown provider." }, 404);
  const creds = credentials(providerName, env);
  if (!creds) return json({ status: "setup_needed", provider: providerName });
  const body = await readJson(request);
  const refreshToken = typeof body.refresh_token === "string" ? body.refresh_token : "";
  if (!refreshToken) return json({ error: "Missing refresh token." }, 400);
  try {
    const tokens = await refreshWithProvider({ provider: providerName, creds, refreshToken, fetchImpl });
    return json({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken ?? refreshToken, expiresIn: tokens.expiresIn });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Refresh failed.";
    return json({ error: message.slice(0, 180) }, 400);
  }
}

export async function handleRevoke(request: Request, providerName: string, env: Record<string, string | undefined>, fetchImpl: typeof fetch = fetch): Promise<Response> {
  if (!isProvider(providerName)) return json({ error: "Unknown provider." }, 404);
  const creds = credentials(providerName, env);
  const body = await readJson(request);
  const token = typeof body.token === "string" ? body.token : "";
  if (!creds || !token) return json({ revoked: false });
  try {
    if (providerName === "notion") {
      // Notion exposes POST /v1/oauth/revoke (JSON body, client credentials,
      // Notion-Version header). It answers 200 even for an unknown token, so
      // a 200 here means the request was accepted, not that the token lived.
      const response = await fetchImpl("https://api.notion.com/v1/oauth/revoke", {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${creds.id}:${creds.secret}`).toString("base64")}`,
          "Content-Type": "application/json",
          "Notion-Version": "2022-06-28",
        },
        body: JSON.stringify({ client_id: creds.id, client_secret: creds.secret, token }),
      });
      return json({ revoked: response.ok });
    }
    if (providerName === "github") {
      await fetchImpl(`https://api.github.com/applications/${creds.id}/token`, {
        method: "DELETE",
        headers: {
          Authorization: `Basic ${Buffer.from(`${creds.id}:${creds.secret}`).toString("base64")}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "User-Agent": "Polyagent",
        },
        body: JSON.stringify({ access_token: token }),
      });
    } else if (providerName === "google") {
      await fetchImpl("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token }),
      });
    } else if (providerName === "slack") {
      await fetchImpl("https://slack.com/api/auth.revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token }),
      });
    } else if (providerName === "x") {
      // X revokes one token per call, and revoking the access token leaves
      // the refresh token alive (RFC 7009 asymmetry: killing the refresh
      // token kills its access tokens, not the other way round). Revoke
      // both, so a disconnect really disconnects.
      const refreshToken = typeof body.refresh_token === "string" ? body.refresh_token : "";
      const toRevoke: Array<[string, string]> = [[token, "access_token"]];
      if (refreshToken) toRevoke.push([refreshToken, "refresh_token"]);
      const results = await Promise.all(
        toRevoke.map(([value, hint]) =>
          fetchImpl("https://api.x.com/2/oauth2/revoke", {
            method: "POST",
            headers: {
              Authorization: `Basic ${Buffer.from(`${creds.id}:${creds.secret}`).toString("base64")}`,
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body: new URLSearchParams({ token: value, token_type_hint: hint }),
          }),
        ),
      );
      return json({ revoked: results.every((response) => response.ok) });
    } else if (providerName === "vercel") {
      await fetchImpl("https://api.vercel.com/login/oauth/token/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token, client_id: creds.id, client_secret: creds.secret }),
      });
    } else if (providerName === "linear" || providerName === "spotify") {
      // Neither Linear nor Spotify offers a token-revocation endpoint,
      // so there is nothing server-side to revoke. Say so honestly:
      // the desktop deletes its keychain copy either way, and the
      // user removes Polyagent in the provider's settings to kill the
      // live token. Do not claim a revoke that did not happen.
      return json({ revoked: false });
    }
    return json({ revoked: true });
  } catch {
    return json({ revoked: false });
  }
}
