import { randomBytes } from "node:crypto";
import type { AccountStore, CipherRow } from "./account-store";

export const CODE_TTL_MS = 15 * 60 * 1000;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_BLOBS = 100;
export const MAX_CIPHERTEXT = 400_000;
/** At most this many per-conflict resolutions in one cleanup call. */
export const MAX_CONFLICT_RESOLUTIONS = 100;
/** Stale-clean age window: 0 disables the age rule, 365 days is the cap. */
export const MAX_STALE_MS = 365 * 24 * 60 * 60 * 1000;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const COLLECTIONS = new Set(["conversations", "messages", "memories", "projects", "project_files", "tasks", "secrets"]);

type Env = Record<string, string | undefined>;

export function cors(response: Response): Response {
  const headers = new Headers(response.headers);
  // No access-control-allow-origin here: middleware.ts grants it per
  // request from the allowlist in lib/cors.ts (never `*` on
  // authenticated routes).
  headers.set("access-control-allow-headers", "authorization, content-type");
  headers.set("access-control-allow-methods", "GET, POST, DELETE, OPTIONS");
  return new Response(response.body, { status: response.status, headers });
}

export function emptyCors(): Response {
  return cors(new Response(null, { status: 204 }));
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return null;
  return email;
}

function token(): string {
  return randomBytes(32).toString("base64url");
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function code(): string {
  const bytes = randomBytes(8);
  let raw = "";
  for (const byte of bytes) raw += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

function normalizeCode(value: unknown): string {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function jsonError(message: string, status: number): Response {
  return json({ error: message }, status);
}

/** A store failure (e.g. no DATABASE_URL in production) is a 503, never a
 *  silent fall back to memory. Callers wrap getAccountStore() with this. */
export function storeUnavailable(error: unknown): Response {
  return jsonError(
    error instanceof Error ? error.message : "Account storage is not configured.",
    503,
  );
}

function devDelivery(env: Env): boolean {
  // The dev code is returned ONLY outside production AND with the flag set.
  // In production the code is never returned, flag or not — deliverCode
  // falls through to the "not configured" error instead.
  return env.POLYAGENT_AUTH_DEV === "1" && env.NODE_ENV !== "production";
}

/**
 * Send one plain-text email through Resend — the same provider and
 * sender the magic-link codes use (deliverCode below). Throws a plain
 * Error when delivery is not configured or the provider rejects the
 * message; the caller decides whether that failure matters. Only ever
 * called with the account's own verified email address as `to`.
 */
export async function sendEmail(
  env: Env,
  message: { to: string; subject: string; text: string },
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  if (!env.RESEND_API_KEY || !env.POLYAGENT_EMAIL_FROM) {
    throw new Error("Emailed codes are not available yet. Sign in with email or a crypto wallet at polyagent.cloud/desktop-signin to get a code.");
  }
  const response = await fetchImpl("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: env.POLYAGENT_EMAIL_FROM,
      to: message.to,
      subject: message.subject,
      text: message.text,
    }),
  });
  if (!response.ok) throw new Error("The email provider rejected the message.");
}

async function deliverCode(env: Env, email: string, plainCode: string): Promise<"email" | "dev"> {
  if (env.RESEND_API_KEY && env.POLYAGENT_EMAIL_FROM) {
    await sendEmail(env, {
      to: email,
      subject: "Your Polyagent sign-in code",
      text: `Your Polyagent code is ${plainCode}. It expires in 15 minutes. If you did not ask for this, ignore this email.`,
    });
    return "email";
  }
  if (devDelivery(env)) return "dev";
  throw new Error("Emailed codes are not available yet. Sign in with email or a crypto wallet at polyagent.cloud/desktop-signin to get a code.");
}

async function ensureUser(store: AccountStore, email: string, now: number) {
  const existing = await store.getUserByEmail(email);
  if (existing) return existing;
  const user = { id: token(), email, syncSalt: randomBytes(16).toString("base64"), createdAt: now };
  await store.putUser(user);
  return (await store.getUserByEmail(email)) ?? user;
}

