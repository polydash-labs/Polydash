import { ArrowUpRight, Check } from 'lucide-react'
import { POLYFUND_URL } from '../../lib/site-data'

const STEPS = [
  {
    n: '01',
    title: 'Manager proposes assets',
    desc: 'The manager proposes assets and percentages for the fund to hold.',
  },
  {
    n: '02',
    title: 'Holders see the thesis',
    desc: 'Every proposal shows its thesis — three lines or less, plus a link — on the fund’s own page.',
  },
  {
    n: '03',
    title: '2-day public wait',
    desc: 'A live countdown runs for two days before any new asset can be bought. Everything is public.',
  },
  {
    n: '04',
    title: 'Holders can exit anytime',
    desc: 'During the wait, any holder can exit. No one is locked into a move they disagree with.',
  },
  {
    n: '05',
    title: '30% cap per asset',
    desc: 'No single asset can be more than 30% of the fund. The universe is graduated Uniswap V4/V3 tokens on Robinhood Chain.',
  },
]

const STRATEGIES = [
  { id: '#1', name: 'Polycat', note: 'Live as a fund — raise ended Nov 20, 2026' },
  { id: '#6', name: 'LP-Dividend (Polyfund)', note: 'Live as a fund — raising now' },
  { id: '#7–#9', name: 'Growth strategies', note: 'Published strategies' },
  { id: '#10', name: 'Yield', note: 'Published strategy' },
  { id: '#11', name: 'Momentum', note: 'Published strategy' },
]

function SectionEyebrow({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-block text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase mb-4">
      {children}
    </span>
  )
}

