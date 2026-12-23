/**
 * Truthful connector status for the chat system prompt. Built every
 * turn from the tab's actual per-user connection state + the server's
 * configured flags, so Poly never guesses "not connected" (the
 * 2026-12-23 X bug: no status was injected at all, so the model
 * answered from priors) and never claims a connection that is not
 * live in this tab.
 */
export interface ConnectorStatusEntry {
  provider: string;
  label: string;
  /** Server has an OAuth client configured (env present). null = unknown yet. */
  configured: boolean | null;
  /** This user connected it in this tab/session. */
  connected: boolean;
  account?: string;
  /** Hosted-chat gate (Google only). */
  hostedEnabled?: boolean;
  /** What Poly can do once connected, plain words. */
  capability: string;
}

export const CONNECTOR_CAPABILITIES: Record<string, string> = {
  x: "search recent posts, read your home timeline and mentions, and post only after showing you the exact text and getting your approval (x_search_posts, x_timeline, x_mentions, x_me, x_post)",
  github: "search issues/PRs and identify your account, read-only (github_search, github_me)",
  slack: "search messages, read-only (slack_search_messages)",
  google: "search/read Gmail, list/read Drive, read Calendar, read-only",
  instagram: "nothing yet — Instagram is not set up in Polyagent (needs a Meta app + review)",
};

export function connectorStatusPrompt(entries: ConnectorStatusEntry[]): string {
  const lines = entries.map((e) => {
    if (e.connected)
      return `- ${e.label}: CONNECTED${e.account ? ` as ${e.account}` : ""} in this chat. You can ${e.capability}. Use the tools instead of saying you cannot.`;
    if (e.configured === false || e.hostedEnabled === false)
      return `- ${e.label}: NOT SET UP on the server yet (no OAuth app configured${e.hostedEnabled === false ? " / hosted chat gate off" : ""}). Say so plainly; do not offer a connect button for it.`;
    if (e.configured === null)
      return `- ${e.label}: status still loading — say you are checking, do not claim connected or not.`;
    return `- ${e.label}: NOT connected for this user yet, but connectable right here. When they ask about ${e.label} or want its data, say it is not connected yet and end your reply with the marker [[connect:${e.provider}]] on its own line — the chat turns it into a Connect ${e.label} button (same-tab sign-in, works on mobile). Once connected you can ${e.capability}.`;
  });
  return [
    "Connector status (live, per-user, this chat — this is ground truth; never contradict it or guess):",
    ...lines,
    "When asked 'are you connected to X/GitHub/Google/Slack/Instagram', answer from the lines above only. Connected means use the tools; not connected means offer the connect marker; not set up means say that honestly. Never say you cannot read/post on a connected service, and never post to X without the exact-preview approval flow.",
  ].join("\n");
}

/** Extract connect markers from an assistant reply for button rendering. */
export function parseConnectMarkers(text: string): { clean: string; providers: string[] } {
  const providers: string[] = [];
  const clean = text.replace(/\[\[connect:([a-z]+)\]\]/g, (_m, p: string) => {
    if (!providers.includes(p)) providers.push(p);
    return "";
  }).replace(/\n{3,}/g, "\n\n").trim();
  return { clean, providers };
}
