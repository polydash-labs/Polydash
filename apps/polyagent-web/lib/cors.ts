/**
 * CORS origin allowlist for /api/* (enforced in middleware.ts).
 *
 * The API is bearer-token authenticated, but `access-control-allow-origin: *`
 * still lets any website drive the API from a visitor's browser once it
 * holds a token, and it misstates the trust boundary. Only Polyagent's own
 * clients get cross-origin access:
 *
 * - the web app itself (polyagent.cloud + www),
 * - the Tauri desktop webview (tauri://localhost on macOS/Linux,
 *   http://tauri.localhost on Windows),
 * - the Expo mobile app (exp:// in Expo Go, polyagent:// in builds —
 *   native fetch is not CORS-bound, but Expo web/dev sends these origins),
 * - localhost / 127.0.0.1 on any port for local development.
 *
 * A browser cannot forge an Origin header, so the app schemes above are
 * safe to allow. Requests with no Origin (curl, Vercel Cron, server to
 * server) are unaffected: CORS only governs browsers.
 *
 * One route stays public: GET /api/credits/models is read-only public
 * config (model names + prices), so it keeps `*`.
 */

const ALLOWED_ORIGINS = new Set([
  "https://polyagent.cloud",
  "https://www.polyagent.cloud",
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
]);

const PUBLIC_PATHS = new Set(["/api/credits/models"]);

export function isAllowedOrigin(origin: string | null): boolean {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol === "exp:" || url.protocol === "polyagent:") return true;
  if (
    (url.protocol === "http:" || url.protocol === "https:") &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  ) {
    return true;
  }
  return false;
}

/**
 * The `access-control-allow-origin` value for a request, or null when the
 * response must carry no CORS grant (unknown origin: the browser blocks
 * the read; the request itself is still processed, as with any CORS
 * denial — authentication is what protects the data).
 */
export function corsAllowOrigin(pathname: string, origin: string | null): string | null {
  if (PUBLIC_PATHS.has(pathname)) return "*";
  return isAllowedOrigin(origin) ? origin : null;
}
