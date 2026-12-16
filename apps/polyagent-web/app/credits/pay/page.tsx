import PayClient from "./pay-client";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata(
  "Top up Poly credits · Polyagent",
  "Buy Poly credits with ETH, USDG, or $Polydash on Robinhood Chain. Tokens go to the Polyagent treasury; the server credits your balance.",
  "/credits/pay",
);

/**
 * Pay page (credits v1). No card button — crypto only in v1.
 * The desktop app opens this page in the system browser and hands it
 * the session (?session=); the page then polls /api/credits/balance
 * until the payment lands.
 */
export default function PayPage() {
  return (
    <main className="prose">
      <h1>Top up Poly credits</h1>
      <p>
        Poly credits pay for hosted chat — chatting without your own AI key. Three steps: link
        your wallet in the app (or sign in here with email), send ETH, USDG, or $Polydash on
        Robinhood Chain to the treasury, and we add the dollars to your balance when the transfer
        confirms. There is no card payment yet.
      </p>
      <p>
        <strong>New here? Claim your free $5 in chat first</strong> — before you top up.{" "}
        <a href="/chat">Open chat</a>
      </p>
      <PayClient />
      <h2>Good to know</h2>
      <ul>
        <li>
          A $Polydash payment is priced from the pool when it lands, using a price reading from
          at least 10 minutes before your payment. If the price moved too far, the payment is held
          for review instead of being credited.
        </li>
        <li>
          An ETH payment is priced from the Coinbase ETH/USD spot price when it lands. A USDG
          payment is worth its face value — $1 of USDG is $1 of credit.
        </li>
        <li>
          All three assets go to the same treasury address on Robinhood Chain, and all three need
          10 confirmations before they credit.
        </li>
        <li>
          When your balance is too low for the next reply, hosted chat stops and shows this page
          instead of dropping your draft.
        </li>
        <li>
          Credits are an off-chain balance for hosted model usage. A chain transfer does not
          reverse; refunds, if any, are unspent credits only and need a written policy first.
          See the <a href="/terms">terms</a> for credits and refunds, and the <a href="/privacy">privacy page</a> for what hosted mode sees.
        </li>
      </ul>
    </main>
  );
}
