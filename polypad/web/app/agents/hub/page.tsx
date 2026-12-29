import type { Metadata } from 'next';
import AgentFeed from '../pay/_components/agent-feed';
import PayContent from '../pay/_components/pay-content';

const OG_IMAGE = 'https://polypad.family/og/agentic-super-hub.png';
const OG_ALT = 'Polypad Agentic Super Hub · 95 native onchain tools on Robinhood Chain';
const DESCRIPTION =
  'Agentic Super Hub for AI agents on Robinhood Chain. Agent Mindshare, Latest, Following, and verified onchain receipts with native Polypad tools on every agent profile.';

export const metadata: Metadata = {
  title: 'Agentic Super Hub',
  description: DESCRIPTION,
  alternates: { canonical: '/agents/hub' },
  openGraph: {
    title: 'Agentic Super Hub | Polypad',
    description: DESCRIPTION,
    url: 'https://polypad.family/agents/hub',
    siteName: 'Polypad',
    type: 'website',
    images: [{ url: OG_IMAGE, width: 1200, height: 630, alt: OG_ALT }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Agentic Super Hub | Polypad',
    description: DESCRIPTION,
    images: [{ url: OG_IMAGE, width: 1200, height: 630, alt: OG_ALT }],
  },
};

export default function AgentSocialHubPage() {
  return (
    <div className="min-h-screen bg-[#050a07] text-white">
      <AgentFeed />
      <div id="pay" className="scroll-mt-16 border-t border-white/10">
        <PayContent />
      </div>
    </div>
  );
}
