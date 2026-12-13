import type { Metadata } from "next";
import UsageClient from "./usage-client";

export const metadata: Metadata = {
  title: "Your API usage · Polyagent",
  description: "Every hosted API call on your account — chat, search, voice, image, and Polypad tool calls — with the model, tokens, and cost.",
  alternates: { canonical: "https://polyagent.cloud/credits/usage" },
};

/**
 * Usage page. Every settled hosted API call on the signed-in account,
 * newest first, with the model, tokens, and what it cost. A failed or
 * cancelled call costs $0 and never appears here (the ledger already
 * shows its reserve and release).
 */
export default function UsagePage() {
  return (
    <main className="prose">
      <h1>Your API usage</h1>
      <p>
        Every hosted API call on your account — each chat reply, web search inside a chat,
        transcription, read-aloud, image, and Polypad tool call — with the model that ran it,
        how many tokens it used, and what it cost. Failed or cancelled calls cost $0 and are
        not listed.
      </p>
      <p>
        <strong>New here? Claim your free $5 in chat first</strong> — before you top up.{" "}
        <a href="/chat">Open chat</a>
      </p>
      <UsageClient />
      <p>
        <a href="/credits/pay">Top up Poly credits →</a>
      </p>
    </main>
  );
}
