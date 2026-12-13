import { ConnectorCards } from "@/components/connector-cards";
import { CONNECTORS } from "@/lib/connectors";
import { credentials, isProvider } from "@/lib/oauth-broker";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata(
  "Connectors · Polyagent",
  "Connect GitHub, Gmail, Google Drive, Google Calendar, Slack, Notion, X, Vercel, Telegram, Discord, Linear, Spotify, and Polypad to Polyagent.",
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
    <main className="conn-page">
      <header className="conn-hero">
        <p className="tagline">Connectors</p>
        <h1>Connect your apps</h1>
        <p className="lede">
          Give Polyagent read access to the tools you already use. Tap Connect on any card to see
          exactly what it asks for before you approve anything.
        </p>
        <p className="conn-hero-note">
          Connecting happens in the Polyagent desktop app (Mac &amp; Windows) — sign-in tokens stay
          in your operating system keychain, never on polyagent.cloud. Polypad is built in and
          works right in hosted chat.
        </p>
      </header>
      <ConnectorCards initialStatus={initialStatus} />
      <footer className="conn-foot">
        <p>
          Honest status, in one place: GitHub, Google, Slack, and X are ready to connect from the
          desktop app. Google sign-in is set up for the desktop app, but Google tools in hosted
          chat are not turned on yet. Notion and Vercel sign in from the desktop app using their
          own login — we have not tested that sign-in end to end yet, so treat it as unproven.
          Telegram and Discord need you to create your own free bot first (about 2 minutes), then
          paste its token in the desktop app. Linear and Spotify are not set up yet — their
          sign-in apps still need to be created, so they do not work today.
        </p>
        <p>
          Custom connector URLs and local commands are allowed in the desktop app too. Nothing is
          sent anywhere until you connect a service, and you can turn individual tools on or off
          any time.
        </p>
        <p><a href="/#download">Get the desktop app →</a></p>
      </footer>
    </main>
  );
}
