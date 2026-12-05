import type { Metadata } from 'next'
import Link from 'next/link'
import {
  ArrowRight,
  Download,
  LineChart,
  Rocket,
  Layers,
  Flame,
  RefreshCw,
  Gift,
  Droplets,
} from 'lucide-react'
import PdFooter from '../../components/polydash/pd-footer'
import { WHITEPAPER_URL } from '../../lib/site-data'
import TokenContract from '../../components/polydash/token-contract'

export const metadata: Metadata = {
  title: 'About Polydash - Tokenized Funds & AI Infrastructure',
  description:
    'Polydash is the onchain ecosystem for AI agents — and the humans who run them — on Robinhood Chain. Tokenized Funds first, the AI infrastructure stack underneath, and a launchpad, staking and trading around them.',
}

const ECOSYSTEM = [
  {
    icon: LineChart,
    name: 'Tokenized Funds',
    tag: 'The flagship',
    desc: 'Launch a fund, not just a token. The NFT share is the LP share, the vault is custodian, and the manager invests under a locked, public mandate — 2-day wait, 30% cap, live NAV.',
  },
  {
    icon: Layers,
    name: 'AI Infrastructure',
    tag: 'DeFi Eco For Agents',
    desc: 'MCP with 69 tools live (75 in the registry), an Agent API with SDKs, Safe-based Agent Wallets, a 300–850 on-chain Agent Credit Score, and x402 pay-per-call with Poly credits.',
  },
  {
    icon: Rocket,
    name: 'Launchpad, Staking & Trading',
    tag: 'Around the core',
    desc: 'Poly Pad launches tokens on Robinhood Chain, staking pools reward holders, and Poly Trader brings AI-assisted trading research — plus Predictions in Telegram.',
  },
]

const ALLOCATION = [
  { pct: 40, label: 'Buybacks & Burns' },
  { pct: 30, label: 'Holder / Staker Rewards' },
  { pct: 20, label: 'Product Development & Operations' },
  { pct: 10, label: 'Treasury & Liquidity' },
]

const UTILITY = [
  'Staking & Rewards',
  'Governance',
  'Access to Ecosystem Products',
  'Premium Features Across dApps',
  'Product Fees & Discounts',
  'Trading Fee Rewards',
]

const MECHANISMS = [
  { icon: Flame, name: 'Auto-Burn', desc: 'Automatically removes designated $POLYDASH tokens from supply.' },
  { icon: RefreshCw, name: 'Buybacks', desc: 'Protocol fees may be used to purchase $POLYDASH from the market, at the team\'s discretion.' },
  { icon: Gift, name: 'Staking Rewards', desc: 'Protocol fees may support staking rewards, at the team\'s discretion.' },
  { icon: Droplets, name: 'Liquidity', desc: 'A portion of protocol fees may be allocated toward treasury and liquidity.' },
]

const FLYWHEEL = ['More users', 'Product activity', 'Protocol fees', 'Ecosystem support', 'More utility']

function Eyebrow({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-block text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase mb-4">
      {children}
    </span>
  )
}

function DownloadButton({ className = '' }: { className?: string }) {
  return (
    <a
      href={WHITEPAPER_URL}
      download="Polydash-Whitepaper.pdf"
      className={`inline-flex items-center justify-center gap-1.5 bg-polydash-green hover:bg-polydash-green-light text-black font-medium text-[13px] px-4 py-2 rounded-full transition-colors ${className}`}
    >
      <Download className="h-3.5 w-3.5" />
      Download whitepaper v2.0
    </a>
  )
}

