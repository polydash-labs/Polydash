import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// sql.js (local memory DB) calls WebAssembly.instantiate at startup.
// Without 'wasm-unsafe-eval' in script-src, WebView2 (Windows) throws
// CompileError and the app shows a blank error screen (seen Dec 14, 2026).
const root = path.dirname(fileURLToPath(import.meta.url));
const conf = JSON.parse(
  readFileSync(path.join(root, "../../src-tauri/tauri.conf.json"), "utf-8"),
) as { version: string; app: { security: { csp: string } } };
const pkg = JSON.parse(readFileSync(path.join(root, "../../package.json"), "utf-8")) as {
  version: string;
};

describe("tauri CSP", () => {
  it("allows WebAssembly compilation for sql.js", () => {
    expect(conf.app.security.csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
  });

  it("keeps desktop version in sync with package.json", () => {
    expect(conf.version).toBe(pkg.version);
  });
});
