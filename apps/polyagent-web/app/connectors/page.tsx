import { ConnectorCards } from "@/components/connector-cards";
import { CONNECTORS } from "@/lib/connectors";
import { credentials, isProvider } from "@/lib/oauth-broker";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata(
  "Connectors · Poly",
  "Connect GitHub, Gmail, Google Drive, Google Calendar, Slack, Notion, X, Vercel, Telegram, Discord, Linear, Spotify, and Polypad to Poly.",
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
          Give Poly read access to the tools you already use. Tap Connect on any card to see
          exactly what it asks for before you approve anything.
        </p>
        <p className="conn-hero-note">
          Connect right here on your phone — full-page sign-in, no popups. You land back in Poly
          chat connected; the sign-in lives in that tab only.
        </p>
      </header>
      <ConnectorCards initialStatus={initialStatus} />
      <footer className="conn-foot">
        <p>
          Honest status, in one place: X, GitHub, Slack, and Google connect right here on mobile.
          Telegram and Discord work with your own free bot token (about 2 minutes to create, paste
          it in Poly chat ••• → Wallet &amp; Connectors). Notion, Vercel, and Linear sign in
          through the desktop app with each service&apos;s own login. Spotify is not set up yet —
          its sign-in app still needs to be created, so it does not work today.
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
