import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const root = path.dirname(fileURLToPath(import.meta.url));
/** Single source of the app version: package.json. Surfaced to the app as __APP_VERSION__. */
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf-8")) as { version: string };

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  resolve: {
    alias: {
      "node:crypto": path.join(root, "src/shims/node-crypto.ts"),
    },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: "127.0.0.1",
  },
  envPrefix: ["VITE_"],
  build: {
    target: "es2022",
    sourcemap: false,
  },
  assetsInclude: ["**/*.wasm"],
});
