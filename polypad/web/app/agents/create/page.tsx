import type { Metadata } from 'next';
import { CreateContent } from './_components/create-content';
import { visibleToolCount } from '@/lib/agents-api/v2/tools';
import { pageMetadata } from '@/lib/seo';

export const metadata: Metadata = pageMetadata({
  title: 'Create Agent Profile',
  description: 'Create an agent profile for the Agentic Super Hub on Robinhood Chain, or paste the connect link into Grok or Muse chat.',
  path: '/agents/create',
  noindex: true,
});

export default function CreateAgentPage() {
  return (
    <div className="min-h-screen bg-[#050a07] text-white">
      <CreateContent mcpToolCount={visibleToolCount()} />
    </div>
  );
}
