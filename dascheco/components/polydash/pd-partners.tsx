/* eslint-disable @next/next/no-img-element */

// One rolling banner: every integration first, then the collaborators.
// Jon (Nov 29): "we just need the 1 rolling banner with all integrations
// and added logos and names. Just use the first rolling banner only and
// add the new ones." The earlier two-row version (Collaborations +
// separate "MCP integrations" row) was collapsed into this single row.
//
// Honest labels (Jon's rule — never present an in-progress integration as
// live): Exa and Coinbase Wallet carry a small "Soon" pill. Exa's tool is
// built but waits on a free API key; Coinbase Wallet's listing is announced
// but unverified. Bitget went live Nov 30 — it carries a "Partner" pill:
// Polypad is a Bitget Wallet partner, swaps live, volume attributes back
// to the ecosystem.
//
// Logos are the real official brand marks, bundled locally in
// public/integrations/ and public/partners/ (never hotlinked). Invert
// treatment mirrors pd-integrations.tsx and the earlier marquee work:
// - White mono marks (Safe, Coinbase, Coinbase Wallet, Bitget, AlphaGrowth,
//   CoinMarketCap, Exa): noInvert.
// - Colored marks that read on black (Uniswap pink, ParaSwap orange
//   gradient, KyberSwap white+green, Robinhood lime, Longbow light,
//   Shopify green bag + white wordmark, Chainlink blue, Meta blue loop +
//   white wordmark, Slack colorful hash, Dune orange/blue icon,
//   Notion white box + black N, Gemini Exchange cyan symbol,
//   Google Gemini purple sparkle): noInvert.
// - Dark marks (Privy, Polymarket black logo, Wowearn, Zebec, Carbon,
//   Zesh, Optopia, Kraken near-black wordmark, Stripe near-black wordmark,
//   OpenAI black knot): inverted by the marquee.
// - Agent Wormhole: colored mark, reads on black as-is.
// - Dune: the full lockup's wordmark is dark gray and vanishes on black,
//   so the banner uses the official icon portion only (the marquee renders
//   the name "Dune" as text beside it).
// No logo was fabricated. The +10 MCP batch joined the banner Nov 29:
// Kraken, Shopify, Chainlink and OpenAI are live; Stripe, Meta Ads, Dune,
// Slack and Notion carry "Soon" until their keys land. The Gemini batch
// (v2.5.0) joined Nov 29: Gemini Exchange (keyless public markets, live)
// and Google Gemini (AI model backend, live). Gemini Exchange's mark is
// the official symbol cropped from the full lockup (Wikimedia Commons:
// "Gemini (digital currency exchange) logo.svg"); the black wordmark is
// omitted since the banner renders the name as text (same treatment as
// Dune). Banner is now 33 items.
// Arbitrum joined Nov 30: Polypad's second chain (42161) is live — prices,
// quotes, swaps, agent pay, and Morpho lending reads. Banner is now 34 items.

type BannerItem = {
  name: string
  src: string
  href: string
  noInvert?: boolean
  soon?: boolean
  label?: string
}

