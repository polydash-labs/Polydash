import { ArrowUpRight } from 'lucide-react'
import { POLYFUND_URL } from '../../lib/site-data'

// Polydash Growth Fund (PDGFUND), Strategy #6 (LP-Dividend).
// Descriptive only: dasheco.xyz never reads contracts or connects a wallet.
// Figures are the verified numbers as of Nov 28, 2026 — the live numbers
// are on polypad.family, linked below.
const SHARES_SOLD = 2
const SHARES_TOTAL = 200

export default function PdPolyfund() {
  return (
    <div className="mx-auto mt-10 max-w-2xl rounded-2xl border border-white/10 bg-[#111111] p-5 sm:p-6 text-left shadow-[0_20px_60px_-20px_rgba(0,230,118,0.25)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase">
          <span className="h-2 w-2 rounded-full bg-polydash-green" />
          Live now · Tokenized Fund
        </span>
        <span className="text-xs font-medium text-white/50">Strategy #6 · LP-Dividend</span>
      </div>

      <h2 className="mt-3 text-xl sm:text-2xl font-semibold text-white">Polydash Growth Fund</h2>
      <p className="mt-2 text-sm leading-relaxed text-white/60">
        The Polyfund will buy POLYDASH and earn trading fees once the raise fills — LP fees and
        staking rewards flow back to holders as dividends.
      </p>

      <div className="mt-4 grid grid-cols-3 gap-3 text-center">
        <div className="rounded-xl bg-white/[0.03] border border-white/5 px-2 py-3">
          <p className="text-base font-semibold text-white">0.01 ETH</p>
          <p className="mt-0.5 text-[11px] text-white/50">per share</p>
        </div>
        <div className="rounded-xl bg-white/[0.03] border border-white/5 px-2 py-3">
          <p className="text-base font-semibold text-white">
            {SHARES_SOLD} / {SHARES_TOTAL}
          </p>
          <p className="mt-0.5 text-[11px] text-white/50">shares minted</p>
        </div>
        <div className="rounded-xl bg-white/[0.03] border border-white/5 px-2 py-3">
          <p className="text-base font-semibold text-white">Dec 16, 2026</p>
          <p className="mt-0.5 text-[11px] text-white/50">raise ends</p>
        </div>
      </div>

      <p className="mt-3 text-xs text-white/50">
        Figures as of Nov 28, 2026 — live numbers on Polypad. Not financial advice.
      </p>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <a
          href={POLYFUND_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 bg-polydash-green hover:bg-polydash-green-light text-black font-medium text-sm px-5 py-2.5 rounded-full transition-colors"
        >
          Mint a share
          <ArrowUpRight className="h-4 w-4" />
        </a>
        <a
          href="https://polypad.family/funds"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-white hover:text-polydash-green transition-colors"
        >
          How tokenized funds work
          <ArrowUpRight className="h-4 w-4" />
        </a>
      </div>
    </div>
  )
}
