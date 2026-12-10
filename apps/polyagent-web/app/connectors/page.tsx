import type { Metadata } from "next";
import { ConnectorCards } from "@/components/connector-cards";

export const metadata: Metadata = {
  title: "Connectors · Polyagent",
  description: "MCP connectors in the Polyagent desktop app: GitHub, Gmail, Google Drive, Google Calendar, Slack, Notion, X, Vercel, Telegram, Discord, Linear, Spotify, and Polypad.",
  alternates: { canonical: "https://polyagent.cloud/connectors" },
};

export default function ConnectorsPage() {
  return (
    <main className="prose">
      <h1>Connectors</h1>
      <p>
        The desktop app can work with these services the same way it already works with Polypad. You add a service, connect it, and turn its individual features on or off. Access tokens are stored in the operating system keychain. They are not in the download and they are not written into the notes database.
      </p>
      <p>Notion and Vercel can sign in through the MCP server itself. GitHub, Google, Slack, X, Linear, and Spotify sign in through polyagent.cloud, which holds the OAuth app. Telegram and Discord are different: you paste a bot token in the desktop app, and it goes straight to the OS keychain — it is never sent to polyagent.cloud.</p>
      <p>Select a card to see whether it is ready and how to connect it.</p>
      <ConnectorCards />
      <p>You can also add your own connections — a service on the web, or a program that runs on your computer. Either way, it is set up on your machine and nothing is sent until you connect it.</p>
      <p><a href="/#download">Back to downloads</a></p>
    </main>
  );
}
