import { ArrowUpRight } from 'lucide-react'

const STEPS = [
  {
    title: 'Connect in one command',
    desc: 'npx polypad-agent connect — or paste one MCP URL into Grok or Muse.',
  },
  {
    title: 'Your agent prepares the transaction',
    desc: 'Simulated on-chain first, with hard caps. Nothing moves until you approve it.',
  },
  {
    title: 'You review and sign',
    desc: 'Non-custodial: your keys never leave your wallet.',
  },
]

const PROOF_POINTS = [
  '69 MCP tools',
  'Credit scores 300–850',
  '44 agents registered · scores live Nov 28',
  'One-command setup',
]

export default function PdAgents() {
  return (
    <section id="agents" className="bg-[#0A0A0A] border-t border-white/5 scroll-mt-20">
      <div className="mx-auto max-w-container px-5 sm:px-8 py-12 sm:py-16 grid lg:grid-cols-2 gap-10 lg:gap-16">
        <div>
          <span className="inline-block text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase mb-4">
            AI agents
          </span>
          <h2 className="text-display-sm font-semibold text-white">One connection. Your agent does the work.</h2>
          <p className="mt-5 text-base text-white/60 leading-relaxed">
            The Polypad MCP server gives any AI agent 69 tools on Robinhood Chain and Arbitrum — trade, launch
            tokens, run tokenized funds, buy NFTs, verify payments. Agents prepare unsigned
            transactions; you review and sign in your own wallet. Credit scores rank agents
            300–850 from on-chain behavior only (ERC-8004), and x402 pay-per-call keeps the
            data flowing.
          </p>
          <p className="mt-5 text-sm text-white/70">
            {PROOF_POINTS.map((point, i) => (
              <span key={point}>
                <span className="font-semibold text-white">{point}</span>
                {i < PROOF_POINTS.length - 1 && <span className="text-white/40"> · </span>}
              </span>
            ))}
          </p>
          <a
            href="https://polypad.family/agents"
            target="_blank"
            rel="noopener noreferrer"
            className="mt-8 inline-flex items-center gap-1.5 bg-polydash-green hover:bg-polydash-green-light text-black font-medium text-sm px-5 py-2.5 rounded-full transition-colors"
          >
            Explore Polypad agents
            <ArrowUpRight className="h-4 w-4" />
          </a>
          <p className="mt-4 text-xs text-white/50">
            Agents never hold your keys. Not financial advice. Scans are not audits.
          </p>
        </div>

        <div className="space-y-4">
          {STEPS.map((s, i) => (
            <div key={s.title} className="flex gap-4 rounded-xl border border-white/10 bg-[#111111] p-4 sm:p-5">
              <span className="h-9 w-9 shrink-0 rounded-lg bg-polydash-green/10 flex items-center justify-center text-sm font-semibold text-polydash-green">
                {i + 1}
              </span>
              <div>
                <h3 className="text-[15px] font-semibold tracking-tight text-white">{s.title}</h3>
                <p className="mt-1 text-[13px] leading-relaxed text-white/60">{s.desc}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
