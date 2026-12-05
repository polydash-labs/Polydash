import type { Metadata } from 'next'
import PdFooter from '../../components/polydash/pd-footer'
import { PartnershipsContent } from '../../components/polydash/partnerships-content'

export const metadata: Metadata = {
  title: 'Partner with Polypad | Partnerships — Dasheco',
  description:
    'Build on the agentic marketplace for Robinhood Chain. Agent wallets, tokenized funds, launches, staking, and pay-per-call tools — integrate via API, SDK, or MCP. Free compute for strategic partners.',
  openGraph: {
    title: 'Partner with Polypad | Partnerships — Dasheco',
    description:
      'Build on the agentic marketplace for Robinhood Chain. Agent wallets, tokenized funds, launches, staking, and pay-per-call tools — integrate via API, SDK, or MCP.',
    url: 'https://dasheco.xyz/partnerships',
    type: 'website',
  },
}

export default function PartnershipsPage() {
  return (
    <main className="min-h-screen bg-black text-white">
      <PartnershipsContent mcpToolCount={75} />
      <PdFooter />
    </main>
  )
}
