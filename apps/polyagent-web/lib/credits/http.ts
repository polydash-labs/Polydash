/** Shared helpers for the credits API routes. */
import { timingSafeEqual } from "node:crypto";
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

/**
 * Vercel Cron authorization for the watcher (and any other cron route).
 * Vercel sends `Authorization: Bearer <CRON_SECRET>` for cron calls.
 * Accepts a dedicated watch secret, Vercel's generated CRON_SECRET, or
 * the routines cron secret (POLYAGENT_ROUTINES_CRON_SECRET) — the last
 * is the only cron secret set in Vercel today, and the routines route
 * documents it as the value set to Vercel's generated one. False
 * when no secret is configured at all: cron endpoints never run
 * unauthenticated.
 */
export function cronAuthorized(
  env: Record<string, string | undefined>,
  request: Request,
): boolean {
  const expected =
    env.POLYAGENT_CREDITS_WATCH_SECRET ?? env.CRON_SECRET ?? env.POLYAGENT_ROUTINES_CRON_SECRET ?? "";
  if (!expected) return false;
  const header = Buffer.from(request.headers.get("authorization") ?? "");
  const wanted = Buffer.from(`Bearer ${expected}`);
  return header.length === wanted.length && timingSafeEqual(header, wanted);
}
