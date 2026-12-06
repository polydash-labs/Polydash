import type { Metadata } from "next";
import { CONNECTORS } from "@/lib/connectors";

export const metadata: Metadata = {
  title: "Connectors · Polyagent",
  description: "MCP connectors in the Polyagent desktop app: GitHub, Gmail, Google Drive, Slack, Notion, X, Vercel, and Polypad.",
  alternates: { canonical: "https://polyagent.cloud/connectors" },
};

export default function ConnectorsPage() {
  return (
    <main className="prose">
      <h1>Connectors</h1>
      <p>
        The desktop app talks to these services through MCP, the same client it already uses for Polypad. You add a server, connect it, and turn individual tools on or off. Access tokens are stored in the operating system keychain. They are not in the download and they are not written into the notes database.
      </p>
      <p>OAuth client ids for Google, Slack, Notion, X, GitHub, and Vercel are not bundled. Connecting those means pasting an access token you already have, or setting the remote URL your own app provides.</p>
      <div className="grid">
        {CONNECTORS.map((item) => (
          <article className="card" key={item.id}>
            <h3>{item.name}</h3>
            <p>{item.detail}</p>
          </article>
        ))}
      </div>
      <p>Custom remote URLs and local stdio commands are allowed too. A server with no installer is still configured on your machine; nothing is sent until you connect it.</p>
      <p><a href="/#download">Back to downloads</a></p>
    </main>
  );
}
