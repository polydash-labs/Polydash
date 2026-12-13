export const metadata = {
  title: "Pricing · Polyagent",
  description:
    "What hosted chat costs in Poly credits — 1 Polycredit is 1 cent — plus search, voice, and image prices, and the free $5 trial for new accounts.",
  alternates: { canonical: "https://polyagent.cloud/pricing" },
  openGraph: {
    type: "website",
    title: "Pricing · Polyagent",
    description:
      "What hosted chat costs in Poly credits — 1 Polycredit is 1 cent — plus search, voice, and image prices, and the free $5 trial for new accounts.",
    url: "https://polyagent.cloud/pricing",
  },
};

// Hosted chat is metered in Poly credits: 1 cent = 1 Polycredit.
// Prices below are OpenAI's published list prices (developers.openai.com/api/docs/pricing/,
// checked Dec 7, 2026). The server reserves an estimate before the reply
// and settles the exact cost after, rounded up to whole cents. The cost
// of every reply is shown under it in chat.
export default function PricingPage() {
  return (
    <main className="prose">
      <h1>Pricing</h1>
      <p>
        Hosted chat runs on OpenAI and is paid for with Poly credits — 1 Polycredit is 1 cent.
        Bring-your-own-key chat in the desktop app is different: you pay your own provider
        directly and Polyagent charges nothing for it.
      </p>

      <h2>Chat</h2>
      <ul>
        <li>
          <strong>GPT-5.2 (default)</strong> — $1.75 per 1M input tokens, $14.00 per 1M output tokens.
          Cached input (repeated context) is $0.175 per 1M tokens.
        </li>
        <li>
          <strong>gpt-4o-mini (economy)</strong> — $0.15 per 1M input tokens, $0.60 per 1M output tokens.
          Cached input is $0.075 per 1M tokens. Pick it in the model picker in chat when you
          want the cheapest replies.
        </li>
      </ul>
      <p>
        A short reply costs about a cent on either model. Long replies cost more on GPT-5.2
        because output tokens are about 23× the price of mini&apos;s — a 4,000-token reply is
        about 1¢ on mini and about 6¢ on GPT-5.2. GPT-5.2 is a reasoning model: its hidden
        reasoning tokens are billed as output tokens, so they count toward the reply&apos;s cost.
      </p>
      <p>
        Cached input is billed at the cached rate above. If the cached rate is ever not
        configured on the server, cached input is billed at the full input rate instead — and
        the reply says so under its cost, so it is never silent.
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
        New accounts get <strong>$5 in free Poly credits, once</strong>. Sign in and claim it from
        the chat page or your credits page — the &ldquo;Get your free $5&rdquo; button shows next
        to your balance until you claim it, even if you topped up first.{" "}
        <a href="/chat">Open chat</a>
      </p>

      <p>
        Prices are OpenAI&apos;s published list prices as of Dec 7, 2026. If OpenAI changes a
        price, the server meters at the new rate and this page is updated to match.
      </p>
    </main>
  );
}
