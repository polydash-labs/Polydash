import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'

export const metadata: Metadata = {
  title: 'Rewards Admin — Polydash',
  robots: { index: false, follow: false },
}

// Rewards admin is off the site for now — holding state until the backend is rebuilt.
export default function AdminRewardsPage() {
  return (
    <main className="min-h-screen bg-[#0A0A0A] text-white flex items-center justify-center px-5">
      <div className="max-w-xl text-center py-20">
        <span className="inline-block text-[11px] sm:text-xs font-semibold tracking-[0.2em] text-polydash-green uppercase mb-5">
          Rewards Admin
        </span>
        <h1 className="text-display-sm font-semibold text-white">
          Rewards admin is coming back soon.
        </h1>
        <p className="mt-4 text-base text-white/60 leading-relaxed">
          The rewards admin is paused while the rewards backend is rebuilt. Check back soon.
        </p>
        <Link
          href="/"
          className="mt-8 inline-flex items-center justify-center gap-1 bg-[#111111] hover:bg-white/[0.03] text-white font-medium text-[13px] px-4 py-2 rounded-full border border-white/10 transition-colors"
        >
          Back to homepage
          <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>
    </main>
  )
}
