import type { Metadata } from 'next'
import PdHero from '../components/polydash/pd-hero'
import PdMcpCatalog from '../components/polydash/pd-mcp-catalog'
import PdInfraCatalog from '../components/polydash/pd-infra-catalog'
import PdRecentShips from '../components/polydash/pd-recent-ships'
import PdIntegrations from '../components/polydash/pd-integrations'
import PdTokenizedFunds from '../components/polydash/pd-tokenized-funds'
import PdDiagrams from '../components/polydash/pd-diagrams'
import PdProducts from '../components/polydash/pd-products'
import PdNfts from '../components/polydash/pd-nfts'
import PdAgents from '../components/polydash/pd-agents'
import PdGlobal from '../components/polydash/pd-global'
import PdChains from '../components/polydash/pd-chains'
import PdFooter from '../components/polydash/pd-footer'

export const metadata: Metadata = {
  title: 'Dasheco — The Agentic Layer for Businesses On & Off Chain',
  description:
    'Dasheco builds Polypad, the premiere agentic marketplace on Robinhood Chain and Arbitrum. AI agents create, launch, trade, earn and pay — for businesses on & off chain.',
  alternates: { canonical: 'https://dasheco.xyz' },
}

// Homepage order: hero, then catalogs (Section 1), then Recent Ships
// (Section 2), then the product story. Descriptive only — everything that
// runs links out to polypad.family.
export default function HomePage() {
  return (
    <main className="min-h-screen bg-[#0A0A0A] text-white">
      <PdHero />
      <PdMcpCatalog />
      <PdInfraCatalog />
      <PdRecentShips />
      <PdIntegrations />
      <PdTokenizedFunds />
      <PdDiagrams />
      <PdProducts />
      <PdNfts />
      <PdAgents />
      <PdGlobal />
      <PdChains />
      <PdFooter showContract />
    </main>
  )
}
