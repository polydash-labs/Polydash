/** Public connector list. Ids match apps/polyagent-desktop/src/lib/connectors.ts. */
export const CONNECTORS = [
  { id: "polypad", name: "Polypad", detail: "Built in. Public reads on Robinhood Chain need no token." },
  { id: "github", name: "GitHub", detail: "Remote MCP. A personal access token stays in the desktop keychain." },
  { id: "gmail", name: "Gmail", detail: "OAuth token in the keychain. The app does not ship a Google client id." },
  { id: "gdrive", name: "Google Drive", detail: "Remote or local MCP. The access token stays in the keychain." },
  { id: "slack", name: "Slack", detail: "Slack's remote MCP, or a local stdio server. The token stays in the keychain." },
  { id: "notion", name: "Notion", detail: "Notion's remote MCP. The access token stays in the keychain." },
  { id: "x", name: "X", detail: "Bring your X MCP URL. The token stays in the keychain." },
  { id: "vercel", name: "Vercel", detail: "Vercel MCP. An account token stays in the keychain." },
] as const;
