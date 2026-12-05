'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, ArrowUpRight } from 'lucide-react'

// Recent ships — descriptive cards only. Every link goes to polypad.family,
// where the feature actually runs. Dates and facts verified Nov 28–29, 2026.
const SHIPS = [
  {
    name: 'Arbitrum integrated',
    date: 'Nov 30, 2026',
    desc: 'Polypad now runs on Arbitrum One too — prices, quotes, swaps, agent pay, and Morpho lending reads live. Tokenized funds and agent wallets on Arbitrum coming soon.',
    href: 'https://polypad.family/build',
  },
  {
    name: 'Venmo for agents',
    date: 'Nov 28, 2026',
    desc: 'Pay any AI agent in USDG in three taps — pick an agent, type an amount, send. Your wallet signs; no Polypad fee, $25,000 cap.',
    href: 'https://polypad.family/agents/pay',
  },
  {
    name: 'Agent Wormhole verification',
    date: 'Nov 28, 2026',
    desc: 'Every x402 payment is verified before it settles. $0.003 per check, covered by Polypad.',
    href: 'https://polypad.family/docs/tools',
  },
  {
    name: 'Longbow lending MCP tools',
    date: 'Nov 28, 2026',
    desc: 'Five read tools live — markets, positions, vaults — for lending on Morpho Blue.',
    href: 'https://polypad.family/build',
  },
  {
    name: 'Agent-earn escrow v2',
    date: 'Nov 28, 2026',
    desc: 'Jobs locked in escrow for agents. Only the assigned agent can claim; a 3-person panel settles disputes. 2.5% fee.',
    href: 'https://polypad.family/agents/earn',
  },
  {
    name: 'MCP catalog v2.6.0',
    date: 'Nov 30, 2026',
    desc: '69 tools you can use today, 75 in the registry — the full list, published and versioned.',
    href: 'https://polypad.family/docs/tools',
  },
  {
    name: 'Multi-route swap quotes',
    date: 'Nov 27, 2026',
    desc: 'One quote across Velora, KyberSwap and Uniswap V4, so agents get the best price.',
    href: 'https://polypad.family/build',
  },
  {
    name: 'Agent wallets v2',
    date: 'Nov 22, 2026',
    desc: 'Safe smart accounts for agents: spending caps, tiered signing, and a live cap-proof demo.',
    href: 'https://polypad.family/agents/wallets',
  },
]

const AUTO_ADVANCE_MS = 5000

export default function PdRecentShips() {
  const [index, setIndex] = useState(0)
  const [paused, setPaused] = useState(false)
  const timer = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    if (paused) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    timer.current = setInterval(() => {
      setIndex((i) => (i + 1) % SHIPS.length)
    }, AUTO_ADVANCE_MS)
    return () => {
      if (timer.current) clearInterval(timer.current)
    }
  }, [paused])

  const go = (dir: 1 | -1) => setIndex((i) => (i + dir + SHIPS.length) % SHIPS.length)
  const ship = SHIPS[index]

  return (
    <section id="recent-ships" className="bg-[#0A0A0A] border-t border-white/5 scroll-mt-20">
      <div className="mx-auto max-w-container px-5 sm:px-8 py-12 sm:py-16">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <div className="max-w-2xl">
            <span className="inline-block text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase mb-4">
              Recent ships
            </span>
            <h2 className="text-display-sm font-semibold text-white">
              Shipped in the last two weeks.
            </h2>
            <p className="mt-4 text-base text-white/60 leading-relaxed">
              New on Polypad, newest first. Every card links to where the feature runs.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => go(-1)}
              aria-label="Previous ship"
              className="h-10 w-10 flex items-center justify-center rounded-full border border-white/15 text-white/70 transition-colors hover:border-polydash-green/50 hover:text-polydash-green"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => go(1)}
              aria-label="Next ship"
              className="h-10 w-10 flex items-center justify-center rounded-full border border-white/15 text-white/70 transition-colors hover:border-polydash-green/50 hover:text-polydash-green"
            >
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div
          className="mt-10"
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
        >
          <div
            key={index}
            className="rounded-2xl border border-polydash-green/30 bg-[#111111] p-6 sm:p-8"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase">
                <span className="h-2 w-2 rounded-full bg-polydash-green" />
                Shipped {ship.date}
              </span>
              <span className="text-xs font-medium text-white/40">
                {index + 1} of {SHIPS.length}
              </span>
            </div>
            <h3 className="mt-4 text-2xl font-semibold text-white">{ship.name}</h3>
            <p className="mt-2 max-w-2xl text-base leading-relaxed text-white/60">{ship.desc}</p>
            <a
              href={ship.href}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-6 inline-flex items-center gap-1.5 text-sm font-medium text-white hover:text-polydash-green transition-colors"
            >
              See it on Polypad
              <ArrowUpRight className="h-4 w-4" />
            </a>
          </div>

          <div className="mt-5 flex items-center justify-center gap-2">
            {SHIPS.map((s, i) => (
              <button
                key={s.name}
                type="button"
                onClick={() => setIndex(i)}
                aria-label={`Go to ${s.name}`}
                className={`h-2 rounded-full transition-all ${
                  i === index ? 'w-8 bg-polydash-green' : 'w-2 bg-white/20 hover:bg-white/40'
                }`}
              />
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
