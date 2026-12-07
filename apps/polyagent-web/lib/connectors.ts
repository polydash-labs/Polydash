/** Public connector list. Ids match apps/polyagent-desktop/src/lib/connectors.ts. */
export const CONNECTORS = [
  { id: "polypad", name: "Polypad", detail: "Built in. Public reads on Robinhood Chain need no token." },
  { id: "github", name: "GitHub", detail: "Connect opens GitHub. The token stays in the desktop keychain. It asks for full repository access (the repo scope, including private repos) — you approve that on GitHub." },
  { id: "gmail", name: "Gmail", detail: "Connect opens Google and requests read-only Gmail." },
  { id: "gdrive", name: "Google Drive", detail: "Connect opens Google and requests read-only Drive." },
  { id: "slack", name: "Slack", detail: "Connect opens Slack. Read scopes only." },
  { id: "notion", name: "Notion", detail: "Connect uses Notion's hosted MCP login." },
  { id: "x", name: "X", detail: "Connect opens X. Read scopes plus offline access." },
  { id: "vercel", name: "Vercel", detail: "Connect uses Vercel's hosted MCP login." },
] as const;
