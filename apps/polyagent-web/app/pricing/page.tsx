import { pageMetadata } from "@/lib/page-metadata";
import { CREDIT_PACKS } from "@/lib/credits/packs";

export const metadata = pageMetadata(
  "Pricing · Polyagent",
  "What hosted chat costs in Polyagent Chat Credits — 1 Chat Credit is 1 cent — plus search, voice, and image prices, and the free $5 trial for new accounts.",
  "/pricing",
);

// Hosted chat is metered in Polyagent Chat Credits: 1 cent = 1 Chat Credit.
// Prices below are OpenAI's published list prices (developers.openai.com/api/docs/pricing/,
// checked Dec 12, 2026). The server reserves an estimate before the reply
// and settles the exact cost after, rounded up to whole cents. The cost
// of every reply is shown under it in chat.
export default function PricingPage() {
  return (
    <main className="prose">
      <h1>Pricing</h1>
      <p>
        Hosted chat runs on OpenAI and is paid for with Polyagent Chat Credits — 1 Chat Credit is 1 cent.
        Bring-your-own-key chat in the desktop app is different: you pay your own provider
        directly and Polyagent charges nothing for it.
      </p>

      <h2>Buy Polyagent Chat Credits</h2>
      <p>
        Pick a pack and pay from your own wallet — ETH, USDG, or $Polydash on Robinhood
        Chain. You sign every payment yourself; Polyagent never holds your money and never
        charges you automatically. Crypto only — no card payment and no subscription:
        Chat Credits sit on your account until you spend them. They are for Polyagent chat only — separate from Polypad Report Credits, not transferable to another account, no cash value, and currently no expiry date. Credited top-ups are final (see refunds in the terms). New accounts should claim the
        free $5 first (below), then top up.
      </p>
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
        Want a different amount? <a href="/credits/pay">Top up any amount from $1 to $1,000</a>.
      </p>

      <h2>What a reply costs — plain examples</h2>
      <ul>
        <li><strong>Short question, short answer (default model): about 1¢</strong> — so $5 of free trial is about 500 short replies, and a $25 pack is about 2,500.</li>
        <li><strong>Long answer (about 4,000 tokens): about 4¢</strong> on the default model, about 16¢ on Max power, about 1¢ on the economy model.</li>
        <li><strong>Web search: 1¢ per search</strong>, plus the reply that uses it. <strong>Image: about 4.2¢ each.</strong></li>
        <li>The exact cost is shown under every reply, and a failed reply costs nothing. If your balance cannot cover a reply, it is refused before it runs — you are never charged into debt.</li>
      </ul>

      <h2>Chat</h2>
      <ul>
        <li>
          <strong>GPT-6.2 Sol (default)</strong> — $2.00 per 1M input tokens, $10.00 per 1M output
          tokens. Cached input (repeated context) is $0.10 per 1M tokens. A short reply costs
          about 1¢.
        </li>
        <li>
          <strong>GPT-6.3 Astra (Max power)</strong> — $8.00 per 1M input tokens, $40.00 per 1M
          output tokens. Cached input is $0.40 per 1M tokens. OpenAI&apos;s flagship: a short
          reply costs about 4¢. Pick it in the model picker in chat for the hardest questions.
        </li>
        <li>
          <strong>GPT-6 Luna (economy)</strong> — $0.10 per 1M input tokens, $0.50 per 1M output
          tokens. Cached input is $0.01 per 1M tokens. Pick it in the model picker in chat when
          you want the cheapest replies.
        </li>
      </ul>
      <p>
        Long replies cost more on the bigger models because output tokens are the expensive
        part — a 4,000-token reply is about 1¢ on Luna, about 4¢ on Sol, and about 16¢ on
        Astra. Sol, Astra, and Luna are reasoning models: their hidden reasoning tokens are
        billed as output tokens, so they count toward the reply&apos;s cost.
      </p>
      <p>
        Cached input is billed at the cached rate above, per model.
      </p>

      <h2>Search, voice, and images (hosted)</h2>
      <ul>
        <li><strong>Web search</strong> — $0.01 per search, plus the search content tokens at the model&apos;s input rate.</li>
        <li><strong>Voice in (transcription, gpt-4o-transcribe)</strong> — $0.006 per minute, billed per started minute.</li>
        <li><strong>Read aloud (tts-1)</strong> — $15.00 per 1M characters.</li>
        <li><strong>Hands-free voice chat (gpt-realtime-2.1-mini)</strong> — billed per started minute at the rate shown in chat, in 5-minute blocks. Off until it is enabled.</li>
        <li><strong>Image (gpt-image-1, 1024×1024)</strong> — $0.042 per image.</li>
      </ul>

      <h2>How billing works</h2>
      <ul>
        <li>Before a reply, the server reserves an estimate from your balance. After the reply it settles the exact cost and releases the rest. A failed reply costs nothing.</li>
        <li>Costs are rounded up to whole cents. The exact cost of each reply is shown under it in chat.</li>
        <li>Nothing is charged without a balance to cover it — a reply that would go over your balance is refused before it runs.</li>
      </ul>

      <h2>Free trial</h2>
      <p>
        New accounts get <strong>$5 in free Polyagent Chat Credits, once</strong> (about 500 short replies). Sign in and claim it from
        the chat page or your credits page — the &ldquo;Get your free $5&rdquo; button shows next
        to your balance until you claim it, even if you topped up first.{" "}
        <a href="/chat">Open chat</a>
      </p>

      <div className="fee-panel">
      <h2>Transaction cards</h2>
      <div className="fee-grid">
        <div className="fee-cell"><strong>Swap · 0.50%</strong><span>Example: $100 swap = $0.50 fee. Free under $10, capped at $25. Exact fee and minimum received on the card before you sign.</span></div>
        <div className="fee-cell"><strong>Pay · Free</strong><span>Pay an agent by name, with their score and Verified badge shown. No Polyagent fee.</span></div>
        <div className="fee-cell"><strong>Hire · 2.5% escrow fee</strong><span>Jobs start at $10 — escrow is not free under $10. Example: you lock $50, the agent receives $48.75; the $1.25 fee comes out of the agent payout. Any Polyagent fee is a separate card line, capped at $25.</span></div>
        <div className="fee-cell"><strong>Join a Tokenized Fund · Free</strong><span>Share price, value, and risks on the card, before you sign. No Polyagent fee.</span></div>
      </div>
      <p>
        When you swap, pay, hire an agent, or join a Tokenized Fund from chat, the card shows every cost
        before you approve — including the Polyagent fee line, named in plain numbers before you
        sign, never hidden in a price. The rates: <strong>swaps 0.50%</strong>,{" "}
        <strong>hiring an agent (escrow) 2.5%</strong>, <strong>paying an agent free</strong>, and{" "}
        <strong>joining a Tokenized Fund free</strong>. The Polyagent fee is capped at $25. Swaps under $10 have no Polyagent fee; escrow jobs start at $10 and the 2.5% escrow fee always applies to the agent payout. Network fees are separate and are shown on the card too. You
        always sign in your own wallet — Polyagent never holds your money.
      </p>

      <h2>Polyagent Pro — coming soon</h2>
      <p>
        We are building a Pro plan for people who transact a lot. Planned perks: lower or no
        Polyagent fees, higher daily limits, and priority quotes.{" "}
        <strong>Pro is not for sale yet</strong> — there is nothing to buy here and nothing will
        be charged. When it launches, the price and perks will be listed on this page first.
      </p>
      </div>

      <p>
        Prices are OpenAI&apos;s published list prices as of Dec 19, 2026. If OpenAI changes a
        price, the server meters at the new rate and this page is updated to match.
      </p>
    </main>
  );
}
