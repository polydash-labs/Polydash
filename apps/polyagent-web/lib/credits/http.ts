/** Shared helpers for the credits API routes. */
import type { AccountStore } from "../account-store.ts";
import { bearerSession } from "../account.ts";
import { isAdmin } from "./constants.ts";

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function requireSession(store: AccountStore, request: Request, now = Date.now()) {
  const session = await bearerSession(store, request, now);
  if (!session) return { session: null, error: json({ error: "Sign in again." }, 401) };
  return { session, error: null };
}

export async function requireAdmin(
  store: AccountStore,
  env: Record<string, string | undefined>,
  request: Request,
  now = Date.now(),
) {
  const { session, error } = await requireSession(store, request, now);
  if (error || !session) return { session: null, error: error ?? json({ error: "Sign in again." }, 401) };
  if (!isAdmin(env, session.email)) return { session: null, error: json({ error: "Not found." }, 404) };
  return { session, error: null };
}
