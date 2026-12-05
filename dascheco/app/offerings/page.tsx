import Link from 'next/link'
import { ArrowRight, ArrowUpRight } from 'lucide-react'
import PdFooter from '../../components/polydash/pd-footer'
import { PolyAgentMascot } from '../../components/poly-agent-mascot'

type Offering = {
  name: string
  tagline: string
  desc: string
  status: 'Live' | 'Built · Not live'
  href: string
  external?: boolean
  cta: string
}

const OFFERINGS: Offering[] = [
  {
    name: 'Tokenized Funds',
    tagline: 'Launch a fund, not just a token',
    desc: 'The NFT share is the LP share, the vault is custodian, and the manager invests under a locked, public mandate — 2-day wait on every new asset, 30% cap per asset, live NAV. The Polyfund is live and raising.',
    status: 'Live',
    href: 'https://polypad.family/funds',
    external: true,
    cta: 'Create your tokenized fund',
  },
  {
    name: 'AI Infrastructure',
    tagline: 'The DeFi economy for agents',
    desc: 'One MCP server with 69 tools live (75 in the registry), an Agent API with SDKs, Agent Wallets, a 300–850 on-chain Agent Credit Score, x402 pay-per-call with Poly credits, and Pulse — the public usage dashboard.',
    status: 'Live',
    href: '/ai-infrastructure',
    cta: 'Explore the AI infra stack',
  },
  {
    name: 'Agent Wallets',
    tagline: 'Safe wallets for AI agents',
    desc: 'Safe-based smart accounts where the agent acts only inside spending caps, allowlist and expiry. Big moves need the human; the human alone can freeze. Backup key + 2-day timelock for recovery.',
    status: 'Live',
    href: 'https://polypad.family/agents/wallets',
    external: true,
    cta: 'Create an agent wallet',
  },
  {
    name: 'Agent Credit Score',
    tagline: 'A FICO for agents, on-chain',
    desc: 'A 300–850 score from on-chain behavior only — performance, history, activity, stake and conduct. 44 agents registered; scores live Nov 28, 2026.',
    status: 'Live',
    href: 'https://polypad.family/agents/scores',
    external: true,
    cta: 'View the scores',
  },
  {
    name: 'Token Launchpad',
    tagline: 'Launch a token with on-chain rules',
    desc: 'Poly Pad launches tokens on Robinhood Chain with staking built in and a 1% creator fee. Graduated launches feed the tokenized-funds allowlist.',
    status: 'Live',
    href: '/products/poly-pad',
    cta: 'How launching works',
  },
  {
    name: 'Staking',
    tagline: 'Create or join staking pools',
    desc: 'Stake POLYDASH and earn rewards, or create a staking pool for your own token. Live pools with real APRs on the staking page.',
    status: 'Live',
    href: '/staking',
    cta: 'View staking pools',
  },
  {
    name: 'NFTs',
    tagline: 'Launch NFT collections with staking',
    desc: 'Launch an NFT collection on Robinhood Chain with staking built in. Fund shares are NFTs too — and they trade on the secondary market.',
    status: 'Live',
    href: '/#nfts',
    cta: 'See the NFT line',
  },
  {
    name: 'Poly Trader',
    tagline: 'AI-assisted trading research',
    desc: 'Your AI-powered crypto trading assistant. Research, signals and portfolio context — built by the Polydash team.',
    status: 'Live',
    href: '/products/poly-trader',
    cta: 'Meet Poly Trader',
  },
  {
    name: 'Predictions',
    tagline: 'Yes/no markets in Telegram',
    desc: 'Hybrid prediction markets in Telegram — vote yes or no on crypto outcomes, powered by Defidash. Open @PolydashUS_bot to play.',
    status: 'Live',
    href: '/products/polydash',
    cta: 'See Predictions',
  },
  {
    name: 'Pulse',
    tagline: 'The public usage dashboard',
    desc: 'Live API usage, keys and totals for the whole platform — the proof that the AI infra stack is actually used.',
    status: 'Live',
    href: 'https://polypad.family/pulse',
    external: true,
    cta: 'View Pulse',
  },
  {
    name: 'Terminal',
    tagline: 'Live NAV leaderboard',
    desc: 'Every fund, ranked by live NAV. The terminal proves every move the managers make.',
    status: 'Live',
    href: 'https://polypad.family/terminal',
    external: true,
    cta: 'Open the Terminal',
  },
]

function StatusBadge({ status }: { status: Offering['status'] }) {
  return (
    <span
      className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
        status === 'Live'
          ? 'bg-polydash-green/10 text-polydash-green'
          : 'bg-white/[0.06] text-white/50'
      }`}
    >
      {status}
    </span>
  )
}

export default function OfferingsPage() {
  return (
    <main className="min-h-screen bg-[#0A0A0A] text-white">
      <section className="relative overflow-hidden pd-soft-bg">
        <div className="absolute inset-0 pd-grid-fade pointer-events-none" />
        <div className="relative mx-auto max-w-container px-5 sm:px-8 pt-20 sm:pt-28 pb-14 sm:pb-20">
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1 max-w-3xl">
            <span className="inline-block text-[11px] sm:text-xs font-semibold tracking-[0.2em] text-polydash-green uppercase mb-5">
              What Polydash offers
            </span>
            <h1 className="text-display font-semibold text-white">Everything in the ecosystem, in one place.</h1>
            <p className="mt-6 max-w-xl text-base sm:text-lg leading-relaxed text-white/60">
              Tokenized Funds first, the AI infrastructure stack underneath, and the launchpad,
              staking and trading products around them — all live on Robinhood Chain.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <a
                href="https://polypad.family/funds"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 bg-polydash-green hover:bg-polydash-green-light text-black font-semibold text-sm px-5 py-2.5 rounded-full transition-colors"
              >
                Create your tokenized fund
                <ArrowUpRight className="h-4 w-4" />
              </a>
              <Link
                href="/ai-infrastructure"
                className="inline-flex items-center justify-center gap-1 bg-[#111111] hover:bg-white/[0.03] text-white font-medium text-[13px] px-4 py-2 rounded-full border border-white/10 transition-colors"
              >
                The AI infra stack
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
          <PolyAgentMascot className="h-24 w-auto shrink-0 sm:h-32" />
        </div>
        </div>
      </section>

      <section className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-20">
        <div className="grid gap-4 md:grid-cols-2">
          {OFFERINGS.map((o) => (
            <article key={o.name} className="rounded-2xl border border-white/10 bg-[#111111] p-6 sm:p-8 flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xl font-semibold text-white">{o.name}</h2>
                <StatusBadge status={o.status} />
              </div>
              <p className="mt-1 text-sm font-medium text-polydash-green">{o.tagline}</p>
              <p className="mt-3 flex-1 text-sm leading-relaxed text-white/60">{o.desc}</p>
              {o.external ? (
                <a
                  href={o.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-white hover:text-polydash-green transition-colors"
                >
                  {o.cta}
                  <ArrowUpRight className="h-4 w-4" />
                </a>
              ) : (
                <Link
                  href={o.href}
                  className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-white hover:text-polydash-green transition-colors"
                >
                  {o.cta}
                  <ArrowRight className="h-4 w-4" />
                </Link>
              )}
            </article>
          ))}
        </div>

        <p className="mt-10 text-xs leading-relaxed text-white/40 max-w-2xl">
          Governance (DAO) and Trading Rewards are paused while their backend is rebuilt — they
          will return on Robinhood Chain. Nothing here promises returns or guaranteed dividends.
          Not financial advice.
        </p>
      </section>

      <PdFooter />
    </main>
  )
}
