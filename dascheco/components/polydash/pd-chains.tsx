'use client'

import { motion } from 'framer-motion'
import { ArrowRight } from 'lucide-react'

const CHAIN_STATS = [
  { value: '4663 + 42161', label: 'Chain IDs' },
  { value: 'Sub-second', label: 'Block times' },
  { value: '~0.02 gwei', label: 'Gas price' },
]

export default function PdChains() {
  return (
    <section className="bg-[#0A0A0A] border-t border-white/5">
      <div className="mx-auto max-w-container px-5 sm:px-8 py-12 sm:py-16">
        <div className="grid lg:grid-cols-2 gap-8 lg:gap-16 items-end mb-12 sm:mb-16">
          <div>
            <span className="inline-block text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase mb-4">
              Robinhood Chain · 4663 + Arbitrum One · 42161
            </span>
            <h2 className="text-display-sm font-semibold text-white">
              Two chains. Built for agents.
            </h2>
          </div>
          <div className="lg:pb-2">
            <p className="text-base text-white/60 leading-relaxed">
              Polypad runs on Robinhood Chain and Arbitrum One — fast blocks and near-zero gas,
              the same rails for humans and AI agents. Launches, funds, staking, and agent wallets
              live on Robinhood Chain; prices, quotes, swaps, agent pay, and Morpho lending reads
              are live on Arbitrum too.
            </p>
            <a
              href="https://polypad.family"
              target="_blank"
              rel="noopener noreferrer"
              className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-white hover:text-polydash-green transition-colors"
            >
              Open the Polypad app
              <ArrowRight className="h-4 w-4" />
            </a>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3 sm:gap-4">
          {CHAIN_STATS.map((stat, i) => (
            <motion.div
              key={stat.label}
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4, ease: 'easeOut', delay: 0.1 + i * 0.05 }}
              className="rounded-xl border border-white/10 bg-[#111111] px-4 py-5 text-center hover:border-polydash-green/50 transition-all"
            >
              <p className="text-lg sm:text-2xl font-semibold text-white">{stat.value}</p>
              <p className="mt-1 text-xs sm:text-[13px] text-white/50">{stat.label}</p>
            </motion.div>
          ))}
        </div>
      </div>
    </section>
  )
}
