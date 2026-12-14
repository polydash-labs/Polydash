import { NextResponse, type NextRequest } from "next/server";
import { corsAllowOrigin } from "./lib/cors";

/**
 * Applies the CORS allowlist (lib/cors.ts) to every API response,
 * including the routes' own OPTIONS preflight handlers. Route handlers
 * keep setting allow-headers/allow-methods via cors() in lib/account.ts;
 * the allow-origin grant is decided here, where the request Origin is
 * visible, instead of `*` at 100+ call sites.
 */
export function middleware(request: NextRequest): NextResponse {
  const response = NextResponse.next();
  const allowOrigin = corsAllowOrigin(
    request.nextUrl.pathname,
    request.headers.get("origin"),
  );
  if (allowOrigin) {
    response.headers.set("access-control-allow-origin", allowOrigin);
    response.headers.append("vary", "Origin");
  }
  return response;
}

export const config = {
  matcher: "/api/:path*",
};
