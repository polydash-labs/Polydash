import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata(
  "Privacy · Polyagent",
  "What polyagent.cloud stores when you use hosted chat, and what stays on your device in the desktop app.",
  "/privacy",
);

export default function PrivacyPage() {
  return (
    <main className="prose">
      <h1>Privacy</h1>
      <p>
        Polyagent runs in two places: hosted chat on this website
        (polyagent.cloud) and a local desktop app. They handle your data
        differently, so this page covers each one separately. It is not a
        policy for polypad.family.
      </p>

      <h2>Hosted chat on polyagent.cloud</h2>
      <p>
        When you chat here with Poly credits, the Polyagent server receives
        your prompt and forwards it to OpenAI
        (<span className="mono">https://api.openai.com/v1/responses</span>),
        which processes it and returns the reply. Web search, when it runs,
        is also performed by OpenAI from that same request. Voice input,
        read-aloud, and image generation are likewise forwarded to OpenAI
        to produce the result. The server meters each reply from
        OpenAI&apos;s reported usage and debits your Poly credit balance.
        The server does not store your prompts after the reply is done.
      </p>
      <p>What the server does store for your account:</p>
      <ul>
        <li>Your email address, if you sign in with email, and a hash of your session token (never the token itself).</li>
        <li>Your Poly credit balance and ledger: top-ups, trial grants, and what each reply, search, voice clip, or image cost.</li>
        <li>Wallet addresses you link to the account, and the on-chain payments the top-up watcher credits to you.</li>
        <li>Routines you create here, so they can run on schedule, and the email address their results are sent to.</li>
        <li>Chat sync data only as ciphertext: chats are encrypted on your device with your passphrase before upload, and the server cannot read them. The passphrase never leaves your device.</li>
      </ul>
      <p>
        Your chats themselves live in this browser unless you turn on sync.
        Clearing browser data deletes unsynced chats. Generated images stay
        on the device that made them; they are not synced.
      </p>
      <p>
        Connectors: Polypad lookups in hosted chat are public on-chain
        reads. If you connect Google in hosted chat, the sign-in lives in
        that browser tab only — it is not stored on the server and is gone
        when you close or reload the tab, and access is read-only. Other
        connectors (GitHub, Slack, Notion, and the rest) connect in the
        desktop app, where their tokens stay in your OS keychain.
      </p>
      <p>
        Payments and paid jobs in hosted chat are prepared as cards with
        the exact amount and fee. Nothing moves until you approve and sign
        in your own wallet; Polyagent never holds your money or your keys.
      </p>

      <h2>The desktop app</h2>
      <p>Polyagent is also a local desktop app. This section describes what leaves that machine.</p>
      <h3>Stays on this computer</h3>
      <ul>
        <li>API keys, the optional E2B key, and an optional Polypad API key are written to the OS keychain (Keychain on macOS, Credential Manager on Windows, Secret Service on Linux). They are not written into the repository and not stored in the SQLite file.</li>
        <li>Chats, memory notes, routines, and MCP server settings live in a SQLite file in the app data directory. You can open that file. The Memory panel edits the notes the model is allowed to see.</li>
        <li>The app does not send a telemetry or analytics event.</li>
      </ul>
      <h3>Leaves when you use a feature</h3>
      <ul>
        <li>Chat text, tool results, and the notes you saved are sent to the model provider you configure. The default is OpenAI at <span className="mono">https://api.openai.com/v1</span>.</li>
        <li>Polypad tool calls go to <span className="mono">https://polypad.family/api/mcp</span>. Other MCP servers you add receive the calls you approve for them.</li>
        <li>Wallet reads call a public Arbitrum RPC (<span className="mono">https://arb1.arbitrum.io/rpc</span> unless you change it). That request contains the address you asked about.</li>
        <li>Starting the cloud computer sends the E2B API key to E2B and runs a desktop sandbox there. Files and shell output from that sandbox come back to the app.</li>
        <li>Update checks, when you run them in the installed app, request the updater manifest from the Polyagent GitHub release named <span className="mono">polyagent-stable</span>.</li>
      </ul>

      <h2>Optional account and sync</h2>
      <p>You can use the desktop app with no account. If you sign in, the server stores your email, a public sync salt, a hash of the session token, and ciphertext. The sync passphrase and the derived key stay on the device. The server cannot read chats, notes, projects, or tasks. API keys are included only if you turn that option on, and then only as ciphertext. Wallet keys and connector tokens are not synced.</p>
      <p>This website asks GitHub, from the server, for the list of releases so the download buttons can point at installer files. It does not ask who you are unless you start account sign-in.</p>
    </main>
  );
}
