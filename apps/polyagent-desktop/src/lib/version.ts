/**
 * The real app version, from package.json via the __APP_VERSION__ Vite
 * define (see vite.config.ts). Never hardcode a version string anywhere
 * else: the sidebar footer, Settings About, and the MCP clientInfo
 * versions all read this one constant.
 */
declare const __APP_VERSION__: string | undefined;

export const APP_VERSION: string =
  typeof __APP_VERSION__ === "string" && __APP_VERSION__ ? __APP_VERSION__ : "0.0.0";
