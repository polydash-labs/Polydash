import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SECURITY_HEADERS } from "./security-headers.ts";

describe("security headers", () => {
  const byKey = new Map(SECURITY_HEADERS.map((h) => [h.key, h.value]));

  it("sets the baseline headers the Dec 15 audit found missing", () => {
    assert.equal(byKey.get("X-Content-Type-Options"), "nosniff");
    assert.equal(byKey.get("Referrer-Policy"), "strict-origin-when-cross-origin");
    assert.equal(byKey.get("X-Frame-Options"), "DENY");
    assert.match(byKey.get("Content-Security-Policy") ?? "", /frame-ancestors 'none'/);
    assert.match(byKey.get("Content-Security-Policy") ?? "", /object-src 'none'/);
    assert.match(byKey.get("Permissions-Policy") ?? "", /camera=\(\)/);
    assert.match(byKey.get("Permissions-Policy") ?? "", /geolocation=\(\)/);
  });

  it("does not break voice input or wallet popups", () => {
    assert.match(byKey.get("Permissions-Policy") ?? "", /microphone=\(self\)/);
    assert.equal(byKey.get("Cross-Origin-Opener-Policy"), "same-origin-allow-popups");
    // No script/connect allowlist until a report-only pass proves the
    // Privy/Reown/OpenAI origins — a guessed one breaks sign-in live.
    assert.doesNotMatch(byKey.get("Content-Security-Policy") ?? "", /script-src|connect-src|default-src/);
  });

  it("has no duplicate header names", () => {
    assert.equal(byKey.size, SECURITY_HEADERS.length);
  });
});
