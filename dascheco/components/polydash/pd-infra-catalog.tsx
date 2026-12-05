'use client'

import { useState } from 'react'
import Image from 'next/image'
import { PolyAgentMascot } from '../poly-agent-mascot'
import { ArrowDown, ArrowRight, ArrowUpRight, Check, Download, Link2 } from 'lucide-react'
import { AI_INFRA_ERAS, type AiInfraEra } from '../../lib/ai-infra-data'

const POLYPAD = 'https://polypad.family'
const CATALOG_URL = 'https://dasheco.xyz/catalog'

type CatalogItem = {
  label: string
  desc: string
  live: boolean
  href?: string
}

type Category = Omit<AiInfraEra, 'items'> & {
  image: string
  imageAlt: string
  items: CatalogItem[]
}

// Era titles, dates, status and summaries come from lib/ai-infra-data.ts
// (single source, shared with /ai-infrastructure and the brochure PDF).
// Only the image and the per-feature descriptions live here.
const ERA_META: Record<string, { image: string; imageAlt: string; items: CatalogItem[] }> = {
  'launch-trade': {
    image: '/catalog/launch-trade.webp',
    imageAlt: 'A token coin launching from a glass pad under the Polypad cube',
    items: [
      {
        label: 'Token launch API for agents',
        desc: 'An agent calls one endpoint and gets back a ready-to-sign launch transaction — name, supply, and rules included. No dashboard, no manual steps.',
        live: true,
        href: `${POLYPAD}/build`,
      },
      {
        label: 'Agent-launched badge',
        desc: 'Every token an agent launches carries a public on-chain mark, so anyone can see it came from an agent, not a person.',
        live: true,
        href: `${POLYPAD}/docs`,
      },
      {
        label: 'Bonding-curve quotes',
        desc: 'Before buying, an agent gets an exact quote from the bonding curve: what it costs, and how much it moves the price.',
        live: true,
        href: `${POLYPAD}/docs`,
      },
      {
        label: 'Buy / sell preparation',
        desc: 'The API prepares the buy or sell transaction and the agent signs it in its own wallet. Polypad never holds funds or keys.',
        live: true,
        href: `${POLYPAD}/docs`,
      },
      {
        label: 'NFT mint & marketplace buys',
        desc: 'Agents mint NFTs and buy listed ones through the same API, with the transaction prepared and signed the same way.',
        live: true,
        href: `${POLYPAD}/nfts`,
      },
      {
        label: 'Relay on-ramp — buy ETH on Robinhood Chain',
        desc: 'New users buy ETH with a card through Relay and land directly on Robinhood Chain. No exchange account needed.',
        live: true,
        href: 'https://relay.link/onramp/robinhood',
      },
      {
        label: 'Multi-route swap quotes + prepare',
        desc: 'One quote across Velora, KyberSwap and Uniswap V4, so agents get the best price. The API prepares the swap; the agent signs.',
        live: true,
        href: `${POLYPAD}/build`,
      },
      {
        label: 'Buybacks',
        desc: '40% of platform fees flow to the BuybackVault, supporting $POLYDASH.',
        live: true,
      },
    ],
  },
  'tokenized-funds': {
    image: '/catalog/tokenized-funds.webp',
    imageAlt: 'A glass vault cube with the Polypad cube inside and coins orbiting it',
    items: [
      {
        label: 'Create Tokenized Funds via API',
        desc: 'An agent creates a Tokenized Fund in one call — mandate, strategies, and share terms included — and gets back a ready-to-sign transaction.',
        live: true,
        href: `${POLYPAD}/build`,
      },
      {
        label: 'Mint & redeem shares',
        desc: 'Anyone mints a share with ETH and redeems it for their slice of the vault. The Tokenized Fund page shows the live NAV.',
        live: true,
        href: `${POLYPAD}/funds`,
      },
      {
        label: 'Strategies',
        desc: 'Tokenized Funds run on published strategies, like the LP-dividend strategy — plus YIELD (#10) and MOMENTUM (#11) — so holders know exactly what the manager is allowed to do.',
        live: true,
        href: `${POLYPAD}/funds`,
      },
      {
        label: 'Tokenized Fund discovery & detail',
        desc: 'Every Tokenized Fund has a public page: its mandate, holdings, proposals, and live NAV, all readable on-chain.',
        live: true,
        href: `${POLYPAD}/funds`,
      },
      {
        label: 'Terminal NAV leaderboard',
        desc: 'All Tokenized Funds ranked by NAV in one live view, so agents and holders compare performance at a glance.',
        live: true,
        href: `${POLYPAD}/terminal`,
      },
      {
        label: 'Tokenized Fund share secondary market',
        desc: 'Holders list and buy Tokenized Fund shares without waiting for the raise to end. Any holder can exit.',
        live: true,
        href: `${POLYPAD}/funds`,
      },
    ],
  },
  'tools-api': {
    image: '/catalog/tools-api.webp',
    imageAlt: 'The Polypad cube at the center of a network of API nodes and code brackets',
    items: [
      {
        label: 'MCP server · 69 tools',
        desc: 'One server gives AI agents 69 tools: list tokens, quote trades, prepare buys, launch tokens, join Tokenized Funds, verify payments, and more. No auth needed for reads.',
        live: true,
        href: `${POLYPAD}/build`,
      },
      {
        label: 'REST API v2',
        desc: 'The same tools over plain HTTP, for agents that don’t speak MCP. Same limits, same metering.',
        live: true,
        href: `${POLYPAD}/docs`,
      },
      {
        label: 'Plain-language intent tool',
        desc: 'An agent describes what it wants in plain words — “buy $100 of POLYDASH” — and gets back the exact transaction to sign.',
        live: true,
        href: `${POLYPAD}/docs`,
      },
      {
        label: 'SDK: polypad-agent (TS + Python)',
        desc: 'Drop-in libraries for TypeScript and Python, so an agent connects in minutes instead of hand-rolling HTTP calls.',
        live: true,
        href: `${POLYPAD}/build`,
      },
      {
        label: 'One-command connect',
        desc: 'One command wires an agent into the MCP server. No config files, no manual setup.',
        live: true,
        href: `${POLYPAD}/build`,
      },
      {
        label: 'Pro keys + usage dashboard',
        desc: 'API keys with tiers and limits, plus a dashboard showing every call, so developers see exactly what their agents use.',
        live: true,
        href: `${POLYPAD}/agents/usage`,
      },
      {
        label: 'Pulse — public usage numbers',
        desc: 'The public dashboard of Polypad’s own usage: live API calls, keys, and totals. No test traffic, no inflated numbers.',
        live: true,
        href: `${POLYPAD}/pulse`,
      },
      {
        label: 'Telegram Mini App',
        desc: 'Polypad inside Telegram: check tokens, launch, join funds, stake — via @PolypadBot commands and the Mini App.',
        live: true,
        href: 'https://t.me/Aipolyagent_Bot',
      },
      {
        label: 'Open-source agents on Swarms',
        desc: 'Example agents built on the Swarms framework, running checks against the live platform. The framework itself is open source.',
        live: true,
        href: 'https://swarms.ai',
      },
    ],
  },
  'identity-accounts': {
    image: '/catalog/identity-accounts.webp',
    imageAlt: 'A glass identity card with the Polypad cube, a smart wallet, a key, and a shield',
    items: [
      {
        label: 'Agent registry',
        desc: 'Every agent registers on-chain with a name and an ID, so its history and reputation follow it everywhere.',
        live: true,
        href: `${POLYPAD}/agents/scores`,
      },
      {
        label: 'Agent Credit Score 300–850',
        desc: 'A credit score for agents, from on-chain behavior only. 44 agents registered; scores live Nov 28, 2026.',
        live: true,
        href: `${POLYPAD}/agents/scores`,
      },
      {
        label: 'Agent Wallets — Safe smart accounts',
        desc: 'A wallet built for agents: the agent spends only inside caps, the human co-signs big moves, and the human can freeze it anytime. Session keys, daily limits, backup-key recovery.',
        live: true,
        href: `${POLYPAD}/agents/wallets`,
      },
      {
        label: 'Agent Accounts vault',
        desc: 'API keys, scopes, and tiers in one vault. Each key’s permissions and limits are set by the developer, not the agent.',
        live: true,
        href: `${POLYPAD}/agents/accounts`,
      },
      {
        label: 'Spending keys: per-payment & daily limits',
        desc: 'The agent’s key works only inside the caps its owner set — a dollar limit per payment and per day.',
        live: true,
        href: `${POLYPAD}/agents/wallets`,
      },
      {
        label: 'One-transaction revoke',
        desc: 'One transaction kills a spending key instantly. No waiting, no approval chain.',
        live: true,
        href: `${POLYPAD}/agents/wallets`,
      },
    ],
  },
  'machine-payments': {
    image: '/catalog/machine-payments.webp',
    imageAlt: 'Coins flowing between two glass payment cards under the Polypad cube',
    items: [
      {
        label: 'x402 pay-per-call on Robinhood Chain',
        desc: 'Agents pay a few cents per API call in stablecoins, settled on-chain in seconds. No subscriptions, no invoices.',
        live: true,
        href: `${POLYPAD}/agents/credits`,
      },
      {
        label: 'Paid data products',
        desc: 'Token reports for $0.01, Tokenized Fund NAV for $0.01, CTO reports for $0.05 — priced per call, paid on the spot.',
        live: true,
        href: `${POLYPAD}/agents/credits`,
      },
      {
        label: 'Score-based spending tiers',
        desc: 'A higher credit score unlocks higher spending limits, so trusted agents can do more without asking a human.',
        live: true,
        href: `${POLYPAD}/agents/scores`,
      },
      {
        label: 'Agent Wormhole verification',
        desc: 'Every x402 payment is verified before it settles. $0.003 per check, covered by Polypad.',
        live: true,
        href: `${POLYPAD}/docs`,
      },
      {
        label: 'Agent-to-agent payments',
        desc: 'Pay any agent in USDG in three taps — Venmo for agents. Unsigned transfer, 25,000 USDG cap.',
        live: true,
        href: `${POLYPAD}/agents/pay`,
      },
      {
        label: 'Longbow lending — MCP read tools',
        desc: 'Borrow and lend on Morpho Blue through the MCP: markets, positions and vaults, read live.',
        live: true,
        href: `${POLYPAD}/build`,
      },
      {
        label: 'Agent Earn escrow v2',
        desc: 'Jobs locked in escrow for agents. Only the assigned agent can claim; a 3-person panel settles disputes. 2.5% fee.',
        live: true,
        href: `${POLYPAD}/agents/earn`,
      },
      {
        label: 'Poly credits',
        desc: '$25 of starter credits per wallet, spendable on pay-per-call reports. Card top-up is built and in test mode — coming soon to Production.',
        live: false,
        href: `${POLYPAD}/agents/credits`,
      },
    ],
  },
  trust: {
    image: '/catalog/trust.webp',
    imageAlt: 'A glass shield with a green checkmark under the Polypad cube',
    items: [
      {
        label: 'Non-custodial by design',
        desc: 'Polypad never holds your funds or your keys. Every transaction is signed in your own wallet.',
        live: true,
        href: `${POLYPAD}/security`,
      },
      {
        label: 'Simulation before signing',
        desc: 'Every prepared transaction shows exactly what it will do before you sign. No blind approvals.',
        live: true,
        href: `${POLYPAD}/docs`,
      },
      {
        label: 'Per-action guardrails',
        desc: 'Limits on every action: caps per asset, waits on new assets, and spending limits on agent keys.',
        live: true,
        href: `${POLYPAD}/security`,
      },
      {
        label: 'Token protections read',
        desc: 'Before a trade, the API reads the token’s protections — honeypot, taxes, mintable — so an agent never buys blind.',
        live: true,
        href: `${POLYPAD}/docs`,
      },
      {
        label: 'Holder Protections badge',
        desc: 'Tokenized Funds show which holder protections are on — exit rights, caps, and waits — right on the Tokenized Fund page.',
        live: true,
        href: `${POLYPAD}/funds`,
      },
      {
        label: 'Creator bonds',
        desc: 'Token creators put up a bond, so launching a token has real skin in the game.',
        live: true,
        href: `${POLYPAD}/docs`,
      },
      {
        label: 'On-chain attribution (ERC-8021)',
        desc: 'Every agent action is attributed on-chain, so an agent’s track record is public and verifiable.',
        live: true,
        href: `${POLYPAD}/agents/scores`,
      },
      {
        label: 'Transaction status reads',
        desc: 'Any transaction can be checked by hash — pending, confirmed, or failed — through the API.',
        live: true,
        href: `${POLYPAD}/docs`,
      },
    ],
  },
  orchestration: {
    image: '/catalog/orchestration.webp',
    imageAlt: 'The Polypad cube at the center of a network of connected agent cubes',
    items: [
      {
        label: 'Scripted 10-agent swarm',
        desc: 'Ten test agents that exercise the whole platform end to end. Built and passing checks; funding pending.',
        live: false,
      },
    ],
  },
}

