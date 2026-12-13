/** Public connector list. Ids match apps/polyagent-desktop/src/lib/connectors.ts. */
export type ConnectorConnect =
  | { kind: "builtin"; href: string; label: string }
  | { kind: "broker"; provider: string }
  | { kind: "token" };

export interface Connector {
  id: string;
  name: string;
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
 * service happens in the Polyagent desktop app (Mac/Windows) — there is
 * no phone app and the web cannot finish an OAuth flow on its own — so
 * every panel links there instead of dead-ending at a sentence. The
 * built-in connector links to hosted chat, which does work on the phone.
 */
export function connectCta(item: Connector): { label: string; href: string } {
  if (item.connect.kind === "builtin") return { label: item.connect.label, href: item.connect.href };
  return { label: "Get the desktop app", href: "/#download" };
}

export const CONNECTORS: Connector[] = [
  { id: "polypad", name: "Polypad", detail: "Built in. Public reads on Robinhood Chain need no token.", connect: { kind: "builtin", href: "/chat", label: "Use Polypad tools in hosted chat" } },
  { id: "github", name: "GitHub", detail: "Connect opens GitHub. The token stays in the desktop keychain. It asks for full repository access (the repo scope, including private repos) — you approve that on GitHub.", connect: { kind: "broker", provider: "github" } },
  { id: "gmail", name: "Gmail", detail: "Connect opens Google and requests read-only Gmail.", connect: { kind: "broker", provider: "google" } },
  { id: "gdrive", name: "Google Drive", detail: "Connect opens Google and requests read-only Drive.", connect: { kind: "broker", provider: "google" } },
  { id: "gcal", name: "Google Calendar", detail: "Connect opens Google and requests read-only Calendar — the same Google sign-in as Gmail and Drive.", connect: { kind: "broker", provider: "google" } },
  { id: "slack", name: "Slack", detail: "Connect opens Slack. Read scopes only.", connect: { kind: "broker", provider: "slack" } },
  { id: "notion", name: "Notion", detail: "Connect uses Notion's hosted MCP login.", nativeFirst: true, connect: { kind: "broker", provider: "notion" } },
  { id: "x", name: "X", detail: "Connect opens X. Read scopes plus offline access.", connect: { kind: "broker", provider: "x" } },
  { id: "vercel", name: "Vercel", detail: "Connect uses Vercel's hosted MCP login.", nativeFirst: true, connect: { kind: "broker", provider: "vercel" } },
  { id: "telegram", name: "Telegram", detail: "First create your own free bot — about 2 minutes in @BotFather on Telegram — then paste its bot token in the desktop app. Read-only, except sending a message, which always asks you first.", connect: { kind: "token" } },
  { id: "discord", name: "Discord", detail: "First create your own free bot — about 2 minutes in the Discord developer portal — then paste its bot token in the desktop app. Read-only, except sending a message, which always asks you first.", connect: { kind: "token" } },
  { id: "linear", name: "Linear", detail: "Not set up yet. When it is ready, Connect will open Linear. Read scope only — the model can list and search issues and projects.", connect: { kind: "broker", provider: "linear" } },
  { id: "spotify", name: "Spotify", detail: "Not set up yet. When it is ready, Connect will open Spotify. Read scopes, plus playback control so play and pause can work — both always ask you first.", connect: { kind: "broker", provider: "spotify" } },
];