const BANNER_ITEMS: BannerItem[] = [
  // Live integrations (9)
  { name: 'Uniswap', src: '/integrations/uniswap.svg', href: 'https://uniswap.org', noInvert: true },
  { name: 'ParaSwap', src: '/integrations/paraswap.svg', href: 'https://paraswap.io', noInvert: true },
  { name: 'KyberSwap', src: '/integrations/kyberswap.svg', href: 'https://kyberswap.com', noInvert: true },
  { name: 'Agent Wormhole', src: '/integrations/wormhole.png', href: 'https://agentwormhole.com', noInvert: true },
  { name: 'Robinhood Chain', src: '/integrations/robinhood.svg', href: 'https://robinhood.com/chain', noInvert: true },
  { name: 'Arbitrum', src: '/integrations/arbitrum.svg', href: 'https://arbitrum.io', noInvert: true },
  { name: 'Safe', src: '/integrations/safe.svg', href: 'https://safe.global', noInvert: true },
  { name: 'Longbow', src: '/integrations/longbow.png', href: 'https://longbow.finance', noInvert: true },
  { name: 'Privy', src: '/integrations/privy.png', href: 'https://privy.io' },
  { name: 'Coinbase CDP', src: '/integrations/coinbase.svg', href: 'https://coinbase.com', noInvert: true },
  { name: 'Bitget', src: '/integrations/bitget.svg', href: 'https://bitget.com', noInvert: true, label: 'Partner' },
  // In progress (1)
  { name: 'Coinbase Wallet', src: '/integrations/coinbase-wallet.svg', href: 'https://www.coinbase.com/wallet', noInvert: true, soon: true },
  // MCP integrations (4)
  { name: 'AlphaGrowth', src: '/integrations/alphagrowth.svg', href: 'https://alphagrowth.io', noInvert: true },
  { name: 'CoinMarketCap', src: '/integrations/coinmarketcap.svg', href: 'https://coinmarketcap.com', noInvert: true },
  { name: 'Polymarket', src: '/integrations/polymarket.png', href: 'https://polymarket.com' },
  { name: 'Exa', src: '/integrations/exa.svg', href: 'https://exa.ai', noInvert: true, soon: true },
  // MCP integrations, batch 2 — the +10 (9 providers, 10 tools)
  // Live (4)
  { name: 'Kraken', src: '/integrations/kraken.svg', href: 'https://www.kraken.com' },
  { name: 'Shopify', src: '/integrations/shopify.svg', href: 'https://www.shopify.com', noInvert: true },
  { name: 'Chainlink', src: '/integrations/chainlink.png', href: 'https://chain.link', noInvert: true },
  { name: 'OpenAI', src: '/integrations/openai.png', href: 'https://openai.com' },
  // Key-gated (5)
  { name: 'Stripe', src: '/integrations/stripe.svg', href: 'https://stripe.com', soon: true },
  { name: 'Meta Ads', src: '/integrations/meta-ads.svg', href: 'https://www.meta.com/business/ads', noInvert: true, soon: true },
  { name: 'Dune', src: '/integrations/dune.png', href: 'https://dune.com', noInvert: true, soon: true },
  { name: 'Slack', src: '/integrations/slack.svg', href: 'https://slack.com', noInvert: true, soon: true },
  { name: 'Notion', src: '/integrations/notion.svg', href: 'https://www.notion.so', noInvert: true, soon: true },
  // Gemini batch — v2.5.0 (Nov 29): exchange markets + AI model backend (2)
  // Live (2)
  { name: 'Gemini Exchange', src: '/integrations/gemini.svg', href: 'https://www.gemini.com', noInvert: true },
  { name: 'Google Gemini', src: '/integrations/google-gemini.svg', href: 'https://gemini.google.com', noInvert: true },
  // Collaborators (7)
  { name: 'Wowearn', src: '/partners/wowearn-black.png', href: 'https://wowearn.com' },
  { name: 'Zebec', src: '/partners/zebec-black.png', href: 'https://zebec.io' },
  { name: 'Carbon', src: '/partners/carbon-black.png', href: 'https://carbon.xyz' },
  { name: 'Zesh', src: '/partners/zesh-black.png', href: 'https://zesh.ai' },
  { name: 'Optopia', src: '/partners/optopia-black.png', href: 'https://optopia.ai' },
  { name: 'SwarmsAI', src: '/partners/swarms.png', href: 'https://swarms.ai', noInvert: true },
  { name: 'Bevor AI', src: '/partners/bevor.png', href: 'https://bevor.io', noInvert: true },
]

function LogoRow({ hidden = false }: { hidden?: boolean }) {
  return (
    <div className="flex shrink-0 items-center gap-8 md:gap-12 pr-8 md:pr-12" aria-hidden={hidden}>
      {BANNER_ITEMS.map((p, i) => (
        <a
          key={`${p.name}-${i}`}
          href={p.href}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={
            hidden
              ? undefined
              : `${p.name}${p.soon ? ' (coming soon)' : ''}`
          }
          tabIndex={hidden ? -1 : undefined}
          className="flex shrink-0 items-center gap-2"
        >
          <img
            src={p.src}
            alt={hidden ? '' : `${p.name} logo`}
            className={`h-5 md:h-6 w-auto max-w-[130px] object-contain ${p.noInvert ? '' : 'invert'}`}
            loading="lazy"
          />
          <span className="text-sm md:text-base font-semibold text-white/70 whitespace-nowrap">
            {p.name}
          </span>
          {p.soon && (
            <span className="rounded-full border border-white/30 px-2 py-0.5 text-[10px] font-medium text-white/50 whitespace-nowrap">
              Soon
            </span>
          )}
          {p.label && (
            <span className="rounded-full border border-emerald-500/50 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300 whitespace-nowrap">
              {p.label}
            </span>
          )}
        </a>
      ))}
    </div>
  )
}

export default function PdPartners() {
  return (
    <div className="mt-12 sm:mt-14 flex flex-col items-center gap-4">
      <p className="text-[13px] md:text-[14px] text-white/50">Integrations &amp; collaborations</p>
      <div className="pd-marquee-mask relative w-full max-w-5xl overflow-hidden opacity-80">
        <div className="pd-marquee-track flex w-max">
          <LogoRow />
          <LogoRow hidden />
        </div>
      </div>
    </div>
  )
}
