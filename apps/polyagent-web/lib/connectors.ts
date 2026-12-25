/** Public connector list. Ids match apps/polyagent-desktop/src/lib/connectors.ts. */
export type ConnectorConnect =
  | { kind: "builtin"; href: string; label: string }
  | { kind: "broker"; provider: string }
  | { kind: "token" };

export type ConnectorGroup = "featured" | "google" | "work" | "social";

export const CONNECTOR_GROUPS: { id: ConnectorGroup; title: string }[] = [
  { id: "featured", title: "Built in" },
  { id: "google", title: "Google" },
  { id: "work", title: "Work" },
  { id: "social", title: "Social & music" },
];

export interface Connector {
  id: string;
  name: string;
  /** One plain line under the name on the card. */
  tagline: string;
  group: ConnectorGroup;
  /** Plain-language access list shown in the connect sheet. Mirrors the
      real scopes in lib/oauth-broker.ts (CONNECTOR_SCOPES) — keep in sync. */
  access: string[];
  detail: string;
  /**
   * True when the desktop signs in through the service's own MCP login
   * (dynamic client registration) first and the broker is only the
   * fallback. The broker's configured state then says nothing about
   * whether this connector works, so the card must not report it as
   * "Not set up yet" just because the broker has no client for it.
   */
  nativeFirst?: boolean;
  /** How this connector is connected. "broker" goes through the OAuth broker on
      polyagent.cloud, which the desktop app starts with a PKCE ticket — the web
      page cannot start that flow on its own, so the card shows the status and
      the desktop step instead of a sign-in button that would fail. */
  connect: ConnectorConnect;
}

/**
 * The one tap that works from the panel, on any device. Connecting a
 * service happens in the Poly desktop app (Mac/Windows) — there is
 * no phone app and the web cannot finish an OAuth flow on its own — so
 * every panel links there instead of dead-ending at a sentence. The
 * built-in connector links to hosted chat, which does work on the phone.
 */
export function connectCta(item: Connector): { label: string; href: string } {
  if (item.connect.kind === "builtin") return { label: item.connect.label, href: item.connect.href };
  return { label: "Get the desktop app", href: "/#download" };
}

/** Single source of truth for connector status copy everywhere. */
export const CONNECTOR_TRUTH_SUMMARY =
  "X, GitHub, Slack, and Google (Gmail, Drive, Calendar — read-only) connect in hosted/mobile chat. Telegram and Discord use your own bot token. Notion, Vercel, and Linear sign in through the desktop app with each service's own login (Linear read-only; first sign-in not yet proven end to end). Spotify is not set up yet and does not work today.";

export function connectorStatusLabel(item: Connector): string {
  if (item.id === "spotify") return "Not set up yet";
  if (item.nativeFirst) return "Desktop sign-in";
  if (item.connect.kind === "token") return "Your bot token";
  if (item.connect.kind === "builtin") return "Built in";
  return "Connects in chat";
}