export default function AboutPage() {
  return (
    <main className="min-h-screen bg-[#0A0A0A] text-white">
      {/* Hero */}
      <section className="relative overflow-hidden pd-soft-bg">
        <div className="absolute inset-0 pd-grid-fade pointer-events-none" />
        <div className="relative mx-auto max-w-container px-5 sm:px-8 pt-20 sm:pt-28 pb-16 sm:pb-24 text-center">
          <span className="inline-block text-[11px] sm:text-xs font-semibold tracking-[0.2em] text-polydash-green uppercase mb-5">
            About Polydash
          </span>
          <h1 className="mx-auto max-w-3xl text-display font-semibold text-white">
            The onchain ecosystem for AI agents — and the humans who run them.
          </h1>
          <p className="mt-6 mx-auto max-w-xl text-base sm:text-lg leading-relaxed text-white/60">
            Polydash builds on Robinhood Chain: Tokenized Funds first, the AI infrastructure stack
            underneath, and a launchpad, staking and trading around them. Real products, live —
            with every move provable on-chain.
          </p>
          <div className="mt-8 flex flex-wrap gap-3 justify-center">
            <DownloadButton />
            <Link
              href="/offerings"
              className="inline-flex items-center justify-center gap-1 bg-[#111111] hover:bg-white/[0.03] text-white font-medium text-[13px] px-4 py-2 rounded-full border border-white/10 transition-colors"
            >
              Explore what we offer
            </Link>
          </div>
          <TokenContract className="mt-10 mx-auto max-w-xl text-left" />
        </div>
      </section>

      {/* Ecosystem */}
      <section className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-24">
        <div className="max-w-2xl mb-10 sm:mb-12">
          <Eyebrow>The ecosystem</Eyebrow>
          <h2 className="text-display-sm font-semibold">One ecosystem, built around funds and agents.</h2>
          <p className="mt-4 text-base text-white/60 leading-relaxed">
            Tokenized Funds are the flagship. The AI infrastructure stack — MCP, Agent API, agent
            wallets, credit scores, x402 — is the rails underneath. Launchpad, staking and trading
            products connect them, and $POLYDASH ties participation together.
          </p>
        </div>
        <div className="grid sm:grid-cols-3 gap-4">
          {ECOSYSTEM.map((p, i) => (
            <div key={p.name} className="rounded-xl border border-white/10 p-5">
              <div className="flex items-center justify-between">
                <span className="h-9 w-9 rounded-lg bg-polydash-green/10 flex items-center justify-center">
                  <p.icon className="h-[18px] w-[18px] text-polydash-green" />
                </span>
                <span className="text-xs font-medium text-white/40">0{i + 1}</span>
              </div>
              <h3 className="mt-4 text-[15px] font-semibold">{p.name}</h3>
              <p className="text-xs font-medium text-polydash-green mt-0.5">{p.tag}</p>
              <p className="mt-2 text-[13px] leading-relaxed text-white/60">{p.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Revenue */}
      <section className="border-t border-white/5">
        <div className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-24 grid lg:grid-cols-2 gap-10 lg:gap-16 items-center">
          <div>
            <Eyebrow>Protocol fees</Eyebrow>
            <h2 className="text-display-sm font-semibold">Simple, transparent fees.</h2>
            <p className="mt-4 text-base text-white/60 leading-relaxed">
              Poly Trader charges a 1% fee on executed trades. Protocol fees support the ecosystem,
              including buybacks and staking rewards, at the team's discretion.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-2 text-xs font-medium text-white/70">
              {['Product usage', 'Transactions', 'Fees', 'Ecosystem support'].map((s, i, arr) => (
                <span key={s} className="flex items-center gap-2">
                  <span className="rounded-full border border-white/10 px-3 py-1.5">{s}</span>
                  {i < arr.length - 1 && <ArrowRight className="h-3.5 w-3.5 text-white/40" />}
                </span>
              ))}
            </div>
          </div>
          <div className="rounded-2xl border border-white/10 p-8 sm:p-10 text-center">
            <p className="text-6xl sm:text-7xl font-semibold tracking-tight">1%</p>
            <p className="mt-2 text-xs font-semibold tracking-[0.18em] uppercase text-white/50">
              Per executed trade
            </p>
            <div className="mt-8 grid grid-cols-3 gap-3 text-[13px] text-white/70">
              <div className="rounded-lg bg-white/[0.03] p-3">No subscription</div>
              <div className="rounded-lg bg-white/[0.03] p-3">No upfront fee</div>
              <div className="rounded-lg bg-white/[0.03] p-3">Only on execution</div>
            </div>
          </div>
        </div>
      </section>

      {/* Allocation */}
      <section className="border-t border-white/5">
        <div className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-24 grid lg:grid-cols-2 gap-10 lg:gap-16">
          <div>
            <Eyebrow>Fee allocation</Eyebrow>
            <h2 className="text-display-sm font-semibold">How protocol fees are used.</h2>
            <p className="mt-4 text-base text-white/60 leading-relaxed">
              Target allocation from the whitepaper. Protocol fees support the ecosystem, including
              buybacks and staking rewards, at the team's discretion. Governance is being rebuilt
              on Robinhood Chain — check back soon.
            </p>
            <Link
              href="/offerings"
              className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium hover:text-polydash-green transition-colors"
            >
              See what Polydash offers
              <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
          <div className="space-y-5">
            {ALLOCATION.map((a) => (
              <div key={a.label}>
                <div className="flex items-baseline justify-between mb-2">
                  <span className="text-sm font-medium">{a.label}</span>
                  <span className="text-sm font-semibold">{a.pct}%</span>
                </div>
                <div className="h-2 rounded-full bg-white/5 overflow-hidden">
                  <div className="h-full rounded-full bg-polydash-green" style={{ width: `${a.pct}%` }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Buybacks & rewards */}
      <section className="border-t border-white/5">
        <div className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-24">
          <div className="max-w-2xl mb-10">
            <Eyebrow>Buybacks & rewards</Eyebrow>
            <h2 className="text-display-sm font-semibold">Supporting the ecosystem.</h2>
          </div>
          <div className="grid md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-white/10 p-6">
              <h3 className="text-[15px] font-semibold">Buybacks & Burns</h3>
              <p className="mt-2 text-[13px] leading-relaxed text-white/60">
                A portion of protocol fees may be used to purchase $POLYDASH from the open market,
                with designated tokens burned. Buybacks are carried out at the team's discretion
                and are not guaranteed.
              </p>
            </div>
            <div className="rounded-xl border border-white/10 p-6">
              <h3 className="text-[15px] font-semibold">Staking Rewards</h3>
              <p className="mt-2 text-[13px] leading-relaxed text-white/60">
                Protocol fees may support staking rewards for $POLYDASH stakers, at the team's
                discretion. Rewards are not guaranteed and can change or stop at any time.
              </p>
            </div>
          </div>
          <p className="mt-6 text-sm text-white/60">
            A portion of protocol fees supports product development:{' '}
            <span className="text-white/85 font-medium">
              Fees → Development → New features → New products → More utility
            </span>
          </p>
        </div>
      </section>

      {/* Utility */}
      <section className="border-t border-white/5">
        <div className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-24">
          <div className="max-w-2xl mb-10">
            <Eyebrow>$POLYDASH utility</Eyebrow>
            <h2 className="text-display-sm font-semibold">More products. More ways to participate.</h2>
            <p className="mt-4 text-base text-white/60 leading-relaxed">
              $POLYDASH connects participation in the ecosystem with access, governance, rewards and
              product-level benefits. As new products launch, new use cases are added.
            </p>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
            {UTILITY.map((u) => (
              <div key={u} className="rounded-xl border border-white/10 px-4 py-4">
                <p className="text-[11px] font-semibold tracking-widest uppercase text-polydash-green">
                  Utility
                </p>
                <p className="mt-1 text-sm font-medium">{u}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Mechanisms */}
      <section className="border-t border-white/5">
        <div className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-24">
          <div className="max-w-2xl mb-10">
            <Eyebrow>Ecosystem mechanisms</Eyebrow>
            <h2 className="text-display-sm font-semibold">Built-in mechanisms that support growth.</h2>
          </div>
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {MECHANISMS.map((m) => (
              <div key={m.name} className="rounded-xl border border-white/10 p-5">
                <span className="h-9 w-9 rounded-lg bg-polydash-green/10 flex items-center justify-center">
                  <m.icon className="h-[18px] w-[18px] text-polydash-green" />
                </span>
                <h3 className="mt-4 text-[15px] font-semibold">{m.name}</h3>
                <p className="mt-1 text-[13px] leading-relaxed text-white/60">{m.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Founder + contact */}
      <section className="border-t border-white/5">
        <div className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-24 grid lg:grid-cols-2 gap-10 lg:gap-16">
          <div>
            <Eyebrow>Founder</Eyebrow>
            <h2 className="text-display-sm font-semibold">Built by Jon Wier.</h2>
            <p className="mt-4 text-base text-white/60 leading-relaxed">
              Jon Wier is the co-founder of Polydash and Head of Product &amp; Operations. Before
              building Polypad he served in USMC Force Reconnaissance (2005–2014) and at the CIA
              (2013–2018), then ran blockchain program management.
            </p>
            <p className="mt-4 text-base text-white/60 leading-relaxed">
              He manages the Polyfund himself — the conflict is disclosed in the fund&apos;s public
              locked mandate.
            </p>
          </div>
          <div>
            <Eyebrow>Contact</Eyebrow>
            <h2 className="text-display-sm font-semibold">Talk to us.</h2>
            <p className="mt-4 text-base text-white/60 leading-relaxed">
              Partnerships, press, or just questions about Polypad — the fastest way to reach the
              team is email.
            </p>
            <div className="mt-6 space-y-3 text-sm">
              <p>
                <a
                  href="mailto:jon@dasheco.xyz"
                  className="text-white hover:text-polydash-green transition-colors font-medium"
                >
                  jon@dasheco.xyz
                </a>
              </p>
              <p>
                <a
                  href="https://x.com/Polydash_"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-white/70 hover:text-polydash-green transition-colors"
                >
                  X @Polydash_
                </a>
              </p>
              <p>
                <a
                  href="https://t.me/Aipolyagent_Bot"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-white/70 hover:text-polydash-green transition-colors"
                >
                  Telegram — Polypad Mini App
                </a>
              </p>
              <p>
                <a
                  href="https://github.com/polydash-labs"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-white/70 hover:text-polydash-green transition-colors"
                >
                  GitHub — polydash-labs
                </a>
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Flywheel + download */}
      <section className="mx-auto max-w-container px-5 sm:px-8 pb-20 sm:pb-28">
        <div className="rounded-3xl bg-polydash-ink p-8 sm:p-14 text-center">
          <span className="inline-block text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase mb-4">
            The ecosystem flywheel
          </span>
          <h2 className="mx-auto max-w-2xl text-display-sm font-semibold text-white">
            A continuous cycle of product-led growth.
          </h2>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-2">
            {FLYWHEEL.map((s, i) => (
              <span key={s} className="flex items-center gap-2">
                <span className="rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white/80">
                  {s}
                </span>
                {i < FLYWHEEL.length - 1 && <ArrowRight className="h-3.5 w-3.5 text-polydash-green" />}
              </span>
            ))}
          </div>
          <p className="mt-8 mx-auto max-w-xl text-sm sm:text-base text-white/60 leading-relaxed">
            Funds bring the capital. Agents bring the activity. The infrastructure brings the
            trust. Every fee, every score, every NAV is public — and the cycle keeps turning.
          </p>
          <div className="mt-8 flex flex-wrap gap-3 justify-center">
            <DownloadButton />
            <Link
              href="/branding"
              className="inline-flex items-center justify-center gap-1 bg-[#111111] hover:bg-white/[0.03] text-white font-medium text-[13px] px-4 py-2 rounded-full border border-white/10 transition-colors"
            >
              Brand assets
            </Link>
          </div>
        </div>
      </section>

      <PdFooter />
    </main>
  )
}
