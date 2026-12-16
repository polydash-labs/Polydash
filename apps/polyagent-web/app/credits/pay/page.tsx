import PayClient from "./pay-client";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata(
  "Top up Polyagent Chat Credits · Polyagent",
  "Buy Polyagent Chat Credits with ETH, USDG, or $Polydash on Robinhood Chain. Tokens go to the Polyagent treasury; the server credits your balance.",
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
      <h1>Top up Polyagent Chat Credits</h1>
      <p>
        Polyagent Chat Credits pay for hosted chat — chatting without your own AI key. Three steps: link
        your wallet in the app (or sign in here with email), send ETH, USDG, or $Polydash on
        Robinhood Chain to the treasury, and we add the dollars to your balance when the transfer
        confirms. Crypto only — no card payment.
      </p>
      <p>
        <strong>New here? Claim your free $5 in chat first</strong> — before you top up.{" "}
        <a href="/chat">Open chat</a>
      </p>
      <PayClient />
      <h2>Good to know</h2>
      <ul>
        <li>
          <strong>Exact amount you receive:</strong> USDG is exact — send 25.00 USDG, receive 2,500 Chat
          Credits ($25). ETH and $Polydash are priced when the payment lands, so the final credits can
          differ a little from the estimate shown before you sign. The review box in step 2 shows your
          target credits, the asset amount, the $0 top-up fee, and this pricing rule before you sign.
        </li>
        <li>
          A $Polydash payment is priced from the pool when it lands, using a price reading from
          at least 10 minutes before your payment. If the price moved too far, or the price check cannot
          run, the payment is <strong>held for review</strong>: no credits are added yet, your money is
          not lost, and you should not send it again. Keep the transaction hash and contact
          Polyteam@dasheco.xyz if it is still held after a few minutes.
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
          Chat Credits are an off-chain balance for Polyagent chat only — separate from Polypad Report
          Credits, not transferable, no cash value, and currently no expiry date. Refunds: a signed crypto
          transfer cannot be reversed and credited Chat Credits are final — they are not refundable to
          crypto or cash, so top up only what you plan to spend. If a payment was sent but not credited
          (for example held for review), do not send it again; contact Polyteam@dasheco.xyz with the
          transaction hash. Full policy: <a href="/terms#refunds">terms — credits and refunds</a>. See the
          <a href="/privacy"> privacy page</a> for what hosted mode sees.
        </li>
      </ul>
    </main>
  );
}