async function issueSessionForUser(store: AccountStore, user: { id: string; email: string | null; syncSalt: string }, now: number) {
  const sessionToken = token();
  await store.putSession({ hash: await sha256Hex(sessionToken), userId: user.id, expiresAt: now + SESSION_TTL_MS });
  return { sessionToken, email: user.email, userId: user.id, syncSalt: user.syncSalt };
}

export { issueSessionForUser as createSession };

export async function requestMagicLink(store: AccountStore, env: Env, request: Request, now = Date.now()): Promise<Response> {
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  if (!email) return json({ error: "Enter a valid email address." }, 400);
  // DB-backed rate limit (5 codes/hour/email) — survives serverless restarts,
  // unlike the old per-process Map.
  if (!(await store.recordCodeRequest(email, now))) return json({ error: "Too many sign-in codes for that email. Try again later." }, 429);
  const plain = code();
  await store.putCode({ hash: await sha256Hex(normalizeCode(plain)), email, expiresAt: now + CODE_TTL_MS });
  try {
    const delivery = await deliverCode(env, email, plain);
    return json(delivery === "dev" ? { ok: true, delivery, devCode: plain } : { ok: true, delivery });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : "Could not send the code." }, 503);
  }
}

/** Desktop sign-in code for an already signed-in web session (Privy).
 * Email delivery (Resend) is not provisioned in production, so the
 * desktop app cannot rely on an emailed code: the user signs in on the
 * web, gets this one-time code, and types it into the desktop app.
 * Same code store, TTL, and verify path as the emailed code. */
export async function issueDesktopCode(store: AccountStore, request: Request, now = Date.now()): Promise<Response> {
  const session = await bearerSession(store, request, now);
  if (!session) return json({ error: "Sign in on the web first, then get a desktop code." }, 401);
  // Wallet-only accounts have no email: tie the code to the user id.
  const identifier = session.email ?? `user:${session.userId}`;
  if (!(await store.recordCodeRequest(identifier, now))) return json({ error: "Too many sign-in codes. Try again later." }, 429);
  const plain = code();
  await store.putCode({ hash: await sha256Hex(normalizeCode(plain)), email: identifier, expiresAt: now + CODE_TTL_MS });
  return json({ ok: true, email: identifier, code: plain, expiresInMinutes: 15 });
}

export async function verifyCode(store: AccountStore, request: Request, now = Date.now()): Promise<Response> {
  const body = await readJson(request);
  const rawIdentifier = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const email = normalizeEmail(body.email);
  const identifier = email ?? (rawIdentifier.startsWith("user:") ? rawIdentifier : null);
  const plain = normalizeCode(body.code);
  if (!identifier || plain.length < 8) return json({ error: "Enter the email and the code." }, 400);
  const found = await store.takeCode(await sha256Hex(plain), now);
  if (!found || found.email !== identifier) return json({ error: "That code is wrong or expired." }, 401);
  if (identifier.startsWith("user:")) {
    const user = await store.getUserById(identifier.slice(5));
    if (!user) return json({ error: "That code is wrong or expired." }, 401);
    const issued = await issueSessionForUser(store, user, now);
    return json({ ok: true, ...issued, email: issued.email ?? identifier });
  }
  return json({ ok: true, ...(await issueSessionForUser(store, await ensureUser(store, identifier, now), now)) });
}

export async function bearerSession(store: AccountStore, request: Request, now = Date.now()) {
  const header = request.headers.get("authorization") ?? "";
  const tokenValue = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!tokenValue) return null;
  return store.getSession(await sha256Hex(tokenValue), now);
}

export async function readSession(store: AccountStore, request: Request, now = Date.now()): Promise<Response> {
  const session = await bearerSession(store, request, now);
  if (!session) return json({ error: "Sign in again." }, 401);
  return json({ ok: true, email: session.email, userId: session.userId, syncSalt: session.syncSalt });
}

export async function deleteSession(store: AccountStore, request: Request): Promise<Response> {
  const header = request.headers.get("authorization") ?? "";
  const tokenValue = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (tokenValue) await store.deleteSession(await sha256Hex(tokenValue));
  return json({ ok: true });
}

