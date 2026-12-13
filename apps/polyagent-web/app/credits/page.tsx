import type { Metadata } from "next";
import CreditsClient from "./credits-client";

export const metadata: Metadata = {
  title: "Poly credits · Polyagent",
  description:
    "Poly credits pay for hosted chat — chatting without your own AI key. See your balance, top up, or check what you've used.",
  alternates: { canonical: "https://polyagent.cloud/credits" },
};

/**
 * Credits hub. /credits used to 404 — this page is the front door:
 * your balance if you're signed in, plus links to top up and to usage.
 * The balance comes from the same /api/credits/balance the pay page
 * uses; no new API.
 */
export default function CreditsPage() {
  return (
    <main className="prose">
      <h1>Poly credits</h1>
      <p>
        Poly credits pay for hosted chat — chatting without your own AI key. Top up with ETH,
        USDG, or $Polydash on Robinhood Chain, and every hosted reply, search, transcription,
        read-aloud, image, or Polypad tool call draws from your balance.
      </p>
      <p>
        <strong>New here? Claim your free $5 in chat first</strong> — before you top up.{" "}
        <a href="/chat">Open chat</a>
      </p>
      <CreditsClient />
      <p>
        <a href="/credits/pay">Top up Poly credits →</a>
      </p>
      <p>
        <a href="/credits/usage">See your API usage →</a>
      </p>
      <p>
        <a href="/pricing">See pricing →</a>
      </p>
      <p>
        <a href="/">Back to the homepage</a>
      </p>
    </main>
  );
}
