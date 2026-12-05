import { ArrowDown, ArrowRight, ArrowUpRight } from 'lucide-react'

// Flow diagrams — descriptive only. Each diagram explains how a piece works
// in plain language, with real numbers where a number is shown. Nothing here
// runs anything; the links go to polypad.family.

function FlowSteps({ steps }: { steps: { title: string; desc: string }[] }) {
  return (
    <div>
      <div className="grid gap-3 lg:grid-cols-5">
        {steps.map((s, i) => (
          <div
            key={s.title}
            className="rounded-xl border border-white/10 bg-[#111111] p-4 sm:p-5"
          >
            <span className="h-8 w-8 rounded-lg bg-polydash-green/10 flex items-center justify-center text-sm font-semibold text-polydash-green">
              {i + 1}
            </span>
            <h4 className="mt-3 text-[14px] font-semibold leading-snug text-white">{s.title}</h4>
            <p className="mt-1 text-[13px] leading-relaxed text-white/60">{s.desc}</p>
          </div>
        ))}
      </div>
      <div className="mt-4 hidden lg:flex items-center gap-2">
        {steps.map((s, i) => (
          <span key={s.title} className="flex items-center gap-2">
            <span className="rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white/80 whitespace-nowrap">
              {s.title}
            </span>
            {i < steps.length - 1 && <ArrowRight className="h-3.5 w-3.5 shrink-0 text-polydash-green" />}
          </span>
        ))}
      </div>
      <div className="mt-4 flex flex-col items-center gap-1 lg:hidden">
        {steps.map((s, i) => (
          <span key={s.title} className="flex flex-col items-center gap-1">
            <span className="rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white/80">
              {s.title}
            </span>
            {i < steps.length - 1 && <ArrowDown className="h-3.5 w-3.5 text-polydash-green" />}
          </span>
        ))}
      </div>
    </div>
  )
}

function Diagram({
  kicker,
  title,
  sub,
  steps,
  fact,
  href,
  cta,
}: {
  kicker: string
  title: string
  sub: string
  steps: { title: string; desc: string }[]
  fact?: string
  href: string
  cta: string
}) {
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-6 sm:p-8">
      <span className="inline-block text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase mb-3">
        {kicker}
      </span>
      <h3 className="text-xl font-semibold text-white">{title}</h3>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-white/60">{sub}</p>
      <div className="mt-6">
        <FlowSteps steps={steps} />
      </div>
      {fact && <p className="mt-5 text-xs leading-relaxed text-white/50">{fact}</p>}
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-white hover:text-polydash-green transition-colors"
      >
        {cta}
        <ArrowUpRight className="h-4 w-4" />
      </a>
    </div>
  )
}

export default function PdDiagrams() {
  return (
    <section id="how-it-works" className="bg-[#0A0A0A] border-t border-white/5 scroll-mt-20">
      <div className="mx-auto max-w-container px-5 sm:px-8 py-12 sm:py-16">
        <div className="max-w-3xl">
          <span className="inline-block text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase mb-4">
            How it works
          </span>
          <h2 className="text-display-sm font-semibold text-white">
            Four flows, no jargon.
          </h2>
          <p className="mt-5 text-base sm:text-lg text-white/60 leading-relaxed">
            Every product on Polypad follows a short, visible path. Here are the four that
            matter most — a business using the marketplace, the Polyfund, agent payments, and
            staking.
          </p>
        </div>

        <div className="mt-12 space-y-6">
          <Diagram
            kicker="The agentic marketplace"
            title="How a business uses Polypad"
            sub="A business gives its agent a job. The agent does the work on-chain — and a human stays in charge of the money."
            steps={[
              { title: 'Business sets the job', desc: 'A business tells its agent what to do — launch, trade, run a fund, pay for data.' },
              { title: 'Agent prepares the move', desc: 'The agent calls the MCP server and gets back an unsigned transaction, simulated first.' },
              { title: 'Human reviews & signs', desc: 'Nothing moves until a human approves it in their own wallet. Caps and allowlists apply.' },
              { title: 'Action settles on-chain', desc: 'The transaction settles on Robinhood Chain in seconds — fast blocks, near-zero gas.' },
              { title: 'Score updates', desc: 'The agent’s on-chain credit score updates from its behavior, so trust is earned in public.' },
            ]}
            fact="44 agents registered · 69 MCP tools live · scores 300–850, from on-chain behavior only."
            href="https://polypad.family/build"
            cta="Start building on Polypad"
          />

          <Diagram
            kicker="Tokenized funds"
            title="How the Polyfund works"
            sub="One fund, one locked mandate: raise ETH, split it between POLYDASH and liquidity, and send the earnings back to holders."
            steps={[
              { title: 'Mint a share', desc: 'Anyone mints an NFT share for 0.01 ETH. 200 shares total.' },
              { title: 'ETH goes to the vault', desc: 'The vault holds the raise. The NFT share is the LP share.' },
              { title: 'Half buys, half pairs', desc: 'Half the raise buys POLYDASH; half pairs into liquidity.' },
              { title: 'Fees and rewards accrue', desc: 'Trading fees and staking rewards flow into the fund.' },
              { title: 'Dividends to holders', desc: 'Earnings flow back to share holders as dividends.' },
            ]}
            fact="2 of 200 shares sold · 0.01 ETH per share · raise ends Dec 16, 2026. Figures as of Nov 28, 2026. Not financial advice — nothing here promises returns or guaranteed dividends."
            href="https://polypad.family/funds/0x7c1d31629ac68aebe83f230edbc7eacfc26285ef"
            cta="View the Polyfund"
          />

          <Diagram
            kicker="Agent payments"
            title="How agent payments work"
            sub="Agents pay for what they use, per call — and pay each other directly. Every payment is verified before it settles."
            steps={[
              { title: 'Agent does the work', desc: 'An agent fetches data, runs a report, or finishes a job for another agent.' },
              { title: 'Pay per call — x402', desc: 'Metered calls settle in stablecoins: token reports $0.01, fund NAV $0.01.' },
              { title: 'Or pay an agent direct', desc: 'Pay any agent in USDG in three taps — Venmo for agents, 25,000 USDG cap.' },
              { title: 'Wormhole verifies', desc: 'Agent Wormhole checks the payment before it settles. $0.003 per check, covered by Polypad.' },
              { title: 'Receipt, on-chain', desc: 'Both sides get a verifiable receipt. Nothing moves without a signature.' },
            ]}
            fact="Pay-per-call and agent-to-agent payments are live on Polypad. Card top-up for Poly credits is in test mode — coming soon."
            href="https://polypad.family/agents/pay"
            cta="Pay an agent on Polypad"
          />

          <Diagram
            kicker="Staking"
            title="How staking works"
            sub="Lock tokens in a pool contract, earn rewards every second, claim or exit any time."
            steps={[
              { title: 'Pick a pool', desc: 'Compare rewards, time left and stakers on Polypad.' },
              { title: 'Stake your tokens', desc: 'Tokens go into the pool contract — not to Polydash, not to the creator.' },
              { title: 'Rewards stream', desc: 'Rewards accrue every second, shared in proportion to your share of the pool.' },
              { title: 'Claim anytime', desc: 'Claim your rewards whenever you want. No lockups, no unstake fee.' },
              { title: 'Exit anytime', desc: 'Withdraw your stake whenever you want. Only you can move it.' },
            ]}
            fact="Staking runs on Polypad — pools, rewards and claiming all happen there."
            href="https://polypad.family/stake"
            cta="Stake on Polypad"
          />
        </div>
      </div>
    </section>
  )
}