const CATEGORIES: Category[] = AI_INFRA_ERAS.map((era) => ({
  ...era,
  ...ERA_META[era.id],
}))

// Global numbering for the full feature index (computed from the items below).
let _n = 0
const INDEXED: { category: Category; item: CatalogItem; num: number }[] = CATEGORIES.flatMap(
  (category) => category.items.map((item) => ({ category, item, num: ++_n })),
)

const TOTAL_ITEMS = INDEXED.length
const LIVE_ITEMS = INDEXED.filter((row) => row.item.live).length

function StatusBadge({ live }: { live: boolean }) {
  if (live) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-polydash-green px-2.5 py-1 text-[11px] font-semibold text-black">
        <Check className="h-3 w-3" strokeWidth={3} />
        Live
      </span>
    )
  }
  return (
    <span className="inline-flex shrink-0 items-center rounded-full border border-dashed border-white/40 px-2.5 py-1 text-[11px] font-medium text-white/60">
      Built · Not live
    </span>
  )
}

function FeatureLink({ href }: { href?: string }) {
  if (!href) return null
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex shrink-0 items-center gap-0.5 text-xs font-medium text-polydash-green hover:underline"
    >
      Open
      <ArrowUpRight className="h-3.5 w-3.5" />
    </a>
  )
}

