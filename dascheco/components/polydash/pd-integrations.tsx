/* eslint-disable @next/next/no-img-element */

// Integrations — descriptive only. Live integrations are labeled Live;
// in-progress ones are labeled In progress, never as live.
//
// Logos are the real official brand marks, bundled locally in
// public/integrations/ (never hotlinked):
// - Uniswap: UNI unicorn (cryptologos.cc)
// - ParaSwap: official app icon from paraswap.io
// - KyberSwap: official logo-dark wordmark from kyberswap.com
// - Agent Wormhole: official brand mark from agentwormhole.com
// - Robinhood: official feather mark (simple-icons)
// - Safe: official safe.global wordmark, white mono for the dark card
// - Longbow: official light mark from longbow.finance, cropped to the
//   visible glyph (the source file is mostly transparent padding) and
//   rendered large (h-12) so it reads at a glance
// - Privy: official mark (docs.privy.io favicon)
// - Coinbase: official wordmark (worldvectorlogo), white mono, rendered
//   small (h-6) — its 4.6:1 wordmark reads heavier than the other wordmarks
//   at the same height, so it gets one step down to sit with the pack
// - Bitget: official logo-light wordmark from bitget.com, white
// - Coinbase Wallet: official logo kit (coinbase-wallet-sdk repo), white wordmark
// Mono recolors (Safe, Coinbase, Bitget) are the official mark in white —
// the standard single-color treatment for a dark background. No logo was
// fabricated. Wordmark logos render wide; square marks render square.

type Integration = {
  name: string
  desc: string
  logo?: string
  wide?: boolean
  large?: boolean
  small?: boolean
}

const LIVE: Integration[] = [
  {
    name: 'Uniswap',
    desc: 'V4 swaps — the live quoter behind Polypad\u2019s swap quotes.',
    logo: '/integrations/uniswap.svg',
  },
  {
    name: 'ParaSwap',
    desc: 'Swaps via Velora / ParaSwap v5, keyless.',
    logo: '/integrations/paraswap.svg',
  },
  {
    name: 'KyberSwap',
    desc: 'Swap quotes and routing, live.',
    logo: '/integrations/kyberswap.svg',
    wide: true,
  },
  {
    name: 'Agent Wormhole',
    desc: 'Payment verification, live in the x402 settle path.',
    logo: '/integrations/wormhole.png',
  },
  {
    name: 'Robinhood Chain',
    desc: 'Polypad\u2019s first chain — chain ID 4663. Launches, funds, staking, and agent wallets live here.',
    logo: '/integrations/robinhood.svg',
  },
  {
    name: 'Arbitrum',
    desc: 'Polypad\u2019s second chain — Arbitrum One, chain ID 42161. Prices, quotes, swaps, agent pay, and Morpho lending reads live; tokenized funds and agent wallets coming soon.',
    logo: '/integrations/arbitrum.svg',
  },
  {
    name: 'Safe',
    desc: 'Agent wallets built on Safe smart accounts.',
    logo: '/integrations/safe.svg',
    wide: true,
  },
  {
    name: 'Longbow',
    desc: 'Lending markets on Morpho Blue — MCP read tools live.',
    logo: '/integrations/longbow.png',
    large: true,
  },
  {
    name: 'Privy',
    desc: 'Auth and embedded wallets for Polypad sign-in.',
    logo: '/integrations/privy.png',
  },
  {
    name: 'Coinbase',
    desc: 'x402 payments settled via the CDP facilitator on Base — $0.20 settled.',
    logo: '/integrations/coinbase.svg',
    wide: true,
    small: true,
  },
  {
    name: 'Bitget',
    desc: 'Bitget Wallet swaps, live — agents quote and prepare swaps through Bitget\u2019s aggregator, non-custodial, and Polypad is a Bitget partner, so agent volume attributes back to the ecosystem.',
    logo: '/integrations/bitget.svg',
    wide: true,
  },
]

const IN_PROGRESS: Integration[] = [
  {
    name: 'Coinbase Wallet',
    desc: 'Listing announced, still awaiting verification.',
    logo: '/integrations/coinbase-wallet.svg',
    wide: true,
  },
]

function Mark({ item }: { item: Integration }) {
  if (!item.logo) return null
  if (item.wide) {
    return (
      <img
        src={item.logo}
        alt={`${item.name} logo`}
        className={`${item.small ? 'h-6' : 'h-8'} w-auto max-w-[200px] shrink-0 object-contain`}
        loading="lazy"
      />
    )
  }
  return (
    <img
      src={item.logo}
      alt={`${item.name} logo`}
      className={`${item.large ? 'h-12 w-12' : 'h-10 w-10'} shrink-0 object-contain`}
      loading="lazy"
    />
  )
}

function Card({ item, live }: { item: Integration; live: boolean }) {
  return (
    <div
      className={`rounded-xl border bg-[#111111] p-5 ${
        live
          ? 'border-white/10 hover:border-polydash-green/50 transition-colors'
          : 'border-dashed border-white/20'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <Mark item={item} />
        {live ? (
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-polydash-green px-2.5 py-1 text-[11px] font-semibold text-black">
            Live
          </span>
        ) : (
          <span className="inline-flex shrink-0 items-center rounded-full border border-dashed border-white/40 px-2.5 py-1 text-[11px] font-medium text-white/60">
            In progress
          </span>
        )}
      </div>
      {/* Wide wordmarks already spell the name; square marks get the name below. */}
      {item.wide ? (
        <h3 className="sr-only">{item.name}</h3>
      ) : (
        <h3 className="mt-3 text-[15px] font-semibold tracking-tight text-white">{item.name}</h3>
      )}
      <p className="mt-1 text-[13px] leading-relaxed text-white/60">{item.desc}</p>
    </div>
  )
}

export default function PdIntegrations() {
  return (
    <section id="integrations" className="bg-[#0A0A0A] border-t border-white/5 scroll-mt-20">
      <div className="mx-auto max-w-container px-5 sm:px-8 py-12 sm:py-16">
        <div className="max-w-3xl">
          <span className="inline-block text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase mb-4">
            Integrations
          </span>
          <h2 className="text-display-sm font-semibold text-white">
            Built with the names you know.
          </h2>
          <p className="mt-5 text-base sm:text-lg text-white/60 leading-relaxed">
            Polypad plugs into the rails that already run crypto — swaps, wallets, lending,
            verification, and the chain itself. Live means live; anything still in progress
            says so.
          </p>
        </div>

        <h3 className="mt-12 text-sm font-semibold tracking-[0.18em] text-polydash-green uppercase">
          Live integrations
        </h3>
        <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {LIVE.map((item) => (
            <Card key={item.name} item={item} live />
          ))}
        </div>

        <h3 className="mt-12 text-sm font-semibold tracking-[0.18em] text-white/50 uppercase">
          In progress — coming soon, not live yet
        </h3>
        <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {IN_PROGRESS.map((item) => (
            <Card key={item.name} item={item} live={false} />
          ))}
        </div>
      </div>
    </section>
  )
}
