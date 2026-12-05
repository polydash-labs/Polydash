import type { Metadata } from 'next'
import PdInfraCatalog from '../../components/polydash/pd-infra-catalog'
import PdFooter from '../../components/polydash/pd-footer'

export const metadata: Metadata = {
  title: 'AI Infrastructure Catalog — Polydash',
  description:
    'Every live feature of the Polydash AI Agent Infrastructure for Robinhood Chain — 44 live features across 7 layers, with diagrams, flows, and a full index.',
  alternates: { canonical: 'https://dasheco.xyz/catalog' },
  openGraph: {
    title: 'AI Infrastructure Catalog — Polydash',
    description:
      'Every live feature of the Polydash AI Agent Infrastructure for Robinhood Chain — 44 live features across 7 layers.',
    url: 'https://dasheco.xyz/catalog',
  },
}

export default function CatalogPage() {
  return (
    <main className="min-h-screen bg-[#0A0A0A] text-white">
      <PdInfraCatalog standalone />
      <PdFooter showContract />
    </main>
  )
}
