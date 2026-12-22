/**
 * Google sign-in for hosted web chat (/chat) — client side only.
 *
 * How it works: the page starts the OAuth broker flow with
 * connector=google (one grant, all three read-only scopes: Gmail,
 * Drive, Calendar) and a web_redirect back to /chat instead of the
 * desktop. Google returns to the broker callback, the broker sends
 * the page back to /chat with the code, and the page redeems it
 * (POST /api/oauth/google/redeem) with the PKCE verifier it kept
 * across the redirect. The tokens then live ONLY in this tab's
 * memory (React state in chat-client.tsx). They are never written
 * to localStorage, a cookie, or the server — close or reload the
 * tab and they are gone; reconnecting is one click.
 *
 * That memory-only rule is the whole posture: the desktop keeps
 * tokens in the OS keychain, the web keeps them nowhere. The
 * access token lasts about an hour; the refresh token (kept in
 * memory too) buys a fresh one through POST /api/oauth/google/
 * refresh while the tab is open. Disconnect revokes the refresh
 * token at Google and drops both from memory.
 *
 * No secret ever appears here: the broker holds the OAuth client
 * secret on the server, and the redeem/refresh calls never carry
 * it. Never log a token — the helpers below return errors, not
 * token material.
 *
 * This module is client-safe: no node imports, no server code. It
 * is only used while the hosted-Google flag is on (see
 * hostedGoogleEnabled in lib/google-tools.ts).
 */

/** A Google connection held in tab memory: tokens + the account label. */
export interface GoogleConnection {
  accessToken: string;
  refreshToken?: string;
  account?: string;
}

/** The Google connector for hosted chat: one grant, all three read-only scopes. */
export const GOOGLE_HOSTED_CONNECTOR = "google";

/** sessionStorage key for the PKCE verifier, kept across the Google redirect. */
export const GOOGLE_PKCE_KEY = "polyagent:google:pkce";

interface PkceState {
  state: string;
  verifier: string;
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomString(length: number): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return base64Url(bytes).slice(0, length);
}

/** A fresh PKCE pair: verifier (kept) + S256 challenge (sent to Google). */
export async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomString(64);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

/** Random `state` for the broker start call (8-128 URL-safe chars). */
export function createOAuthState(): string {
  return randomString(32);
}

/**
 * The broker start URL for a web sign-in. web_redirect must be this
 * origin's /chat page — the broker only accepts a same-host /chat
 * redirect (see isAllowedWebRedirect in lib/oauth-broker.ts), so a
 * forged redirect to another site cannot come back with the code.
 */
export function buildGoogleStartUrl(origin: string, state: string, challenge: string): string {
  const url = new URL("/api/oauth/google/start", origin);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("connector", GOOGLE_HOSTED_CONNECTOR);
  url.searchParams.set("web_redirect", `${origin}/chat`);
  return url.toString();
}

function storage(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

/** Keep the PKCE verifier across the redirect to Google and back. The
 *  verifier alone is useless: redeeming also needs the broker ticket
 *  and the code, both of which only arrive on the /chat return. */
export function savePkceState(state: PkceState): void {
  try {
    storage()?.setItem(GOOGLE_PKCE_KEY, JSON.stringify(state));
  } catch {
    // Storage unavailable: the return trip cannot complete, and the
    // user gets a plain message instead of a silent failure.
  }
}

export function readPkceState(): PkceState | null {
  try {
    const raw = storage()?.getItem(GOOGLE_PKCE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PkceState;
    if (typeof parsed.state !== "string" || typeof parsed.verifier !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearPkceState(): void {
  try {
    storage()?.removeItem(GOOGLE_PKCE_KEY);
  } catch {
    // Nothing to clean up.
  }
}

/** Code/state/ticket from the broker's return to /chat, or null when
 *  this is an ordinary page load with no OAuth return in the URL. */
export function parseGoogleCallbackParams(search: string): { code: string; state: string; ticket: string } | null {
  const params = new URLSearchParams(search.startsWith("?") ? search : `?${search}`);
  const code = params.get("code") ?? "";
  const state = params.get("state") ?? "";
  const ticket = params.get("ticket") ?? "";
  if (!code || !state || !ticket) return null;
  return { code, state, ticket };
}

async function postJson<T>(url: string, body: Record<string, unknown>): Promise<{ ok: boolean; body: T & { error?: string } }> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const parsed = (await response.json().catch(() => ({}))) as T & { error?: string };
  return { ok: response.ok, body: parsed };
}

/**
 * Exchange the broker's code for tokens. The verifier must match the
 * challenge from the start call; a mismatch is a plain 400, never a
 * token. Returns the connection (access token, refresh token when
 * Google issued one, account email) or a plain-language error.
 */
export async function redeemGoogleCode(input: {
  code: string;
  verifier: string;
  ticket: string;
}): Promise<{ connection: GoogleConnection } | { error: string }> {
  try {
    const { ok, body } = await postJson<{
      accessToken?: string;
      refreshToken?: string;
      account?: string;
    }>("/api/oauth/google/redeem", {
      code: input.code,
      code_verifier: input.verifier,
      ticket: input.ticket,
    });
    if (!ok || typeof body.accessToken !== "string" || !body.accessToken) {
      return { error: body.error ?? "Google did not return a token. Connect again." };
    }
    return {
      connection: {
        accessToken: body.accessToken,
        ...(typeof body.refreshToken === "string" && body.refreshToken ? { refreshToken: body.refreshToken } : {}),
        ...(typeof body.account === "string" && body.account ? { account: body.account } : {}),
      },
    };
  } catch {
    return { error: "Could not reach the server. Check your connection and connect again." };
  }
}

/**
 * Buy a fresh access token with the in-memory refresh token. Google
 * usually returns no new refresh token; the caller keeps the old one
 * then (the broker does the same). Returns the new access token or a
 * plain-language error — never the token material in the error.
 */
export async function refreshGoogleToken(
  refreshToken: string,
): Promise<{ accessToken: string; refreshToken?: string } | { error: string }> {
  try {
    const { ok, body } = await postJson<{ accessToken?: string; refreshToken?: string }>(
      "/api/oauth/google/refresh",
      { refresh_token: refreshToken },
    );
    if (!ok || typeof body.accessToken !== "string" || !body.accessToken) {
      return { error: body.error ?? "Google refused the refresh. Connect again." };
    }
    return {
      accessToken: body.accessToken,
      ...(typeof body.refreshToken === "string" && body.refreshToken ? { refreshToken: body.refreshToken } : {}),
    };
  } catch {
    return { error: "Could not reach the server. Check your connection and try again." };
  }
}

/**
 * Revoke the refresh token at Google so a disconnect really
 * disconnects (revoking the refresh token kills its access tokens
 * too). Best-effort: a failed revoke still drops the local copy —
 * the caller clears state either way and never blocks on this.
 */
export async function revokeGoogleToken(token: string): Promise<void> {
  try {
    await postJson("/api/oauth/google/revoke", { token });
  } catch {
    // Disconnect proceeds regardless.
  }
}
