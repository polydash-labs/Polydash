import { ConnectorCards } from "@/components/connector-cards";
import { CONNECTORS } from "@/lib/connectors";
import { credentials, isProvider } from "@/lib/oauth-broker";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata(
  "Connectors · Polyagent",
  "MCP connectors in the Polyagent desktop app: GitHub, Gmail, Google Drive, Google Calendar, Slack, Notion, X, Vercel, Telegram, Discord, Linear, Spotify, and Polypad.",
  "/connectors",
);

// The cards server-render each connector's configured boolean from the
// environment (no user data — the same boolean the status API returns).
// Without revalidation that snapshot is frozen at deploy time, so a
// connector whose OAuth app is added later would keep rendering
// "Not set up yet" until the next deploy. ISR refreshes it within
// 5 minutes while the page stays a cache HIT.
export const revalidate = 300;

export default function ConnectorsPage() {
  // Server-render each card's real status (same check the status API
  // runs; only the boolean leaves the server) so the HTML never shows
  // "Checking…" — the client still refreshes from the API on load.
  const initialStatus: Record<string, "configured" | "not-set-up"> = {};
  for (const item of CONNECTORS) {
    if (item.nativeFirst || item.connect.kind !== "broker") continue;
    const provider = item.connect.provider;
    if (isProvider(provider)) {
      initialStatus[provider] = credentials(provider, process.env) !== null ? "configured" : "not-set-up";
    }
  }
  return (
    <main className="prose">
      <h1>Connectors</h1>
      <p>
        The desktop app talks to these services through MCP, the same client it already uses for Polypad. You add a server, connect it, and turn individual tools on or off. Access tokens are stored in the operating system keychain. They are not in the download and they are not written into the notes database.
      </p>
      <p>GitHub, Google, Slack, and X sign in through polyagent.cloud, which holds the sign-in app for each one. Linear and Spotify are not set up yet — their sign-in apps still need to be created, so they do not work today. Google sign-in is set up for the desktop app, but Google tools in hosted chat are not turned on yet. Notion and Vercel sign in from the desktop app using their own login; we have not tested that sign-in end to end yet, so treat it as unproven. Telegram and Discord are different: you first create your own free bot (about 2 minutes — in @BotFather for Telegram, or the Discord developer portal for Discord), then paste its token in the desktop app. The token goes straight to the OS keychain — it is never sent to polyagent.cloud.</p>
      <p>Tap a card to see whether it is ready and how to connect it.</p>
      <ConnectorCards initialStatus={initialStatus} />
      <p>Custom remote URLs and local stdio commands are allowed too. A server with no installer is still configured on your machine; nothing is sent until you connect it.</p>
      <p><a href="/#download">Back to downloads</a></p>
    </main>
  );
}
