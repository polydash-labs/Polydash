import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata(
  "Terms · Polyagent",
  "Plain-language terms for Polyagent hosted chat, Poly credits, and the desktop app.",
  "/terms",
);

/**
 * Plain-language terms built only from statements the site already
 * makes (pay page, privacy page, footer). No invented entity,
 * jurisdiction, arbitration, or refund promise: refunds stay
 * "unspent credits only, written policy first" until Jon/counsel
 * publish a real policy — this page says exactly that.
 */
export default function TermsPage() {
  return (
    <main className="prose">
      <h1>Terms</h1>
      <p>
        Last updated December 15, 2026. These are the plain-language terms
        for Polyagent: hosted chat on polyagent.cloud, Poly credits, and
        the Polyagent desktop app. Polyagent is part of Polydash. If a
        statement here and a statement on the page where you pay ever
        disagree, the pay page is the one that describes that payment.
      </p>

      <h2>What Polyagent is</h2>
      <ul>
        <li>
          Hosted chat runs on this website and is paid for with Poly
          credits. The desktop app runs on your computer and can use your
          own AI key instead.
        </li>
        <li>
          Polyagent is a tool, not a financial adviser. Nothing it says
          is financial advice, and no return, yield, or dividend is
          promised or guaranteed.
        </li>
        <li>
          Payments and paid jobs are never executed from hosted chat.
          The model can draft one with the exact amount and fee;
          approving it happens in the desktop app, signed by your own
          wallet. Polyagent does not hold your wallet keys.
        </li>
        <li>
          The contracts Polyagent connects to are unaudited. Check any
          amount, address, and fee on the signing screen before you
          approve — that screen, not the chat, is what you are agreeing
          to.
        </li>
      </ul>

      <h2>Poly credits</h2>
      <ul>
        <li>
          Credits are an off-chain balance for hosted model usage. They
          are not a token, not a deposit, and earn nothing.
        </li>
        <li>
          Top-ups are crypto only — ETH, USDG, or $Polydash on
          Robinhood Chain. There is no card payment yet. All three need
          10 confirmations before they credit, and pricing follows the
          rules on the <a href="/credits/pay">top-up page</a>.
        </li>
        <li>
          A chain transfer does not reverse. Send only to the treasury
          address shown on the top-up page, on Robinhood Chain, from a
          wallet linked to your account. A payment sent to the wrong
          address or on the wrong chain cannot be pulled back.
        </li>
        <li>
          Refunds, if any, are unspent credits only and need a written
          policy first. Until that policy is published here, do not top
          up more than you plan to spend.
        </li>
        <li>
          Each hosted reply, search, voice clip, and image is metered
          and debited from your balance; the{" "}
          <a href="/credits/usage">usage page</a> shows what each one
          cost. When the balance is too low for the next reply, hosted
          chat stops and shows the top-up page.
        </li>
      </ul>

      <h2>Connectors and sign-in</h2>
      <ul>
        <li>
          Connector status is stated honestly on the{" "}
          <a href="/connectors">connectors page</a>: some connectors
          connect from the desktop app today, Google tools in hosted
          chat are not turned on yet, and Linear and Spotify are not set
          up yet. A connector that says &ldquo;not set up yet&rdquo;
          does not work today, whatever an older post or screenshot
          shows.
        </li>
        <li>
          Desktop connector tokens stay in your operating system
          keychain. What hosted chat stores is listed on the{" "}
          <a href="/privacy">privacy page</a>.
        </li>
        <li>
          You are responsible for your account sign-in, your wallet, and
          your sync passphrase. The server stores chat sync data only as
          ciphertext and cannot recover a lost passphrase.
        </li>
      </ul>

      <h2>Fair use and changes</h2>
      <ul>
        <li>
          Do not use Polyagent to break the law, abuse the hosted
          service, or try to reach another user&rsquo;s account, balance,
          or data. Accounts doing that can be stopped.
        </li>
        <li>
          Features, prices, models, and these terms can change. The
          version on this page, with its date, is the current one.
          Credits already in your balance stay spendable on hosted
          usage under the metering shown on the usage page.
        </li>
        <li>
          The service is provided as-is. Hosted chat depends on outside
          providers (model, chain, and connector services); when one of
          them is down, the matching feature is down, and the site will
          say so instead of faking a result.
        </li>
      </ul>
    </main>
  );
}
