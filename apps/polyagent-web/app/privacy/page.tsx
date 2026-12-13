export const metadata = {
  title: "Privacy · Polyagent",
  description:
    "What leaves your machine when you use Polyagent, the local desktop app, and what hosted mode on polyagent.cloud can see.",
  alternates: { canonical: "https://polyagent.cloud/privacy" },
  openGraph: {
    type: "website",
    title: "Privacy · Polyagent",
    description:
      "What leaves your machine when you use Polyagent, the local desktop app, and what hosted mode on polyagent.cloud can see.",
    url: "https://polyagent.cloud/privacy",
  },
};

export default function PrivacyPage() {
  return (
    <main className="prose">
      <h1>Privacy</h1>
      <p>Polyagent is a local desktop app. This page describes what leaves the machine. It is not a policy for polypad.family.</p>
      <h2>Stays on this computer</h2>
      <ul>
        <li>API keys, the optional E2B key, and an optional Polypad API key are written to the OS keychain (Keychain on macOS, Credential Manager on Windows, Secret Service on Linux). They are not written into the repository and not stored in the SQLite file.</li>
        <li>Chats, memory notes, routines, and MCP server settings live in a SQLite file in the app data directory. You can open that file. The Memory panel edits the notes the model is allowed to see.</li>
        <li>The app does not send a telemetry or analytics event.</li>
      </ul>
      <h2>Leaves when you use a feature</h2>
      <ul>
        <li>Chat text, tool results, and the notes you saved are sent to the model provider you configure. The default is OpenAI at <span className="mono">https://api.openai.com/v1</span>.</li>
        <li>Polypad tool calls go to <span className="mono">https://polypad.family/api/mcp</span>. Other MCP servers you add receive the calls you approve for them.</li>
        <li>Wallet reads call a public Arbitrum RPC (<span className="mono">https://arb1.arbitrum.io/rpc</span> unless you change it). That request contains the address you asked about.</li>
        <li>Starting the cloud computer sends the E2B API key to E2B and runs a desktop sandbox there. Files and shell output from that sandbox come back to the app.</li>
        <li>Update checks, when you run them in the installed app, request the updater manifest from the Polyagent GitHub release named <span className="mono">polyagent-stable</span>.</li>
      </ul>
      <h2>Hosted chat (Poly credits)</h2>
      <p>
        Hosted chat is different from bring-your-own-key chat. When you use Poly credits,
        the Polyagent server sees your prompt and forwards it to OpenAI (<span className="mono">https://api.openai.com/v1/responses</span>),
        which processes it and returns a reply. The server meters the reply from OpenAI&apos;s
        reported token usage and debits your Poly credit balance for it. The server does not
        store your prompts after the reply. Sync ciphertext is unchanged: the server still
        cannot read your synced chats, notes, projects, or tasks — only the prompts you
        send through hosted chat, while that request is being processed.
      </p>
      <h2>Optional account</h2>
      <p>You can use Polyagent with no account. If you sign in, the download site stores your email, a public sync salt, a hash of the session token, and ciphertext. The sync passphrase and the derived key stay on the device. The server cannot read chats, notes, projects, or tasks. API keys are included only if you turn that option on, and then only as ciphertext. Wallet keys and connector tokens are not synced.</p>
      <p>This download site asks GitHub, from the server, for the list of releases so the buttons can point at installer files. It does not ask who you are unless you start account sign-in.</p>
    </main>
  );
}
