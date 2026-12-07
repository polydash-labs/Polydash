import type { Metadata } from "next";
import PayClient from "./pay-client";

export const metadata: Metadata = {
  title: "Top up Poly credits · Polyagent",
  description: "Buy Poly credits with $Polydash on Robinhood Chain or USDC on Base. Tokens go to the Polyagent treasury; the server credits your balance.",
  alternates: { canonical: "https://polyagent.cloud/credits/pay" },
};

/**
 * Pay page (credits v1). No card button — crypto only in v1.
 * The desktop and mobile apps open this page in the system browser and
 * poll /api/credits/balance with the session token when the user returns.
 */
export default function PayPage() {
  return (
    <main className="prose">
      <h1>Top up Poly credits</h1>
      <p>
        Poly credits pay for hosted chat. Send <strong>$Polydash</strong> on Robinhood Chain
        or <strong>USDC</strong> on Base from a linked wallet to the treasury below. The server
        watches for the transfer and credits your balance in US cents once it reaches
        confirmation depth. There is no card payment in v1.
      </p>
      <PayClient />
      <h2>How it works</h2>
      <ol>
        <li>Link the wallet you will send from (sign a one-time message — that proves you control it, and it moves no funds).</li>
        <li>Send $Polydash or USDC to the treasury address shown above.</li>
        <li>Paste the transaction hash below, or wait for the watcher to find it. A $Polydash payment is priced from the pool at a delayed reading; a payment priced outside the guard stays unmatched for review.</li>
        <li>When the balance is too low to reserve the next reply, hosted chat stops and shows this page instead of dropping your draft.</li>
      </ol>
      <p>
        Credits are an off-chain balance for hosted model usage. A chain transfer does not
        reverse; refunds, if any, are unspent credits only and need a written policy first.
        See the <a href="/privacy">privacy page</a> for what hosted mode sees.
      </p>
    </main>
  );
}
