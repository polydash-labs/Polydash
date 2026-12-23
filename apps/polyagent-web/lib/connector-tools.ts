/**
 * Read-only hosted connector tools. Token supplied per request by the
 * tab that holds it in memory; never stored/logged server-side.
 * POST /api/connectors/tools {provider, tool, args} + Bearer token.
 */
export interface ConnectorToolDef { name: string; description: string; inputSchema: Record<string, unknown>; readOnlyHint: boolean; provider: string }
const str = (description: string) => ({ type: "string", description });
export const CONNECTOR_TOOL_DEFS: ConnectorToolDef[] = [
  { provider: "x", name: "x_search_posts", description: "Search recent posts on X (read-only).", inputSchema: { type: "object", properties: { query: str("Search query") }, required: ["query"] }, readOnlyHint: true },
  { provider: "x", name: "x_me", description: "Who the connected X account is.", inputSchema: { type: "object", properties: {} }, readOnlyHint: true },
  { provider: "x", name: "x_timeline", description: "Read the connected account's home timeline (read-only).", inputSchema: { type: "object", properties: {} }, readOnlyHint: true },
  { provider: "x", name: "x_mentions", description: "Read recent mentions of the connected X account (read-only).", inputSchema: { type: "object", properties: {} }, readOnlyHint: true },
  { provider: "x", name: "x_post", description: "Post to X. ONLY call after showing the user the exact text and getting their approval; the chat shows an exact-preview approval dialog before anything posts.", inputSchema: { type: "object", properties: { text: str("Exact post text, max 280 chars") }, required: ["text"] }, readOnlyHint: false },
  { provider: "github", name: "github_search", description: "Search GitHub issues and pull requests (read-only).", inputSchema: { type: "object", properties: { query: str("GitHub search query") }, required: ["query"] }, readOnlyHint: true },
  { provider: "github", name: "github_me", description: "Who the connected GitHub account is.", inputSchema: { type: "object", properties: {} }, readOnlyHint: true },
  { provider: "slack", name: "slack_search_messages", description: "Search Slack messages (read-only).", inputSchema: { type: "object", properties: { query: str("Search query") }, required: ["query"] }, readOnlyHint: true },
  { provider: "telegram", name: "telegram_recent_messages", description: "Recent messages your Telegram bot has received (read-only).", inputSchema: { type: "object", properties: {} }, readOnlyHint: true },
  { provider: "discord", name: "discord_list_servers", description: "Servers your Discord bot is in (read-only).", inputSchema: { type: "object", properties: {} }, readOnlyHint: true },
];
export function connectorToolProvider(name: string): string | null {
  return CONNECTOR_TOOL_DEFS.find((t) => t.name === name)?.provider ?? null;
}

async function getJson(url: string, headers: Record<string, string>, fetchImpl: typeof fetch) {
  const res = await fetchImpl(url, { headers });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof body.detail === "string" ? body.detail : typeof body.message === "string" ? body.message : `Request failed (${res.status}).`);
  return body;
}

export async function executeConnectorTool(provider: string, tool: string, args: Record<string, unknown>, token: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const q = typeof args.query === "string" ? args.query.slice(0, 200) : "";
  const bearer = { Authorization: `Bearer ${token}` };
  if (provider === "x" && tool === "x_me") return JSON.stringify(await getJson("https://api.x.com/2/users/me", bearer, fetchImpl));
  if (provider === "x" && tool === "x_search_posts") {
    if (!q) return "Give me a search query.";
    return JSON.stringify(await getJson(`https://api.x.com/2/tweets/search/recent?max_results=10&tweet.fields=created_at,author_id&query=${encodeURIComponent(q)}`, bearer, fetchImpl)).slice(0, 12000);
  }
  if (provider === "x" && (tool === "x_timeline" || tool === "x_mentions")) {
    const me = await getJson("https://api.x.com/2/users/me", bearer, fetchImpl) as { data?: { id?: string } };
    const id = me.data?.id; if (!id) throw new Error("Could not identify the connected X account.");
    const path = tool === "x_timeline" ? `users/${id}/timelines/reverse_chronological` : `users/${id}/mentions`;
    return JSON.stringify(await getJson(`https://api.x.com/2/${path}?max_results=10&tweet.fields=created_at,author_id`, bearer, fetchImpl)).slice(0, 12000);
  }
  if (provider === "x" && tool === "x_post") {
    const text = typeof args.text === "string" ? args.text.trim() : "";
    if (!text || text.length > 280) throw new Error("Post text must be 1-280 characters.");
    const res = await fetchImpl("https://api.x.com/2/tweets", { method: "POST", headers: { ...bearer, "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(typeof body.detail === "string" ? body.detail : `X post failed (${res.status}). The connected grant may predate tweet.write — reconnect X.`);
    return JSON.stringify(body);
  }
  if (provider === "github" && tool === "github_me") return JSON.stringify(await getJson("https://api.github.com/user", { ...bearer, Accept: "application/vnd.github+json", "User-Agent": "Poly" }, fetchImpl)).slice(0, 4000);
  if (provider === "github" && tool === "github_search") {
    if (!q) return "Give me a search query.";
    const body = await getJson(`https://api.github.com/search/issues?per_page=10&q=${encodeURIComponent(q)}`, { ...bearer, Accept: "application/vnd.github+json", "User-Agent": "Poly" }, fetchImpl);
    const items = Array.isArray(body.items) ? body.items.map((i: Record<string, unknown>) => ({ title: i.title, url: i.html_url, state: i.state })) : [];
    return JSON.stringify(items);
  }
  if (provider === "slack" && tool === "slack_search_messages") {
    if (!q) return "Give me a search query.";
    const body = await getJson(`https://slack.com/api/search.messages?count=10&query=${encodeURIComponent(q)}`, bearer, fetchImpl);
    if (body.ok === false) throw new Error(typeof body.error === "string" ? body.error : "Slack search failed.");
    return JSON.stringify(body).slice(0, 12000);
  }
  if (provider === "telegram" && tool === "telegram_recent_messages") {
    const body = await getJson(`https://api.telegram.org/bot${token}/getUpdates?limit=10`, {}, fetchImpl);
    return JSON.stringify(body).slice(0, 12000);
  }
  if (provider === "discord" && tool === "discord_list_servers") {
    const body = await getJson("https://discord.com/api/v10/users/@me/guilds", { Authorization: `Bot ${token}` }, fetchImpl);
    return JSON.stringify(body).slice(0, 8000);
  }
  throw new Error(`Unknown connector tool ${tool}.`);
}
