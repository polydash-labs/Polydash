/**
 * Conservative security headers for every polyagent.cloud response.
 *
 * Deliberately NOT a full script/connect CSP: hosted chat loads Privy,
 * Reown/WalletConnect, and OpenAI realtime, and a wrong allowlist would
 * break sign-in or voice in production. The CSP below only carries the
 * directives that cannot break those flows (framing, plugins, base URI,
 * form targets). Tightening script-src/connect-src needs a report-only
 * pass against the live Privy/Reown origins first — do not guess it.
 *
 * Permissions-Policy keeps microphone for voice input (self only) and
 * turns off the sensors/payment surfaces this site never uses.
 */
export const SECURITY_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self' https:",
  },
  {
    key: "Permissions-Policy",
    value:
      "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), payment=(), usb=(), microphone=(self)",
  },
  // Wallet/Privy sign-in opens popups; same-origin-allow-popups keeps
  // those working while isolating this window from cross-origin openers.
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
];
