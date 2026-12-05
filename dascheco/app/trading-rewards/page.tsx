import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, ArrowUpRight } from 'lucide-react'
import PdFooter from '../../components/polydash/pd-footer'

export const metadata: Metadata = {
  title: 'Trading Rewards — Polydash',
  description:
    'Weekly trading rewards are coming back soon. The rewards pages are paused while the backend is rebuilt.',
}

// Trading rewards are off the site for now — holding state until the backend is rebuilt.
export default function TradingRewardsPage() {
  return (
    <main className="min-h-screen bg-[#0A0A0A] text-white">
      <section className="relative overflow-hidden pd-soft-bg">
        <div className="absolute inset-0 pd-grid-fade pointer-events-none" />
        <div className="relative mx-auto max-w-container px-5 sm:px-8 pt-20 sm:pt-28 pb-16 sm:pb-24 text-center">
          <span className="inline-block text-[11px] sm:text-xs font-semibold tracking-[0.2em] text-polydash-green uppercase mb-5">
            Trading Rewards
          </span>
          <h1 className="mx-auto max-w-3xl text-display font-semibold text-white">
            Trading rewards are coming back soon.
          </h1>
          <p className="mt-6 mx-auto max-w-xl text-base sm:text-lg leading-relaxed text-white/60">
            Weekly $POLYDASH trading rewards are paused while the rewards backend is rebuilt.
            Check back soon — in the meantime, the rest of the ecosystem is live and open.
          </p>
          <div className="mt-8 flex flex-wrap gap-3 justify-center">
            <a
              href="https://polypad.family/funds"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 bg-polydash-green hover:bg-polydash-green-light text-black font-medium text-[13px] px-4 py-2 rounded-full transition-colors"
            >
              Explore Tokenized Funds
              <ArrowUpRight className="h-3.5 w-3.5" />
            </a>
            <Link
              href="/offerings"
              className="inline-flex items-center justify-center gap-1 bg-[#111111] hover:bg-white/[0.03] text-white font-medium text-[13px] px-4 py-2 rounded-full border border-white/10 transition-colors"
            >
              Our offerings
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </section>

      <PdFooter />
    </main>
  )
}
