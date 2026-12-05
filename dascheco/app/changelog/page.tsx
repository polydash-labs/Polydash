import Link from 'next/link'
import { ArrowUpRight } from 'lucide-react'
import PdFooter from '../../components/polydash/pd-footer'

type Entry = {
  date: string
  title: string
  desc: string
  href?: string
  linkLabel?: string
}

const ENTRIES: Entry[] = [
  {
    date: 'Before Nov 9, 2026',
    title: 'Token launchpad, staking and NFTs',
    desc: 'The foundation shipped first: creators launch tokens and NFTs on Robinhood Chain with on-chain rules, and holders stake POLYDASH for rewards.',
    href: 'https://polypad.family/stake',
    linkLabel: 'View staking',
  },
  {
    date: 'Nov 10, 2026',
    title: 'Tokenized Funds — Phase 6 complete',
    desc: 'The fund contracts deployed: manager-proposed assets, holder thesis, 2-day public wait with live countdown, exit anytime, 30% cap per asset. The graduated-allowlist gate keeps the universe clean.',
    href: 'https://polypad.family/funds',
    linkLabel: 'Browse tokenized funds',
  },
  {
    date: 'Nov 11, 2026',
    title: 'Staking V2 — fee-on-transfer claim fix',
    desc: 'A new staking factory shipped fixing a claim bug for fee-on-transfer reward tokens. All live pools use plain POLYDASH, so no live pool was affected — the fix protects future pools.',
    href: 'https://polypad.family/stake',
    linkLabel: 'View staking',
  },
  {
    date: 'Nov 15, 2026',
    title: 'Agent API + MCP live (21 tools)',
    desc: 'The public MCP server and Agent API went live with 21 tools — read and prepare unsigned transactions; the user signs in their own wallet. Verified live in Grok and Muse the same day. LP-Dividend Strategy #6 deployed, and the Relay on-ramp went live for buying ETH on Robinhood Chain.',
    href: 'https://polypad.family/build',
    linkLabel: 'Developer hub',
  },
  {
    date: 'Nov 16, 2026',
    title: 'Polyfund live — the first LP-Dividend fund',
    desc: 'The Polydash Growth Fund was created and opened for minting: 0.01 ETH a share, 200 shares, raise ends Dec 16, 2026. Forge also launched its first proof token, Agent Swarm (SWARM), the same day.',
    href: 'https://polypad.family/funds/0x7c1d31629ac68aebe83f230edbc7eacfc26285ef',
    linkLabel: 'View the Polyfund',
  },
  {
    date: 'Nov 17, 2026',
    title: 'x402 pay-per-call, Agent Credit Score, Terminal',
    desc: 'Three launches in one day: x402 pay-per-call (token reports $0.01, fund NAV $0.01, CTO reports $0.05), the Agent Credit Score contracts (300–850, on-chain), and the Terminal with a live NAV leaderboard. Polypad also moved to Vercel the same day.',
    href: 'https://polypad.family/terminal',
    linkLabel: 'Open the Terminal',
  },
  {
    date: 'Nov 18, 2026',
    title: 'API packaging — Pro tier, wallet binding, security page',
    desc: 'The API went tier-1: Pro tier live (free while growing, 10× limits), persistent wallet binding via signed message, v1 REST sunset announced for Feb 16, 2027, and the public security page + security.txt published. The credit-score keeper was switched on.',
    href: 'https://polypad.family/pricing',
    linkLabel: 'See pricing',
  },
  {
    date: 'Nov 19, 2026',
    title: 'Pulse, one-command onboarding, secondary market',
    desc: 'Pulse went live (the public usage dashboard), `polypad connect` gave agents one-command onboarding, per-key metering and a usage dashboard shipped, the SDK hit 2.0.1 on npm and PyPI, and the fund-share secondary market launched — list and buy fund shares.',
    href: 'https://polypad.family/pulse',
    linkLabel: 'View Pulse',
  },
  {
    date: 'Nov 20, 2026',
    title: 'Agent Wallets + Poly credits live',
    desc: 'Safe-based agent wallets shipped end to end — frontend, contracts (Sourcify-verified), and the first three wallets created the same evening. Poly credits went live too: $25 starter per wallet for pay-per-call reports. Platform usage totals went live on Pulse and the homepage. And dasheco.xyz itself moved to Vercel.',
    href: 'https://polypad.family/agents/wallets',
    linkLabel: 'Agent wallets',
  },
  {
    date: 'Nov 21, 2026',
    title: 'First credit scores posted + FRONG joins the allowlist',
    desc: 'The first five Agent Credit Scores posted on-chain (Quant Trader 424, four more at 342) and now show in the directory. FRONG executed onto the allowlist — 15 tokens buyable in funds. dasheco.xyz DNS switched to Vercel; the site you are reading is the new home.',
    href: 'https://polypad.family/agents/scores',
    linkLabel: 'View the scores',
  },
]

export default function ChangelogPage() {
  return (
    <main className="min-h-screen bg-[#0A0A0A] text-white">
      <section className="relative overflow-hidden pd-soft-bg">
        <div className="absolute inset-0 pd-grid-fade pointer-events-none" />
        <div className="relative mx-auto max-w-container px-5 sm:px-8 pt-20 sm:pt-28 pb-14 sm:pb-20">
          <div className="max-w-3xl">
            <span className="inline-block text-[11px] sm:text-xs font-semibold tracking-[0.2em] text-polydash-green uppercase mb-5">
              Ship log
            </span>
            <h1 className="text-display font-semibold text-white">Changelog</h1>
            <p className="mt-6 max-w-xl text-base sm:text-lg leading-relaxed text-white/60">
              Every launch, in the order it shipped — plain language, real dates, links to the live
              product. Only things that actually shipped are here.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <a
                href="https://polypad.family/changelog"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 bg-[#111111] hover:bg-white/[0.03] text-white font-medium text-sm px-5 py-2.5 rounded-full border border-white/10 transition-colors"
              >
                Polypad changelog
                <ArrowUpRight className="h-4 w-4" />
              </a>
              <Link
                href="/ai-infrastructure"
                className="inline-flex items-center justify-center gap-1.5 bg-polydash-green hover:bg-polydash-green-light text-black font-semibold text-sm px-5 py-2.5 rounded-full transition-colors"
              >
                The AI infra stack
              </Link>
            </div>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-20">
        <div className="max-w-3xl space-y-4">
          {ENTRIES.map((e) => (
            <article key={e.date + e.title} className="rounded-2xl border border-white/10 bg-[#111111] p-6 sm:p-8">
              <p className="text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase">{e.date}</p>
              <h2 className="mt-2 text-xl font-semibold text-white">{e.title}</h2>
              <p className="mt-2 text-sm leading-relaxed text-white/60">{e.desc}</p>
              {e.href && (
                <a
                  href={e.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-white hover:text-polydash-green transition-colors"
                >
                  {e.linkLabel}
                  <ArrowUpRight className="h-4 w-4" />
                </a>
              )}
            </article>
          ))}
        </div>
        <p className="mt-10 text-xs leading-relaxed text-white/40 max-w-2xl">
          Built-not-live items (the scripted 10-agent swarm, daily Forge launches, Agent Arena)
          are not in this log — they ship here only when they actually ship.
        </p>
      </section>

      <PdFooter />
    </main>
  )
}
