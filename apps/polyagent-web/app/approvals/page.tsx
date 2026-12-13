export const metadata = {
  title: "Approvals · Polyagent",
  description:
    "What Polyagent does on its own, and what waits for your approval first: anything that sends, posts, spends, or signs opens a dialog.",
  alternates: { canonical: "https://polyagent.cloud/approvals" },
  openGraph: {
    type: "website",
    title: "Approvals · Polyagent",
    description:
      "What Polyagent does on its own, and what waits for your approval first: anything that sends, posts, spends, or signs opens a dialog.",
    url: "https://polyagent.cloud/approvals",
  },
};

export default function ApprovalsPage() {
  return (
    <main className="prose">
      <h1>Approvals</h1>
      <p>Polyagent runs a read on its own. Anything that sends, posts, spends, or signs opens a dialog first. Deny is focused, so Enter does not confirm a spend.</p>
      <h2>What waits</h2>
      <ul>
        <li><strong>Spend.</strong> Polypad prepare tools, payments, and starting the E2B computer (it can incur a charge).</li>
        <li><strong>Sign.</strong> Wallet signatures, and any tool that is not marked read-only.</li>
        <li><strong>Send.</strong> Broadcasts, and shell commands that can open a network connection or hide one behind a pipe.</li>
        <li><strong>Post.</strong> Publishing, including a command such as <span className="mono">git push</span> or <span className="mono">npm publish</span>.</li>
      </ul>
      <h2>What does not</h2>
      <ul>
        <li>Polypad reads: lists, quotes, portfolio, status.</li>
        <li>A short allowlist of shell commands such as <span className="mono">ls</span>, <span className="mono">cat</span>, and <span className="mono">pwd</span>, with no pipes or redirects.</li>
        <li>Reading a file on the cloud computer, and taking a screenshot.</li>
        <li>Reading an agent wallet. That path never signs.</li>
      </ul>
      <h2>Wallet writes</h2>
      <p>
        Creating or signing the Arbitrum agent wallet is compiled off. <a href="https://github.com/polydash-labs/Polydash/pull/66">PR #66</a> fixes a session-key spend-cap bypass in the V2 module and is not deployed. The Settings checkbox does nothing unless the build was started with <span className="mono">VITE_POLYAGENT_WALLET_WRITES=on</span>, and even then a sign or broadcast still opens the dialog.
      </p>
      <p>A denied action is not retried. The model is told you said no.</p>
    </main>
  );
}