export async function pushBlobs(store: AccountStore, request: Request, now = Date.now()): Promise<Response> {
  const session = await bearerSession(store, request, now);
  if (!session) return json({ error: "Sign in again." }, 401);
  const body = await readJson(request);
  const blobs = Array.isArray(body.blobs) ? body.blobs : null;
  if (!blobs || blobs.length > MAX_BLOBS) return json({ error: "Send at most 100 records." }, 400);
  let stored = 0;
  // Conflict metadata for versions this batch lost (see resolveBlobWrite
  // in account-store.ts): the newer version won, the older copy is kept
  // on the server and comes back on pull — it is not deleted. The
  // ciphertext itself is never echoed here; the client already holds
  // its own copy, and the displaced server version arrives via pull.
  const conflicts: Array<{ collection: string; id: string; updatedAt: number; supersededByUpdatedAt: number }> = [];
  for (const blob of blobs) {
    const row = parseBlob(blob);
    if (!row) return json({ error: "A record was not a ciphertext blob." }, 400);
    const result = await store.putBlob(session.userId, row, now);
    if (result.conflict) conflicts.push(result.conflict);
    stored += 1;
  }
  return json({ ok: true, stored, conflicts });
}

export async function pullBlobs(store: AccountStore, request: Request, now = Date.now()): Promise<Response> {
  const session = await bearerSession(store, request, now);
  if (!session) return json({ error: "Sign in again." }, 401);
  const since = Number(new URL(request.url).searchParams.get("since") ?? "0");
  if (!Number.isFinite(since) || since < 0) return json({ error: "since must be a time." }, 400);
  const blobs = await store.listBlobs(session.userId, since);
  // Losing versions from past writes, encrypted as the client sent them.
  // The client decrypts them with its own sync passphrase; the server
  // never sees plaintext.
  const conflicts = await store.listConflicts(session.userId);
  return json({ ok: true, blobs, conflicts });
}

export async function deleteSyncedSecrets(store: AccountStore, request: Request, now = Date.now()): Promise<Response> {
  const session = await bearerSession(store, request, now);
  if (!session) return json({ error: "Sign in again." }, 401);
  await store.deleteCollection(session.userId, "secrets");
  return json({ ok: true });
}

export interface ConflictResolution {
  collection: string;
  id: string;
  updatedAt: number;
  action: "keep-live" | "restore";
}

function parseResolution(value: unknown): ConflictResolution | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  const collection = typeof item.collection === "string" ? item.collection : "";
  const id = typeof item.id === "string" ? item.id : "";
  const updatedAt = Number(item.updatedAt);
  const action = item.action;
  if (!COLLECTIONS.has(collection)) return null;
  if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(id)) return null;
  if (!Number.isFinite(updatedAt) || updatedAt < 0) return null;
  if (action !== "keep-live" && action !== "restore") return null;
  return { collection, id, updatedAt, action };
}

/**
 * Resolve or stale-clean kept sync conflicts (POST
 * /api/sync/conflicts/cleanup). The server keeps losing versions
 * instead of discarding them (see resolveBlobWrite), so this is the
 * owner's explicit way to clear them:
 *
 * - resolutions: per-conflict choices. "keep-live" discards the losing
 *   version (the live blob stands); "restore" promotes the losing
 *   version to live — the displaced live version is itself kept as a
 *   conflict row, so a restore never silently drops a version either.
 * - staleOlderThanMs: also delete conflicts that are stale — recorded
 *   before now - staleOlderThanMs (0 disables the age rule), or
 *   superseded, where the live row has since moved past the version
 *   that beat them. The live blob is never touched by a stale clean.
 *
 * The request names ciphertext rows only (collection/id/updatedAt);
 * the server never decrypts, and the response carries no ciphertext.
 */
