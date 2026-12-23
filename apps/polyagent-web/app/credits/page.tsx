import CreditsClient from "./credits-client";
import { CREDIT_PACKS } from "@/lib/credits/packs";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata(
  "Polyagent Chat Credits · Polyagent",
  "Polyagent Chat Credits pay for hosted chat — chatting without your own AI key. See your balance, top up, or check what you've used.",
  "/credits",
);

/**
 * Credits wallet. Simple on purpose (simplicity pass, Dec 23, 2026):
 * balance hero, one primary top-up button, the packs, and the fine
 * print collapsed. The balance comes from the same
 * /api/credits/balance the pay page uses; no new API.
 */
export default function CreditsPage() {
  return (
    <main className="credits-wallet">
      <h1>Credits</h1>
      <CreditsClient />
      <p className="wallet-cta">
        <a className="btn btn-primary" href="/credits/pay">Top up</a>
      </p>
      <div className="pack-grid">
        {CREDIT_PACKS.map((pack) => (
          <div key={pack.id} className={pack.popular ? "pack-card pack-card-popular" : "pack-card"}>
            {pack.popular && <span className="pack-badge">Most popular</span>}
            <strong>{pack.name} · ${pack.dollars}</strong>
            <span>{pack.blurb}</span>
            <a className="btn" href={`/credits/pay?amount=${pack.dollars}`}>
              Buy ${pack.dollars}
            </a>
          </div>
        ))}
      </div>
      <p className="wallet-links">
        <a href="/credits/usage">Usage</a>
        <a href="/pricing">Pricing</a>
        <a href="/chat">Open chat</a>
      </p>
      <details className="wallet-terms">
        <summary>How credits work</summary>
        <p>
          Polyagent Chat Credits pay for hosted chat — chatting without your own AI key. Every
          hosted reply, search, transcription, read-aloud, image, or Polypad tool call draws
          from your balance. New accounts can claim a free $5 before topping up.
        </p>
        <p>
          Pay from your own wallet with ETH, USDG, or $Polydash on Robinhood Chain — you sign
          every payment; nothing is charged automatically. Crypto only — no card payment. Chat
          Credits are for Polyagent chat only (separate from Polypad Report Credits), cannot be
          transferred or cashed out, and currently have no expiry date.{" "}
          <a href="/credits/pay">Top up any amount from $1 to $1,000 →</a>
        </p>
      </details>
    </main>
  );
}
