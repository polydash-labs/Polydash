import CreditsClient from "./credits-client";
import { CREDIT_PACKS } from "@/lib/credits/packs";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata(
  "Polyagent Chat Credits · Polyagent",
  "Polyagent Chat Credits pay for hosted chat — chatting without your own AI key. See your balance, top up, or check what you've used.",
  "/credits",
);

/**
 * Credits hub. /credits used to 404 — this page is the front door:
 * your balance if you're signed in, plus links to top up and to usage.
 * The balance comes from the same /api/credits/balance the pay page
 * uses; no new API.
 */
export default function CreditsPage() {
  return (
    <main className="prose">
      <h1>Polyagent Chat Credits</h1>
      <p>
        Polyagent Chat Credits pay for hosted chat — chatting without your own AI key. Top up with ETH,
        USDG, or $Polydash on Robinhood Chain, and every hosted reply, search, transcription,
        read-aloud, image, or Polypad tool call draws from your balance.
      </p>
      <p>
        <strong>New here? Claim your free $5 in chat first</strong> — before you top up.{" "}
        <a href="/chat">Open chat</a>
      </p>
      <CreditsClient />
      <div className="pack-grid">
        {CREDIT_PACKS.map((pack) => (
          <div key={pack.id} className={pack.popular ? "pack-card pack-card-popular" : "pack-card"}>
            {pack.popular && <span className="pack-badge">Most popular</span>}
            <strong>{pack.name} · ${pack.dollars}</strong>
            <span>{pack.blurb}</span>
            <a className={pack.popular ? "btn btn-primary" : "btn"} href={`/credits/pay?amount=${pack.dollars}`}>
              Buy ${pack.dollars} of Chat Credits
            </a>
          </div>
        ))}
      </div>
      <p>
        Pay from your own wallet with ETH, USDG, or $Polydash on Robinhood Chain — you sign
        every payment; nothing is charged automatically. Crypto only — no card payment. Chat Credits are for Polyagent chat only (separate from Polypad Report Credits), cannot be transferred or cashed out, and currently have no expiry date.{" "}
        <a href="/credits/pay">Or top up any amount from $1 to $1,000 →</a>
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
