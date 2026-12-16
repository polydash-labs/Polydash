import type { NextConfig } from "next";
import { SECURITY_HEADERS } from "./lib/security-headers";

// Public images are unhashed files in public/ (plus the app/icon.png
// metadata route). Next/Vercel serve them with
// `Cache-Control: public, max-age=0, must-revalidate`, so every page
// view revalidates the mascot/wordmark/hero even though they change
// only when a deploy replaces them. A day of freshness plus a week of
// stale-while-revalidate keeps repeat views instant; a replaced image
// still appears within a day (sooner on revalidation). Enumerated by
// name so no API or page route can ever pick this up — HTML and API
// responses keep Next's defaults, and nothing user-specific is cached.
const STATIC_IMAGES = [
  "/mascot.webp",
  "/wordmark.webp",
  "/wordmark-320.webp",
  "/wordmark-640.webp",
  "/hero.webp",
  "/hero-750.webp",
  "/og.webp",
  "/og.png",
  "/icon.png",
  "/favicon.ico",
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      // Baseline security headers on every response (Dec 15 audit:
      // only HSTS was set). See lib/security-headers.ts for why the
      // CSP carries no script/connect allowlist yet.
      { source: "/:path*", headers: [...SECURITY_HEADERS] },
      ...STATIC_IMAGES.map((source) => ({
        source,
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400, stale-while-revalidate=604800",
          },
        ],
      })),
    ];
  },
};

export default nextConfig;