export default function PdTokenizedFunds() {
  return (
    <section id="tokenized-funds" className="bg-[#0A0A0A] border-t border-white/5 scroll-mt-20">
      <div className="mx-auto max-w-container px-5 sm:px-8 py-12 sm:py-16">
        {/* Header */}
        <div className="max-w-3xl">
          <SectionEyebrow>Tokenized Funds</SectionEyebrow>
          <h2 className="text-display-sm font-semibold text-white">
            Launch a fund, not just a token.
          </h2>
          <p className="mt-5 text-base sm:text-lg text-white/60 leading-relaxed">
            The NFT share <span className="text-white font-medium">is</span> the LP share. The
            vault is custodian. The manager invests under a locked, published mandate — and every
            move is provable, with live NAV on every fund.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <a
              href="https://polypad.family/funds"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 bg-polydash-green hover:bg-polydash-green-light text-black font-semibold text-sm px-5 py-2.5 rounded-full transition-colors"
            >
              Create your tokenized fund
              <ArrowUpRight className="h-4 w-4" />
            </a>
            <a
              href={POLYFUND_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 bg-[#111111] hover:bg-white/[0.03] text-white font-medium text-sm px-5 py-2.5 rounded-full border border-white/10 transition-colors"
            >
              Mint a Polyfund share
              <ArrowUpRight className="h-4 w-4" />
            </a>
          </div>
        </div>

        {/* How it works */}
        <div className="mt-14">
          <h3 className="text-xl font-semibold text-white">How it works</h3>
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {STEPS.map((s) => (
              <div key={s.n} className="rounded-xl border border-white/10 bg-[#111111] p-5">
                <p className="text-sm font-semibold text-polydash-green">{s.n}</p>
                <h4 className="mt-2 text-[15px] font-semibold text-white">{s.title}</h4>
                <p className="mt-1 text-[13px] leading-relaxed text-white/60">{s.desc}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Live example: Polyfund + Polycat */}
        <div className="mt-14 grid gap-4 lg:grid-cols-2">
          <div className="rounded-2xl border border-polydash-green/30 bg-[#111111] p-6 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase">
                <span className="h-2 w-2 rounded-full bg-polydash-green" />
                Live now · Strategy #6
              </span>
              <span className="text-xs font-medium text-white/50">PDGFUND · LP-Dividend</span>
            </div>
            <h3 className="mt-4 text-2xl font-semibold text-white">Polydash Growth Fund</h3>
            <p className="mt-2 text-sm leading-relaxed text-white/60">
              The first tokenized fund on the LP-Dividend strategy. The vault splits raise funds:
              half buys POLYDASH, half pairs into liquidity. LP fees and staking rewards flow back
              to holders as dividends, weekly.
            </p>
            <div className="mt-5 grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
              <div className="rounded-xl bg-white/[0.03] border border-white/5 px-2 py-3">
                <p className="text-base font-semibold text-white">0.01 ETH</p>
                <p className="mt-0.5 text-[11px] text-white/50">per share</p>
              </div>
              <div className="rounded-xl bg-white/[0.03] border border-white/5 px-2 py-3">
                <p className="text-base font-semibold text-white">2 / 200</p>
                <p className="mt-0.5 text-[11px] text-white/50">shares sold</p>
              </div>
              <div className="rounded-xl bg-white/[0.03] border border-white/5 px-2 py-3">
                <p className="text-base font-semibold text-white">0%</p>
                <p className="mt-0.5 text-[11px] text-white/50">entry fee</p>
              </div>
              <div className="rounded-xl bg-white/[0.03] border border-white/5 px-2 py-3">
                <p className="text-base font-semibold text-white">Dec 16</p>
                <p className="mt-0.5 text-[11px] text-white/50">raise ends, 2026</p>
              </div>
            </div>
            <p className="mt-4 text-xs leading-relaxed text-white/50">
              Manager is Jon Wier, Polydash founder — the conflict is disclosed in the public
              locked mandate. Minimum skin in the game: 1 share.
            </p>
            <a
              href={POLYFUND_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-white hover:text-polydash-green transition-colors"
            >
              View the Polyfund
              <ArrowUpRight className="h-4 w-4" />
            </a>
          </div>

          <div className="rounded-2xl border border-white/10 bg-[#111111] p-6 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold tracking-[0.18em] text-white/50 uppercase">
                Strategy #1
              </span>
              <span className="text-xs font-medium text-white/50">PCATFUND</span>
            </div>
            <h3 className="mt-4 text-2xl font-semibold text-white">Polycat</h3>
            <p className="mt-2 text-sm leading-relaxed text-white/60">
              The first tokenized fund ever created on Polypad. Its raise ended November 20, 2026
              at 1 of 10,000 shares — it is waiting for the manager to join. We show it honestly:
              not every fund fills, and the record is public.
            </p>
            <div className="mt-5 rounded-xl bg-white/[0.03] border border-white/5 px-4 py-4">
              <p className="text-sm font-medium text-white">What this proves</p>
              <p className="mt-1 text-[13px] leading-relaxed text-white/60">
                Fund creation, raising, and the public record all work on-chain — including when a
                raise does not reach its goal.
              </p>
            </div>
            <a
              href="https://polypad.family/funds"
              target="_blank"
              rel="noopener noreferrer"
              className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-white hover:text-polydash-green transition-colors"
            >
              Browse all tokenized funds
              <ArrowUpRight className="h-4 w-4" />
            </a>
          </div>
        </div>

        {/* Investable universe */}
        <div className="mt-14 rounded-2xl border border-white/10 bg-[#111111] p-6 sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-2xl">
              <h3 className="text-xl font-semibold text-white">The investable universe</h3>
              <p className="mt-2 text-sm leading-relaxed text-white/60">
                Only graduated, verified tokens make the allowlist — every one checked on-chain
                before a fund can buy it. The list keeps growing as Pons keeps graduating new
                launches.
              </p>
            </div>
            <p className="text-xs text-white/40">As of Nov 30, 2026</p>
          </div>
          <div className="mt-6 grid grid-cols-2 lg:grid-cols-4 gap-3 text-center">
            <div className="rounded-xl bg-white/[0.03] border border-white/5 px-2 py-4">
              <p className="text-2xl font-semibold text-white">50</p>
              <p className="mt-0.5 text-xs text-white/50">tokens buyable now</p>
            </div>
            <div className="rounded-xl bg-white/[0.03] border border-white/5 px-2 py-4">
              <p className="text-2xl font-semibold text-white">54</p>
              <p className="mt-0.5 text-xs text-white/50">assets on the allowlist</p>
            </div>
            <div className="rounded-xl bg-white/[0.03] border border-white/5 px-2 py-4">
              <p className="text-2xl font-semibold text-white">7</p>
              <p className="mt-0.5 text-xs text-white/50">added in batch 7 · Nov 30</p>
            </div>
            <div className="rounded-xl bg-white/[0.03] border border-white/5 px-2 py-4">
              <p className="text-2xl font-semibold text-white">55</p>
              <p className="mt-0.5 text-xs text-white/50">proposals on-chain</p>
            </div>
          </div>
          <p className="mt-4 text-xs leading-relaxed text-white/50">
            Batch 7 (TEXEL, CHOP, UPOCH, QHOOKS, MORPH, HADES, NOMAD) executed Nov 30, after
            its 2-day public wait. A token becomes buyable only after its wait ends — never
            before.
          </p>
        </div>

        {/* Strategies + secondary market */}
        <div className="mt-14 grid gap-4 lg:grid-cols-2">
          <div className="rounded-2xl border border-white/10 bg-[#111111] p-6 sm:p-8">
            <h3 className="text-xl font-semibold text-white">Strategies, not templates</h3>
            <p className="mt-2 text-sm leading-relaxed text-white/60">
              A Strategy is an executable plan, published with its rules. Managers pick one, set
              their fee, and launch. The fee menu is 0%, 5%, 10% or 20%.
            </p>
            <ul className="mt-5 space-y-3">
              {STRATEGIES.map((s) => (
                <li key={s.id} className="flex items-start gap-3">
                  <span className="mt-0.5 h-5 w-5 shrink-0 rounded-[4px] bg-polydash-green flex items-center justify-center">
                    <Check className="h-3.5 w-3.5 text-black" strokeWidth={3} />
                  </span>
                  <span className="text-sm text-white/85">
                    <span className="font-semibold text-white">Strategy {s.id} · {s.name}</span>
                    <span className="text-white/50"> — {s.note}</span>
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-5 text-xs leading-relaxed text-white/50">
              Market-neutral (#12) is not feasible — there is no shorting primitive on Robinhood
              Chain. &lsquo;Balanced&rsquo; is the feasible alternative.
            </p>
          </div>

          <div className="rounded-2xl border border-white/10 bg-[#111111] p-6 sm:p-8">
            <h3 className="text-xl font-semibold text-white">Shares you can sell</h3>
            <p className="mt-2 text-sm leading-relaxed text-white/60">
              Fund shares are NFTs, and NFTs can trade. A secondary market for fund shares is live
              — list a share, buy one from another holder, and exit the same way (exit works for
              any holder, including a secondary buyer).
            </p>
            <p className="mt-4 text-sm leading-relaxed text-white/60">
              The secondary market covers V2-factory funds today. The Polyfund runs on the V3
              factory, which is not covered yet — stated plainly, not hidden.
            </p>
            <div className="mt-5 rounded-xl bg-white/[0.03] border border-white/5 px-4 py-4">
              <p className="text-sm font-medium text-white">Trust, stated honestly</p>
              <p className="mt-1 text-[13px] leading-relaxed text-white/60">
                Fund contracts are verified on Sourcify. They are unaudited beyond Slither. Nothing
                here promises returns or guaranteed dividends.
              </p>
            </div>
            <a
              href="https://polypad.family/funds"
              target="_blank"
              rel="noopener noreferrer"
              className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-white hover:text-polydash-green transition-colors"
            >
              Start your tokenized fund
              <ArrowUpRight className="h-4 w-4" />
            </a>
          </div>
        </div>
      </div>
    </section>
  )
}
