/**
 * Hosted web connector sign-in (mobile Poly) — client side only.
 * Full-page redirect OAuth (no popups, which mobile browsers block):
 * start -> provider -> broker callback -> /chat?code&state&ticket ->
 * redeem with PKCE verifier kept in sessionStorage. Tokens live only
 * in tab memory, never localStorage/cookie/server.
 */
import { createOAuthState, createPkcePair } from "./google-connect.ts";

export const WEB_PROVIDERS = ["x", "github", "slack", "google", "notion", "vercel", "linear", "spotify"] as const;
export type WebProvider = (typeof WEB_PROVIDERS)[number];
export const WEB_PROVIDER_LABELS: Record<WebProvider, string> = {
  x: "X", github: "GitHub", slack: "Slack", google: "Google",
  notion: "Notion", vercel: "Vercel", linear: "Linear", spotify: "Spotify",
};
export interface WebConnection { accessToken: string; refreshToken?: string; account?: string }
const KEY = "poly:web-connect:pkce";

export function buildWebStartUrl(origin: string, provider: WebProvider, state: string, challenge: string): string {
  const url = new URL(`/api/oauth/${provider}/start`, origin);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("connector", provider);
  url.searchParams.set("web_redirect", `${origin}/chat`);
  return url.toString();
}

export async function startWebConnect(provider: WebProvider): Promise<void> {
  const { verifier, challenge } = await createPkcePair();
  const state = createOAuthState();
  try { localStorage.setItem(KEY, JSON.stringify({ provider, state, verifier, at: Date.now() })); } catch {}
  window.location.href = buildWebStartUrl(window.location.origin, provider, state, challenge);
}

export function readWebPkce(): { provider: WebProvider; state: string; verifier: string } | null {
  try {
    const raw = localStorage.getItem(KEY) ?? sessionStorage.getItem(KEY);
    if (!raw) return null;
    const p = JSON.parse(raw);
    if (!(WEB_PROVIDERS as readonly string[]).includes(p.provider)) return null;
    if (typeof p.at === "number" && Date.now() - p.at > 15 * 60 * 1000) return null;
    return p;
  } catch { return null; }
}
export function clearWebPkce(): void { try { localStorage.removeItem(KEY); sessionStorage.removeItem(KEY); } catch {} }

async function postJson(url: string, body: Record<string, unknown>) {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const parsed = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, body: parsed };
}

export async function redeemWebCode(provider: WebProvider, code: string, verifier: string, ticket: string): Promise<{ connection: WebConnection } | { error: string }> {
  try {
    const { ok, body } = await postJson(`/api/oauth/${provider}/redeem`, { code, code_verifier: verifier, ticket });
    if (!ok || typeof body.accessToken !== "string" || !body.accessToken)
      return { error: typeof body.error === "string" ? body.error : `${WEB_PROVIDER_LABELS[provider]} did not return a token. Connect again.` };
    return { connection: { accessToken: body.accessToken,
      ...(typeof body.refreshToken === "string" && body.refreshToken ? { refreshToken: body.refreshToken } : {}),
      ...(typeof body.account === "string" && body.account ? { account: body.account } : {}) } };
  } catch { return { error: "Could not reach the server. Check your connection and connect again." }; }
}

export async function revokeWebToken(provider: WebProvider, conn: WebConnection): Promise<void> {
  try { await postJson(`/api/oauth/${provider}/revoke`, { token: conn.accessToken, refresh_token: conn.refreshToken ?? "" }); } catch {}
}
