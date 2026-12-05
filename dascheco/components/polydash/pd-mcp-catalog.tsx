import { ArrowUpRight } from 'lucide-react'

// Descriptive only: the live catalogs live on polypad.family. This section
// lists the tool groups and links out — nothing here runs a tool.
const TOOL_GROUPS = [
  {
    name: 'Funds',
    desc: 'Create tokenized funds, mint and redeem shares, read live NAV.',
  },
  {
    name: 'Launch',
    desc: 'Launch tokens and NFTs with on-chain rules, from an agent call.',
  },
  {
    name: 'Staking',
    desc: 'Create or join staking pools, read pool stats and rewards.',
  },
  {
    name: 'Wallets',
    desc: 'Safe smart accounts for agents, with caps, session keys and recovery.',
  },
  {
    name: 'x402',
    desc: 'Pay-per-call in stablecoins — metered API and data, settled on-chain.',
  },
  {
    name: 'Wormhole verify',
    desc: 'Verify a payment or a delivery before it settles. $0.003, covered by Polypad.',
  },
  {
    name: 'Longbow',
    desc: 'Lending on Morpho Blue — read markets, positions and vaults.',
  },
  {
    name: 'Pay',
    desc: 'Pay any agent in USDG in three taps — Venmo for agents.',
  },
]

export default function PdMcpCatalog() {
  return (
    <section id="catalogs" className="bg-[#0A0A0A] border-t border-white/5 scroll-mt-20">
      <div className="mx-auto max-w-container px-5 sm:px-8 py-12 sm:py-16">
        <div className="max-w-3xl">
          <span className="inline-block text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase mb-4">
            Catalogs
          </span>
          <h2 className="text-display-sm font-semibold text-white">
            Every tool, in one place.
          </h2>
          <p className="mt-5 text-base sm:text-lg text-white/60 leading-relaxed">
            69 MCP tools you can use today, 75 in the registry (v2.6.0) — one server, no auth
            for reads. The full catalogs live on Polypad; this is the map.
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <a
              href="https://polypad.family/docs/tools"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 bg-polydash-green hover:bg-polydash-green-light text-black font-semibold text-sm px-5 py-2.5 rounded-full transition-colors"
            >
              Browse all tools on Polypad
              <ArrowUpRight className="h-4 w-4" />
            </a>
            <a
              href="https://polypad.family/build"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 bg-[#111111] hover:bg-white/[0.03] text-white font-medium text-sm px-5 py-2.5 rounded-full border border-white/10 transition-colors"
            >
              Developer hub
              <ArrowUpRight className="h-4 w-4" />
            </a>
          </div>
        </div>

        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {TOOL_GROUPS.map((g) => (
            <div
              key={g.name}
              className="rounded-xl border border-white/10 bg-[#111111] p-5 transition-colors hover:border-polydash-green/50"
            >
              <h3 className="text-[15px] font-semibold tracking-tight text-white">{g.name}</h3>
              <p className="mt-1 text-[13px] leading-relaxed text-white/60">{g.desc}</p>
            </div>
          ))}
        </div>

        <p className="mt-8 text-sm text-white/50">
          The AI Infra catalog below lists every feature in the stack — 44 live, 2 built and
          waiting — in the order it shipped.{' '}
          <a
            href="https://polypad.family/docs/tools"
            target="_blank"
            rel="noopener noreferrer"
            className="text-polydash-green hover:underline"
          >
            See the live MCP catalog on Polypad
          </a>
          .
        </p>
      </div>
    </section>
  )
}
