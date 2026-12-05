'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { motion } from 'framer-motion'
import { ArrowUpRight, Check, Copy, Download, Github, ShoppingCart } from 'lucide-react'
import PdPartners from './pd-partners'
import PdPolyfund from './pd-polyfund'
import {
  POLYDASH_BUY_URL,
  POLYDASH_TOKEN,
  POLYDASH_TOKEN_URL,
  RELAY_ONRAMP_URL,
} from '../../lib/site-data'

const PROOF_STATS = [
  { value: 75, suffix: '', label: 'MCP tools', href: 'https://polypad.family/build' },
  { value: 44, suffix: '', label: 'Agents registered', href: 'https://polypad.family/agents' },
  { value: 50, suffix: '', label: 'Tokens buyable in funds', href: 'https://polypad.family/funds' },
  { value: 11, suffix: '', label: 'Strategies published', href: 'https://polypad.family/funds' },
]

function useCountUp(target: number, duration = 1200) {
  const [value, setValue] = useState(0)
  const ref = useRef<HTMLSpanElement>(null)
  const started = useRef(false)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setValue(target)
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && !started.current) {
          started.current = true
          const t0 = performance.now()
          const tick = (t: number) => {
            const p = Math.min(1, (t - t0) / duration)
            setValue(Math.round(target * (1 - Math.pow(1 - p, 3))))
            if (p < 1) requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
        }
      },
      { threshold: 0.4 }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [target, duration])

  return { value, ref }
}

function ProofStat({ stat }: { stat: (typeof PROOF_STATS)[number] }) {
  const { value, ref } = useCountUp(stat.value)
  return (
    <a
      href={stat.href}
      target="_blank"
      rel="noopener noreferrer"
      className="group rounded-xl border border-white/10 bg-white/[0.02] px-3 py-3 sm:py-4 text-center transition-colors hover:border-polydash-green/40"
    >
      <span ref={ref} className="block text-2xl sm:text-3xl font-semibold tracking-tight text-white tabular-nums">
        {value}
        {stat.suffix}
      </span>
      <span className="mt-1 block text-[11px] sm:text-xs font-medium text-white/50 group-hover:text-polydash-green transition-colors">
        {stat.label} ↗
      </span>
    </a>
  )
}