export async function cleanupConflicts(store: AccountStore, request: Request, now = Date.now()): Promise<Response> {
  const session = await bearerSession(store, request, now);
  if (!session) return json({ error: "Sign in again." }, 401);
  const body = await readJson(request);
  const rawResolutions = Array.isArray(body.resolutions) ? body.resolutions : null;
  const staleOlderThanMs = body.staleOlderThanMs === undefined ? null : Number(body.staleOlderThanMs);
  if (rawResolutions === null && staleOlderThanMs === null) {
    return json({ error: "Send resolutions or staleOlderThanMs." }, 400);
  }
  if (rawResolutions !== null && rawResolutions.length > MAX_CONFLICT_RESOLUTIONS) {
    return json({ error: "Send at most 100 resolutions." }, 400);
  }
  if (staleOlderThanMs !== null && (!Number.isFinite(staleOlderThanMs) || staleOlderThanMs < 0 || staleOlderThanMs > MAX_STALE_MS)) {
    return json({ error: "staleOlderThanMs must be between 0 and 365 days." }, 400);
  }
  const resolutions: ConflictResolution[] = [];
  if (rawResolutions !== null) {
    for (const raw of rawResolutions) {
      const parsed = parseResolution(raw);
      if (!parsed) return json({ error: "A resolution was not a kept conflict (collection, id, updatedAt, keep-live or restore)." }, 400);
      resolutions.push(parsed);
    }
  }
  let keptLive = 0;
  let restored = 0;
  const notFound: Array<{ collection: string; id: string; updatedAt: number }> = [];
  for (const resolution of resolutions) {
    const done = resolution.action === "keep-live"
      ? await store.deleteConflict(session.userId, resolution.collection, resolution.id, resolution.updatedAt)
      : await store.restoreConflict(session.userId, resolution.collection, resolution.id, resolution.updatedAt, now);
    if (done) {
      if (resolution.action === "keep-live") keptLive += 1;
      else restored += 1;
    } else {
      notFound.push({ collection: resolution.collection, id: resolution.id, updatedAt: resolution.updatedAt });
    }
  }
  const staleRemoved = staleOlderThanMs === null ? 0 : await store.cleanupStaleConflicts(session.userId, staleOlderThanMs, now);
  return json({ ok: true, keptLive, restored, staleRemoved, notFound });
}

/**
 * Desktop loopback return for GitHub sign-in. The desktop app passes its
 * 127.0.0.1 callback and its own state; both are bound into the OAuth
 * state whose hash is stored, so the callback can only redirect to the
 * exact loopback listener that started the flow — tampering with the
 * state invalidates the stored hash.
 */
function desktopReturn(request: Request): { port: number; state: string } | null {
  const incoming = new URL(request.url);
  const redirect = incoming.searchParams.get("desktop_redirect") ?? "";
  const state = incoming.searchParams.get("desktop_state") ?? "";
  const match = /^http:\/\/127\.0\.0\.1:(\d{2,5})\/callback$/.exec(redirect);
  if (!match || !/^[A-Za-z0-9_-]{8,64}$/.test(state)) return null;
  const port = Number(match[1]);
  if (port < 1024 || port > 65535) return null;
  return { port, state };
}

export async function githubStart(store: AccountStore, env: Env, request: Request, now = Date.now()): Promise<Response> {
  const id = env.POLYAGENT_ACCOUNT_GITHUB_CLIENT_ID;
  const secret = env.POLYAGENT_ACCOUNT_GITHUB_CLIENT_SECRET;
  if (!id || !secret) {
    // No account GitHub OAuth app is configured in production and no
    // UI links here; answer like the connector broker does for an
    // unconfigured provider (plain setup-needed page for browsers,
    // status JSON for API callers) instead of a 503 naming env vars.
    const wantsJson = (request.headers.get("accept") ?? "").includes("application/json");
    if (wantsJson) {
      return json({ status: "setup_needed", provider: "github", error: "GitHub account sign-in is not set up yet. Sign in with a crypto wallet or email instead." });
    }
    return html("GitHub account sign-in is not set up yet. Sign in with a crypto wallet or email instead — see polyagent.cloud/chat.");
  }
  const desktop = desktopReturn(request);
  const state = desktop ? `${token()}.${desktop.port}.${desktop.state}` : token();
  await store.putOauthState({ hash: await sha256Hex(state), expiresAt: now + 10 * 60 * 1000 });
  const redirectUri = new URL("/api/account/oauth/github/callback", publicOrigin(env, request)).toString();
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", id);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", "user:email");
  url.searchParams.set("state", state);
  return Response.redirect(url, 302);
}

