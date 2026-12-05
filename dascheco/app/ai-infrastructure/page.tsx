'use client'

import { useEffect, useRef } from 'react'
import Link from 'next/link'
import { ArrowRight, ArrowUpRight, Download } from 'lucide-react'
import PdFooter from '../../components/polydash/pd-footer'
import { PolyAgentMascot } from '../../components/poly-agent-mascot'
import { AI_INFRA_ERAS } from '../../lib/ai-infra-data'

function EraCard({ era, index }: { era: (typeof AI_INFRA_ERAS)[number]; index: number }) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.classList.add('ai-era-visible')
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          el.classList.add('ai-era-visible')
          io.disconnect()
        }
      },
      { threshold: 0.15 }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])

  return (
    <div ref={ref} className="ai-era relative pl-10 sm:pl-14 pb-12 last:pb-0">
      {/* Timeline rail */}
      <div className="absolute left-[7px] sm:left-[9px] top-2 bottom-0 w-px bg-white/10" aria-hidden />
      <div
        className={`absolute left-0 top-1.5 h-[15px] w-[15px] sm:h-[19px] sm:w-[19px] rounded-full border-2 ${
          era.status === 'Built · Not live'
            ? 'border-white/30 bg-[#0A0A0A]'
            : 'border-polydash-green bg-polydash-green/20'
        }`}
        aria-hidden
      />
      <div className="rounded-2xl border border-white/10 bg-[#111111] p-6 sm:p-8">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase">
            {String(index + 1).padStart(2, '0')} · {era.date}
          </span>
          <span
            className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
              era.status === 'Built · Not live'
                ? 'bg-white/[0.06] text-white/50'
                : 'bg-polydash-green/10 text-polydash-green'
            }`}
          >
            {era.status}
          </span>
        </div>
        <h3 className="mt-3 text-2xl font-semibold text-white">{era.title}</h3>
        <p className="mt-2 text-sm sm:text-base leading-relaxed text-white/60">{era.summary}</p>
        <ul className="mt-4 space-y-2">
          {era.items.map((item) => (
            <li key={item} className="flex items-start gap-2.5 text-sm text-white/80">
              <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-polydash-green" />
              {item}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

export default function AiInfrastructurePage() {
  return (
    <main className="min-h-screen bg-[#0A0A0A] text-white">
      <style>{`
        .ai-era { opacity: 0; transform: translateY(24px); transition: opacity 0.6s ease, transform 0.6s ease; }
        .ai-era-visible { opacity: 1; transform: translateY(0); }
      `}</style>

      {/* Hero */}
      <section className="relative overflow-hidden pd-soft-bg">
        <div className="absolute inset-0 pd-grid-fade pointer-events-none" />
        <div className="relative mx-auto max-w-container px-5 sm:px-8 pt-20 sm:pt-28 pb-14 sm:pb-20">
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1 max-w-3xl">
            <span className="inline-block text-[11px] sm:text-xs font-semibold tracking-[0.2em] text-polydash-green uppercase mb-5">
              DeFi Eco For Agents
            </span>
            <h1 className="text-display font-semibold text-white">AI infrastructure, in the order it shipped.</h1>
            <p className="mt-6 max-w-xl text-base sm:text-lg leading-relaxed text-white/60">
              Polypad is the AI infrastructure layer for Robinhood Chain: Tokenized Funds on top,
              and underneath, the rails agents need to read, trade, pay and be trusted — every
              piece live and verified, in chronological order.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <a
                href="/polydash-ai-infrastructure-brochure.pdf"
                download="Polydash-AI-Infrastructure-Brochure.pdf"
                className="inline-flex items-center justify-center gap-1.5 bg-polydash-green hover:bg-polydash-green-light text-black font-semibold text-sm px-5 py-2.5 rounded-full transition-colors"
              >
                <Download className="h-4 w-4" />
                Download the AI Infra brochure
              </a>
              <a
                href="https://polypad.family/build"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 bg-[#111111] hover:bg-white/[0.03] text-white font-medium text-sm px-5 py-2.5 rounded-full border border-white/10 transition-colors"
              >
                Start building
                <ArrowUpRight className="h-4 w-4" />
              </a>
            </div>
          </div>
          <PolyAgentMascot className="h-24 w-auto shrink-0 sm:h-32" />
        </div>
        </div>
      </section>

      {/* Timeline */}
      <section className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-20">
        <div className="max-w-3xl">
          {AI_INFRA_ERAS.map((era, i) => (
            <EraCard key={era.id} era={era} index={i} />
          ))}
        </div>
      </section>

      {/* Trust + get started */}
      <section className="border-t border-white/5">
        <div className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-20 grid gap-4 lg:grid-cols-2">
          <div className="rounded-2xl border border-white/10 bg-[#111111] p-6 sm:p-8">
            <h2 className="text-xl font-semibold text-white">Trust, stated honestly</h2>
            <p className="mt-3 text-sm leading-relaxed text-white/60">
              Non-custodial: the user signs in their own wallet — Polypad never holds your funds.
              Contracts are verified on Sourcify and unaudited beyond Slither. Figures on this
              page are as of Nov 28–29, 2026; live numbers are at{' '}
              <a
                href="https://polypad.family/pulse"
                target="_blank"
                rel="noopener noreferrer"
                className="text-polydash-green hover:underline"
              >
                polypad.family/pulse
              </a>
              .
            </p>
            <Link
              href="/changelog"
              className="mt-5 inline-flex items-center gap-1 text-sm font-medium text-white hover:text-polydash-green transition-colors"
            >
              See the full ship log
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
          <div className="rounded-2xl border border-polydash-green/30 bg-[#111111] p-6 sm:p-8">
            <h2 className="text-xl font-semibold text-white">Start building</h2>
            <p className="mt-3 text-sm leading-relaxed text-white/60">
              One command connects an agent to Polypad: <code className="font-mono text-white/85">polypad connect</code>.
              Free tier included; Pro is free while the platform grows. Or start with a fund —
              launch yours in minutes.
            </p>
            <div className="mt-5 flex flex-wrap gap-3">
              <a
                href="https://polypad.family/build"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 bg-polydash-green hover:bg-polydash-green-light text-black font-semibold text-sm px-5 py-2.5 rounded-full transition-colors"
              >
                Developer hub
                <ArrowUpRight className="h-4 w-4" />
              </a>
              <a
                href="https://polypad.family/funds"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 bg-[#111111] hover:bg-white/[0.03] text-white font-medium text-sm px-5 py-2.5 rounded-full border border-white/10 transition-colors"
              >
                Create your tokenized fund
              </a>
            </div>
          </div>
        </div>
      </section>

      <PdFooter />
    </main>
  )
}