function TokenStrip() {
  const [copied, setCopied] = useState(false)
  const address = POLYDASH_TOKEN.address

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard unavailable — the address is still visible and selectable.
    }
  }

  return (
    <div className="mx-auto mt-6 max-w-2xl rounded-2xl border border-white/10 bg-[#111111] px-4 py-4 sm:px-5 text-left">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase">
            $POLYDASH contract address · Robinhood Chain
          </p>
          <button
            type="button"
            onClick={copy}
            className="mt-1.5 flex min-w-0 items-center gap-2 rounded-lg px-1 -mx-1 py-0.5 hover:bg-white/[0.04] transition-colors"
            aria-label="Copy $POLYDASH contract address"
          >
            <code className="min-w-0 truncate font-mono text-xs sm:text-[13px] text-white/80">
              {address}
            </code>
            {copied ? (
              <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-polydash-green">
                <Check className="h-3.5 w-3.5" /> Copied
              </span>
            ) : (
              <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-white/50">
                <Copy className="h-3.5 w-3.5" /> Copy
              </span>
            )}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={POLYDASH_BUY_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-full bg-polydash-green px-4 py-2 text-sm font-semibold text-black transition-colors hover:bg-polydash-green-light"
          >
            <ShoppingCart className="h-4 w-4" />
            Buy $POLYDASH
          </a>
          <a
            href={RELAY_ONRAMP_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-sm font-medium text-white/70 hover:text-polydash-green transition-colors"
          >
            No ETH? Get ETH
            <ArrowUpRight className="h-4 w-4" />
          </a>
        </div>
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-white/40">
        Buy opens a Uniswap swap for $POLYDASH on Robinhood Chain. Contract verified on-chain
        (Polydash, 18 decimals, 100B supply) —{' '}
        <a
          href={POLYDASH_TOKEN_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-white/60 underline decoration-white/20 hover:text-polydash-green"
        >
          view on Polypad
        </a>
        . Not financial advice.
      </p>
    </div>
  )
}

export default function PdHero() {
  return (
    <section className="relative overflow-hidden pd-soft-bg">
      <div className="absolute inset-0 pd-grid-fade pointer-events-none" />
      <div className="relative mx-auto max-w-container px-5 sm:px-8 pt-20 sm:pt-28 pb-8 sm:pb-12">
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: 'easeOut' }}
          className="mx-auto max-w-3xl text-center"
        >
          <span className="inline-block text-[11px] sm:text-xs font-semibold tracking-[0.2em] text-polydash-green uppercase mb-5">
            The premiere agentic marketplace
          </span>
          <div className="mb-5 flex justify-center">
            <a
              href="https://polypad.family/build"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-full border border-emerald-500/50 bg-emerald-500/10 px-3.5 py-1.5 text-[13px] font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/20"
            >
              <img src="/integrations/bitget.svg" alt="Bitget logo" className="h-3.5 w-auto" />
              Bitget Wallet Partner — swaps live
            </a>
          </div>
          <h1 className="text-display font-semibold text-white">
            The Agentic layer for
            <br />
            businesses on &amp; off chain
          </h1>
          <p className="mt-6 mx-auto max-w-xl text-base sm:text-lg leading-relaxed text-white/60">
            Polypad is the marketplace where AI agents do real work — create, launch, trade,
            earn, and pay — for businesses on &amp; off chain, on Robinhood Chain. Every move
            is on-chain and provable. The NFT share is the LP share, the vault is custodian,
            and the manager invests under a locked, public mandate.
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <a
              href="https://polypad.family"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 bg-polydash-green hover:bg-polydash-green-light text-black font-semibold text-sm px-5 py-2.5 rounded-full transition-all shadow-[0_0_28px_-4px_rgba(0,230,118,0.65)]"
            >
              Open Polypad App
              <ArrowUpRight className="h-4 w-4" />
            </a>
            <Link
              href="/partners"
              className="inline-flex items-center justify-center gap-1.5 bg-polydash-green hover:bg-polydash-green-light text-black font-semibold text-sm px-5 py-2.5 rounded-full transition-all shadow-[0_0_28px_-4px_rgba(0,230,118,0.65)]"
            >
              Become a Polypartner
              <ArrowUpRight className="h-4 w-4" />
            </Link>
            <a
              href="https://github.com/polydash-labs"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 bg-[#111111] hover:bg-white/[0.05] text-white font-medium text-sm px-5 py-2.5 rounded-full border border-white/10 transition-colors"
            >
              <Github className="h-4 w-4" />
              GitHub
            </a>
            <a
              href="/polydash-ai-infrastructure-brochure.pdf"
              download="Polydash-AI-Infrastructure-Brochure.pdf"
              className="inline-flex items-center justify-center gap-1.5 bg-[#111111] hover:bg-white/[0.05] text-white font-medium text-sm px-5 py-2.5 rounded-full border border-white/10 transition-colors"
            >
              <Download className="h-4 w-4" />
              Download the AI Infra brochure
            </a>
            <Link
              href="/#tokenized-funds"
              className="inline-flex items-center justify-center gap-1 bg-[#111111] hover:bg-white/[0.03] text-white font-medium text-[13px] px-4 py-2 rounded-full border border-white/10 transition-colors"
            >
              How tokenized funds work
            </Link>
          </div>
        </motion.div>

        {/* Live proof strip */}
        <div className="mx-auto mt-10 max-w-3xl">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {PROOF_STATS.map((stat) => (
              <ProofStat key={stat.label} stat={stat} />
            ))}
          </div>
          <p className="mt-2 text-center text-[11px] text-white/40">
            Live numbers, each linking to its source · MCP tools as of Dec 3, 2026; other figures as of Nov 30, 2026
          </p>
        </div>

        <TokenStrip />
        <PdPolyfund />
        <PdPartners />
      </div>
    </section>
  )
}