export async function githubCallback(store: AccountStore, env: Env, request: Request, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<Response> {
  const id = env.POLYAGENT_ACCOUNT_GITHUB_CLIENT_ID;
  const secret = env.POLYAGENT_ACCOUNT_GITHUB_CLIENT_SECRET;
  if (!id || !secret) return html("GitHub account sign-in is not set up yet. Sign in with a crypto wallet or email instead — see polyagent.cloud/chat.");
  const incoming = new URL(request.url);
  const codeValue = incoming.searchParams.get("code") ?? "";
  const state = incoming.searchParams.get("state") ?? "";
  if (!codeValue || !state || !(await store.takeOauthState(await sha256Hex(state), now))) return html("That GitHub sign-in expired. Start again from Polyagent.", 400);
  const redirectUri = new URL("/api/account/oauth/github/callback", publicOrigin(env, request)).toString();
  const exchanged = await fetchImpl("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ client_id: id, client_secret: secret, code: codeValue, redirect_uri: redirectUri }),
  });
  const tokenBody = await exchanged.json().catch(() => ({})) as { access_token?: string };
  if (!exchanged.ok || !tokenBody.access_token) return html("GitHub did not return an account.", 502);
  const emails = await fetchImpl("https://api.github.com/user/emails", {
    headers: { authorization: `Bearer ${tokenBody.access_token}`, accept: "application/vnd.github+json", "user-agent": "polyagent" },
  });
  const list = await emails.json().catch(() => []) as Array<{ email?: string; primary?: boolean; verified?: boolean }>;
  const primary = list.find((item) => item.primary && item.verified) ?? list.find((item) => item.verified);
  const email = normalizeEmail(primary?.email);
  if (!email) return html("GitHub did not share a verified email.", 400);
  const plain = code();
  await store.putCode({ hash: await sha256Hex(normalizeCode(plain)), email, expiresAt: now + CODE_TTL_MS });
  const parts = state.split(".");
  if (parts.length === 3 && /^\d{2,5}$/.test(parts[1]) && /^[A-Za-z0-9_-]{8,64}$/.test(parts[2])) {
    const back = new URL(`http://127.0.0.1:${parts[1]}/callback`);
    back.searchParams.set("code", plain);
    back.searchParams.set("email", email);
    back.searchParams.set("state", parts[2]);
    return Response.redirect(back, 302);
  }
  return html(`Signed in as ${escapeHtml(email)}. Enter this code in Polyagent: ${escapeHtml(plain)}`);
}

function publicOrigin(env: Env, request: Request): string {
  if (env.POLYAGENT_PUBLIC_ORIGIN) return env.POLYAGENT_PUBLIC_ORIGIN;
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const proto = request.headers.get("x-forwarded-proto") ?? "https";
  return host ? `${proto}://${host}` : "https://polyagent.cloud";
}

function parseBlob(value: unknown): CipherRow | null {
  if (!value || typeof value !== "object") return null;
  const blob = value as Record<string, unknown>;
  const collection = typeof blob.collection === "string" ? blob.collection : "";
  const id = typeof blob.id === "string" ? blob.id : "";
  const nonce = typeof blob.nonce === "string" ? blob.nonce : "";
  const ciphertext = typeof blob.ciphertext === "string" ? blob.ciphertext : "";
  const updatedAt = Number(blob.updatedAt);
  if (!COLLECTIONS.has(collection)) return null;
  if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(id)) return null;
  if (nonce.length < 8 || nonce.length > 200 || ciphertext.length < 8 || ciphertext.length > MAX_CIPHERTEXT) return null;
  if (!Number.isFinite(updatedAt) || updatedAt < 0) return null;
  return { collection, id, nonce, ciphertext, updatedAt };
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? body as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}

function html(message: string, status = 200): Response {
  return new Response(`<!doctype html><html><body><p>${message}</p></body></html>`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}
