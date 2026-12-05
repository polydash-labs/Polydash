import type { Metadata } from 'next'
import PdFooter from '../../components/polydash/pd-footer'
import { PolypartnerContent } from '../../components/polydash/polypartner-content'

// Live-visible MCP tool count, verified Dec 3, 2026 ~12:01 PST against the
// live tools/list endpoint on polypad.family (75 tools — the 5 SocialScan
// tools landed in Production ~12:00; 4 of the 5 are still degraded on live
// calls and a fix is in progress, so this page names no SocialScan tools).
// Dasheco has no live source for this number, so it stays a prop —
// re-verify against tools/list before changing it.
const MCP_TOOL_COUNT = 75

export const metadata: Metadata = {
  title: 'The Polypartner Program | Dasheco',
  description:
    'Supercharge your agentic capabilities with Polydash’s premium agentic tools. Pro key + Polypartner code, free while growing, no signup.',
  openGraph: {
    title: 'The Polypartner Program | Dasheco',
    description:
      'Give your product the whole agent backend — trading, launches, funds, wallets — in one integration. Pro key + Polypartner code, free while growing.',
    url: 'https://dasheco.xyz/partners',
    type: 'website',
  },
}

export default function PartnersPage() {
  return (
    <main className="min-h-screen bg-black text-white">
      <PolypartnerContent mcpToolCount={MCP_TOOL_COUNT} />
      <PdFooter />
    </main>
  )
}
