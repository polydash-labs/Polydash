import type { Metadata } from 'next'
import { ArrowRight, ArrowUpRight } from 'lucide-react'
import PdFooter from '../../components/polydash/pd-footer'

export const metadata: Metadata = {
  title: 'Staking — Polydash',
  description:
    'How staking works on Polypad: lock tokens in a pool contract, earn rewards every second, claim or exit any time. Staking runs on polypad.family.',
}

// Descriptive only: staking runs on polypad.family. This page explains how
// it works — no wallet connection, no live reads, no claiming here.
const FLOW = [
  { n: '1', title: 'Pick a pool on Polypad', desc: 'Compare rewards, time left and stakers. Verified pools are reviewed by Polydash.' },
  { n: '2', title: 'Stake your tokens', desc: 'Your tokens go into the pool contract — not to Polydash, not to the creator.' },
  { n: '3', title: 'Rewards stream every second', desc: 'Rewards accrue continuously, shared in proportion to your share of the pool.' },
  { n: '4', title: 'Claim or exit any time', desc: 'No lockups, no unstake fee. Each pool takes a small fee from the rewards you claim.' },
]

const FEATURES = [
  {
    title: 'Non-custodial by design.',
    desc: 'Each pool is its own smart contract. Nobody — not the creator, not Polydash — can move staked tokens. Only you can withdraw your stake.',
  },
  {
    title: 'Fair, per-second rewards.',
    desc: 'Rewards accrue every second in proportion to your share of the pool.',
  },
  {
    title: 'Permissionless pools.',
    desc: 'Communities launch their own incentive programs in minutes — no listing request, no approval queue.',
  },
  {
    title: 'Fully onchain and verifiable.',
    desc: 'Every stake, claim and withdrawal is a public transaction on Robinhood Chain, viewable on Blockscout.',
  },
]

export default function StakingPage() {
  return (
    <main className="min-h-screen bg-[#0A0A0A] text-white">
      <section className="relative overflow-hidden pd-soft-bg">
        <div className="absolute inset-0 pd-grid-fade pointer-events-none" />
        <div className="relative mx-auto max-w-container px-5 sm:px-8 pt-20 sm:pt-28 pb-14 sm:pb-20 text-center">
          <span className="inline-block text-[11px] sm:text-xs font-semibold tracking-[0.2em] text-polydash-green uppercase mb-5">
            Staking
          </span>
          <h1 className="mx-auto max-w-3xl text-display font-semibold text-white">
            Stake POLYDASH. Earn rewards.
          </h1>
          <p className="mt-6 mx-auto max-w-xl text-base sm:text-lg leading-relaxed text-white/60">
            Staking pools are smart contracts on Robinhood Chain. Lock tokens in, earn rewards
            every second, claim or exit any time. Staking runs on Polypad — this page explains
            how it works.
          </p>
          <div className="mt-8 flex flex-wrap gap-3 justify-center">
            <a
              href="https://polypad.family/stake"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 bg-polydash-green hover:bg-polydash-green-light text-black font-semibold text-sm px-5 py-2.5 rounded-full transition-colors"
            >
              Stake on Polypad
              <ArrowUpRight className="h-4 w-4" />
            </a>
            <a
              href="https://polypad.family/stake"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1 bg-[#111111] hover:bg-white/[0.03] text-white font-medium text-[13px] px-4 py-2 rounded-full border border-white/10 transition-colors"
            >
              Create a pool on Polypad
              <ArrowRight className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-20">
        <div className="max-w-2xl mb-10">
          <span className="inline-block text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase mb-4">
            How staking works
          </span>
          <h2 className="text-display-sm font-semibold text-white">Four steps, no lockups.</h2>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {FLOW.map((s) => (
            <div key={s.n} className="rounded-xl border border-white/10 bg-[#111111] p-5">
              <span className="h-9 w-9 rounded-lg bg-polydash-green/10 flex items-center justify-center text-sm font-semibold text-polydash-green">
                {s.n}
              </span>
              <h3 className="mt-4 text-[15px] font-semibold text-white">{s.title}</h3>
              <p className="mt-1 text-[13px] leading-relaxed text-white/60">{s.desc}</p>
            </div>
          ))}
        </div>
        <div className="mt-6 flex flex-wrap items-center gap-2">
          {['Pick a pool', 'Stake', 'Earn every second', 'Claim or exit'].map((s, i, arr) => (
            <span key={s} className="flex items-center gap-2">
              <span className="rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white/80">
                {s}
              </span>
              {i < arr.length - 1 && <ArrowRight className="h-3.5 w-3.5 text-polydash-green" />}
            </span>
          ))}
        </div>
      </section>

      <section className="border-t border-white/5">
        <div className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-20">
          <div className="max-w-2xl mb-10">
            <span className="inline-block text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase mb-4">
              Why it works
            </span>
            <h2 className="text-display-sm font-semibold text-white">Your tokens stay yours.</h2>
          </div>
          <div className="grid sm:grid-cols-2 gap-4">
            {FEATURES.map((f) => (
              <div key={f.title} className="rounded-xl border border-white/10 bg-[#111111] p-6">
                <h3 className="text-[15px] font-semibold text-white">{f.title}</h3>
                <p className="mt-2 text-[13px] leading-relaxed text-white/60">{f.desc}</p>
              </div>
            ))}
          </div>
          <p className="mt-8 text-xs text-white/40">
            Live pools and rewards are on Polypad — stake, claim and create pools at{' '}
            <a
              href="https://polypad.family/stake"
              target="_blank"
              rel="noopener noreferrer"
              className="text-polydash-green hover:underline"
            >
              polypad.family/stake
            </a>
            . Not financial advice.
          </p>
        </div>
      </section>

      <PdFooter />
    </main>
  )
}