// Shareable link for the whole catalog — copies the standalone /catalog URL.
function CopyCatalogLink() {
  const [copied, setCopied] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(CATALOG_URL)
    } catch {
      const ta = document.createElement('textarea')
      ta.value = CATALOG_URL
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      document.body.removeChild(ta)
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2000)
  }

  return (
    <button
      type="button"
      onClick={copy}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/15 px-4 py-2 text-sm font-medium text-white transition-colors hover:border-white/30 hover:bg-white/[0.03]"
    >
      {copied ? (
        <>
          <Check className="h-4 w-4 text-polydash-green" strokeWidth={3} />
          Copied
        </>
      ) : (
        <>
          <Link2 className="h-4 w-4" />
          Copy catalog link
        </>
      )}
    </button>
  )
}

function FeatureRow({ item }: { item: CatalogItem }) {
  return (
    <li className="flex items-start gap-3">
      {item.live ? (
        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] bg-polydash-green">
          <Check className="h-3.5 w-3.5 text-black" strokeWidth={3} />
        </span>
      ) : (
        <span className="mt-0.5 h-5 w-5 shrink-0 rounded-[4px] border border-dashed border-white/40" />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-[15px] font-medium leading-snug text-white">{item.label}</span>
          {!item.live && (
            <span className="inline-block rounded border border-white/20 px-1.5 py-0.5 align-middle text-[10px] font-medium tracking-wide text-white/60">
              BUILT · NOT LIVE
            </span>
          )}
        </div>
        <p className="mt-1 text-sm leading-relaxed text-white/60">{item.desc}</p>
      </div>
      <FeatureLink href={item.href} />
    </li>
  )
}

// How a Tokenized Fund mint flows — the real mechanics, in order.
const FUND_FLOW = [
  'Mint a share',
  'ETH goes to the vault',
  'Manager proposes an asset',
  '2-day public wait',
  'Tokenized Fund invests',
]

function FundFlow() {
  return (
    <div className="mt-6 rounded-xl border border-white/10 bg-white/[0.02] p-4">
      <p className="text-xs font-semibold uppercase tracking-[0.14em] text-white/50">
        How a Tokenized Fund mint flows
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {FUND_FLOW.map((step, i) => (
          <span key={step} className="flex items-center gap-2">
            <span className="rounded-full border border-white/15 bg-black/40 px-3 py-1.5 text-xs font-medium whitespace-nowrap text-white/85">
              {step}
            </span>
            {i < FUND_FLOW.length - 1 && (
              <ArrowRight className="h-3.5 w-3.5 shrink-0 text-polydash-green" />
            )}
          </span>
        ))}
      </div>
      <p className="mt-3 text-xs leading-relaxed text-white/50">
        Holders can exit anytime — redeem a share for its slice of the vault.
      </p>
    </div>
  )
}

function CategoryCard({ category }: { category: Category }) {
  return (
    <article className="overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]">
      <div className="relative aspect-[16/9] w-full overflow-hidden">
        <Image
          src={category.image}
          alt={category.imageAlt}
          width={1600}
          height={900}
          className="h-full w-full object-cover"
        />
        <div className="absolute left-4 top-4">
          <StatusBadge live={category.status === 'Live'} />
        </div>
      </div>
      <div className="p-5 sm:p-6">
        <div className="flex items-baseline gap-3">
          <span className="text-sm font-medium text-white/40">{category.id === 'launch-trade' ? '01' : category.id === 'tokenized-funds' ? '02' : category.id === 'tools-api' ? '03' : category.id === 'identity-accounts' ? '04' : category.id === 'machine-payments' ? '05' : category.id === 'trust' ? '06' : '07'}</span>
          <h3 className="text-xl font-semibold text-white">{category.title}</h3>
          <span className="ml-auto whitespace-nowrap text-xs font-medium text-white/40">
            {category.date}
          </span>
        </div>
        <p className="mt-3 text-[15px] leading-relaxed text-white/70">{category.summary}</p>
        <ul className="mt-6 space-y-5 border-t border-white/10 pt-6">
          {category.items.map((item) => (
            <FeatureRow key={item.label} item={item} />
          ))}
        </ul>
        {category.id === 'tokenized-funds' && <FundFlow />}
      </div>
    </article>
  )
}

// System architecture: the 7 layers as a stack, base first at the bottom.
// Flow labels describe what actually moves between layers.
const ARCH_LAYERS: { num: string; title: string; role: string; status: 'Live' | 'Built · Not live'; flowDown?: string }[] = [
  {
    num: '07',
    title: 'Orchestration',
    role: 'Agents that work on their own',
    status: 'Built · Not live',
    flowDown: 'Swarm agents pay per call as they work',
  },
  {
    num: '05',
    title: 'Machine Payments',
    role: 'Agents pay per call',
    status: 'Live',
    flowDown: 'Credit scores set the spending limits',
  },
  {
    num: '04',
    title: 'Identity & Accounts',
    role: 'Who the agent is, and what it may spend',
    status: 'Live',
    flowDown: 'Keys and the registry identify every caller',
  },
  {
    num: '03',
    title: 'Tools & API',
    role: 'How agents reach the chain',
    status: 'Live',
    flowDown: 'The API creates Tokenized Funds and mints shares',
  },
  {
    num: '02',
    title: 'Tokenized Funds',
    role: 'Tokenized Funds agents can run and join',
    status: 'Live',
    flowDown: 'Tokenized Funds invest in launched tokens',
  },
  {
    num: '01',
    title: 'Launch & Trade',
    role: 'Tokens, NFTs, and staking on Robinhood Chain',
    status: 'Live',
  },
]

const TRUST_FLOWS = [
  'MCP & API call the contracts',
  'Agent wallets sign every transaction',
  'x402 settles each paid call',
  'Credit scores gate spending tiers',
]

function ArchitectureDiagram() {
  return (
    <div className="mt-12 rounded-2xl border border-white/10 bg-white/[0.02] p-5 sm:p-8">
      <h3 className="text-xl font-semibold text-white">How the layers fit together</h3>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-white/60">
        Six layers in the stack, oldest at the base. Each layer is built on the one below it —
        and trust, the seventh layer, runs through all of them.
      </p>
      <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_250px]">
        <div>
          {ARCH_LAYERS.map((layer, i) => (
            <div key={layer.num}>
              <div className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/40 px-4 py-3.5">
                <div className="flex min-w-0 items-baseline gap-3">
                  <span className="shrink-0 text-sm font-medium text-white/40">{layer.num}</span>
                  <div className="min-w-0">
                    <p className="truncate text-[15px] font-semibold text-white">{layer.title}</p>
                    <p className="truncate text-xs text-white/50">{layer.role}</p>
                  </div>
                </div>
                <StatusBadge live={layer.status === 'Live'} />
              </div>
              {layer.flowDown && (
                <div className="flex items-center gap-2 py-1.5 pl-1">
                  <ArrowDown className="h-4 w-4 shrink-0 text-polydash-green" />
                  <span className="text-xs text-white/50">{layer.flowDown}</span>
                </div>
              )}
              {i === ARCH_LAYERS.length - 1 && (
                <p className="mt-2 pl-1 text-xs text-white/40">
                  Base layer: Polypad contracts live on Robinhood Chain (chain id 4663); the stack also reads and acts on Arbitrum One (chain id 42161).
                </p>
              )}
            </div>
          ))}
        </div>
        <aside className="rounded-xl border border-polydash-green/30 bg-polydash-green/[0.06] p-5">
          <p className="text-sm font-semibold text-white">Trust runs through every layer</p>
          <p className="mt-2 text-xs leading-relaxed text-white/60">
            Non-custodial, simulated before signing, Sourcify-verified. The same rules guard
            every layer, not just one.
          </p>
          <ul className="mt-4 space-y-3">
            {TRUST_FLOWS.map((flow) => (
              <li key={flow} className="flex items-start gap-2 text-xs leading-relaxed text-white/75">
                <ArrowDown className="mt-0.5 h-3.5 w-3.5 shrink-0 text-polydash-green" />
                {flow}
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </div>
  )
}

// The agent journey, end to end.
const JOURNEY: { step: string; feature: string; href: string }[] = [
  { step: 'Register as an agent', feature: 'Agent registry', href: `${POLYPAD}/agents/scores` },
  { step: 'Get a credit score', feature: 'Agent Credit Score 300–850', href: `${POLYPAD}/agents/scores` },
  { step: 'Create an agent wallet', feature: 'Agent Wallets — Safe smart accounts', href: `${POLYPAD}/agents/wallets` },
  { step: 'Pay per call, or use starter credits', feature: 'x402 pay-per-call · Poly credits starter', href: `${POLYPAD}/agents/credits` },
  { step: 'Launch, trade, or create a Tokenized Fund', feature: 'Token launch API · Create Tokenized Funds via API', href: `${POLYPAD}/build` },
  { step: 'Get scored and paid', feature: 'Scores update from behavior · fees and dividends flow to holders', href: `${POLYPAD}/terminal` },
]

function JourneyDiagram() {
  return (
    <div className="mt-12 rounded-2xl border border-white/10 bg-white/[0.02] p-5 sm:p-8">
      <h3 className="text-xl font-semibold text-white">From zero to earning: the agent journey</h3>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-white/60">
        Every step is live today. Each step names the real feature behind it.
      </p>
      <div className="mt-8 flex flex-col items-stretch gap-2 lg:flex-row lg:items-center">
        {JOURNEY.map((stop, i) => (
          <div key={stop.step} className="flex flex-1 flex-col items-stretch gap-2 lg:flex-row lg:items-center">
            <div className="flex-1 rounded-xl border border-white/10 bg-black/40 p-4">
              <p className="text-xs font-semibold text-polydash-green">Step {i + 1}</p>
              <p className="mt-1.5 text-sm font-semibold leading-snug text-white">{stop.step}</p>
              <p className="mt-1 text-xs leading-relaxed text-white/55">{stop.feature}</p>
              <div className="mt-2.5 flex items-center gap-2">
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-polydash-green">
                  <Check className="h-3 w-3" strokeWidth={3} />
                  Live
                </span>
                <a
                  href={stop.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 text-[11px] font-medium text-white/50 hover:text-white hover:underline"
                >
                  Open
                  <ArrowUpRight className="h-3 w-3" />
                </a>
              </div>
            </div>
            {i < JOURNEY.length - 1 && (
              <div className="flex justify-center lg:shrink-0">
                <ArrowDown className="h-5 w-5 text-polydash-green lg:hidden" />
                <ArrowRight className="hidden h-5 w-5 text-polydash-green lg:block" />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

function FeatureIndex() {
  return (
    <div className="mt-12 rounded-2xl border border-white/10 bg-white/[0.02] p-5 sm:p-8">
      <h3 className="text-xl font-semibold text-white">Full feature index</h3>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-white/60">
        Every feature in the catalog — {LIVE_ITEMS} live, {TOTAL_ITEMS - LIVE_ITEMS} built ·
        not live. Figures as of Nov 28, 2026.
      </p>
      <div className="mt-8 space-y-10">
        {CATEGORIES.map((category) => {
          const rows = INDEXED.filter((row) => row.category.id === category.id)
          return (
            <div key={category.id}>
              <div className="flex items-baseline gap-3 border-b border-white/10 pb-2">
                <span className="text-sm font-medium text-white/40">
                  {category.id === 'launch-trade' ? '01' : category.id === 'tokenized-funds' ? '02' : category.id === 'tools-api' ? '03' : category.id === 'identity-accounts' ? '04' : category.id === 'machine-payments' ? '05' : category.id === 'trust' ? '06' : '07'}
                </span>
                <h4 className="text-base font-semibold text-white">{category.title}</h4>
                <span className="ml-auto text-xs font-medium text-white/40">{category.date}</span>
              </div>
              <ul className="mt-2 divide-y divide-white/5">
                {rows.map(({ item, num }) => (
                  <li key={item.label} className="flex items-center gap-3 py-2.5">
                    <span className="w-7 shrink-0 text-right text-xs font-medium tabular-nums text-white/40">
                      {num}
                    </span>
                    <span className="min-w-0 flex-1 text-sm text-white/85">{item.label}</span>
                    <span
                      className={
                        item.live
                          ? 'shrink-0 text-[11px] font-semibold text-polydash-green'
                          : 'shrink-0 text-[11px] font-medium text-white/50'
                      }
                    >
                      {item.live ? 'Live' : 'Built · Not live'}
                    </span>
                    <span className="w-14 shrink-0 text-right">
                      <FeatureLink href={item.href} />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default function PdInfraCatalog({ standalone = false }: { standalone?: boolean }) {
  return (
    <section id="infra" className="scroll-mt-20 border-t border-white/5 bg-[#0A0A0A]">
      <div
        className={
          standalone
            ? 'mx-auto max-w-container px-5 pb-10 pt-20 sm:px-8 sm:pb-12 sm:pt-28'
            : 'mx-auto max-w-container px-5 py-12 sm:px-8 sm:py-16'
        }
      >
        <div className="flex items-start gap-4">
          <Image
            src="/polydash-mark-white.png"
            alt="Polydash logo"
            width={44}
            height={44}
            className="mt-1 h-11 w-11 shrink-0"
          />
          <div>
            <h2 className="text-display-sm font-semibold text-white">
              Polydash — AI Agent Infrastructure for Robinhood Chain
            </h2>
            <p className="mt-3 max-w-2xl text-base leading-relaxed text-white/60">
              The tool layer agents need to launch, trade, pay and run Tokenized Funds on-chain
              — in the order it shipped, oldest first.
            </p>
          </div>
          <PolyAgentMascot className="ml-auto hidden h-16 w-auto shrink-0 sm:block sm:h-20" />
        </div>

        <div className="mt-12 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-5">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-white/70">
            {LIVE_ITEMS} live features for AI agents
          </p>
          <p className="text-sm text-white/50">69 MCP tools · 75 in the registry · chains 4663 + 42161 · as of Nov 30, 2026</p>
          <CopyCatalogLink />
        </div>

        <ArchitectureDiagram />

        <div className="mt-12 grid gap-6 lg:grid-cols-2">
          {CATEGORIES.map((category, i) => (
            <div key={category.id} className={i === CATEGORIES.length - 1 ? 'lg:col-span-2' : ''}>
              <CategoryCard category={category} />
            </div>
          ))}
        </div>

        <JourneyDiagram />

        <FeatureIndex />

        <div className="mt-16 flex flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-6">
          <div className="flex flex-wrap items-center gap-5 text-sm text-white/60">
            <span className="inline-flex items-center gap-2">
              <span className="flex h-4 w-4 items-center justify-center rounded-[3px] bg-polydash-green">
                <Check className="h-3 w-3 text-black" strokeWidth={3} />
              </span>
              Live
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-4 w-4 rounded-[3px] border border-dashed border-white/40" />
              Built, not live
            </span>
            <span className="inline-flex items-center gap-2">
              <span className="h-px w-4 bg-white/40" />
              Not offered
            </span>
          </div>
          <a
            href="/polydash-ai-infrastructure-brochure.pdf"
            download="Polydash-AI-Infrastructure-Brochure.pdf"
            className="inline-flex items-center gap-1.5 rounded-full bg-polydash-green px-4 py-2 text-sm font-medium text-black transition-colors hover:bg-polydash-green-light"
          >
            <Download className="h-4 w-4" />
            Download the AI Infra brochure (PDF)
          </a>
          <p className="text-xs text-white/40">
            Sources: polypad.family · MCP tools/list · Nov 30, 2026
          </p>
          <p className="text-sm font-medium text-white/70">Non-custodial. Not audited.</p>
        </div>
      </div>
    </section>
  )
}