export const CONNECTORS: Connector[] = [
  { id: "polypad", name: "Polypad", tagline: "Crypto tools on Robinhood Chain — no sign-in needed.", group: "featured", access: ["Public on-chain reads — prices, pools, funds", "No token, no account, nothing to approve"], detail: "Built in. Public reads on Robinhood Chain need no token.", connect: { kind: "builtin", href: "/chat", label: "Use Polypad tools in hosted chat" } },
  { id: "github", name: "GitHub", tagline: "Repos, issues, and pull requests.", group: "work", access: ["Full repository access, including private repos (the repo scope)", "Your profile, email, and organizations (read-only)", "You approve this on GitHub — nothing is granted silently"], detail: "Connect opens GitHub. The token stays in the desktop keychain. It asks for full repository access (the repo scope, including private repos) — you approve that on GitHub.", connect: { kind: "broker", provider: "github" } },
  { id: "gmail", name: "Gmail", tagline: "Search and read your email.", group: "google", access: ["Read-only Gmail — search and read, never send or delete", "Your Google email address", "One Google sign-in also covers Drive and Calendar"], detail: "Connect opens Google and requests read-only Gmail.", connect: { kind: "broker", provider: "google" } },
  { id: "gdrive", name: "Google Drive", tagline: "Find and read your files.", group: "google", access: ["Read-only Drive — list and read files, never change them", "Your Google email address", "One Google sign-in also covers Gmail and Calendar"], detail: "Connect opens Google and requests read-only Drive.", connect: { kind: "broker", provider: "google" } },
  { id: "gcal", name: "Google Calendar", tagline: "See what is on your schedule.", group: "google", access: ["Read-only Calendar — see events, never add or change them", "Your Google email address", "One Google sign-in also covers Gmail and Drive"], detail: "Connect opens Google and requests read-only Calendar — the same Google sign-in as Gmail and Drive.", connect: { kind: "broker", provider: "google" } },
  { id: "slack", name: "Slack", tagline: "Search channels and messages.", group: "work", access: ["Read channels, direct messages, files, and search", "See workspace members and their emails", "Read scopes only — no posting as you"], detail: "Connect opens Slack. Read scopes only.", connect: { kind: "broker", provider: "slack" } },
  { id: "notion", name: "Notion", tagline: "Pages and notes from your workspace.", group: "work", access: ["Signs in with Notion’s own login, in the desktop app", "You pick which pages it can see, in Notion", "Not tested end to end yet — it may not work first try"], detail: "Connect uses Notion's hosted MCP login.", nativeFirst: true, connect: { kind: "broker", provider: "notion" } },
  { id: "x", name: "X", tagline: "Read posts and profiles.", group: "social", access: ["Read posts, profiles, your timeline and mentions", "Post only after you approve the exact text in chat", "Offline access, so it stays signed in"], detail: "Connect opens X. Read + write scopes plus offline access; posting always asks first with the exact preview.", connect: { kind: "broker", provider: "x" } },
  { id: "vercel", name: "Vercel", tagline: "Projects and deployments.", group: "work", access: ["Signs in with Vercel’s own login, in the desktop app", "Your Vercel email address", "Not tested end to end yet — it may not work first try"], detail: "Connect uses Vercel's hosted MCP login.", nativeFirst: true, connect: { kind: "broker", provider: "vercel" } },
  { id: "telegram", name: "Telegram", tagline: "Messages through your own bot.", group: "social", access: ["You create your own free bot first (about 2 minutes in @BotFather)", "Read-only, except sending a message — that always asks you first", "The bot token stays in your OS keychain, never sent to polyagent.cloud"], detail: "First create your own free bot — about 2 minutes in @BotFather on Telegram — then paste its bot token in the desktop app. Read-only, except sending a message, which always asks you first.", connect: { kind: "token" } },
  { id: "discord", name: "Discord", tagline: "Servers and channels through your own bot.", group: "social", access: ["You create your own free bot first (about 2 minutes in the Discord developer portal)", "Read-only, except sending a message — that always asks you first", "The bot token stays in your OS keychain, never sent to polyagent.cloud"], detail: "First create your own free bot — about 2 minutes in the Discord developer portal — then paste its bot token in the desktop app. Read-only, except sending a message, which always asks you first.", connect: { kind: "token" } },
  { id: "linear", name: "Linear", tagline: "Issues and projects.", group: "work", access: ["Read scope only — list and search issues and projects", "No write access is ever requested", "Not tested end to end yet — it may not work first try"], detail: "Connect uses Linear's hosted MCP login in the desktop app, read-only.", nativeFirst: true, connect: { kind: "broker", provider: "linear" } },
  { id: "spotify", name: "Spotify", tagline: "Playlists, library, and playback.", group: "social", access: ["Read your playlists, library, and what is playing", "Play and pause — both always ask you first"], detail: "Not set up yet — its sign-in app still needs to be created, so it does not work today. When it is ready, Connect will open Spotify. Read scopes, plus playback control so play and pause can work — both always ask you first.", connect: { kind: "broker", provider: "spotify" } },
];
