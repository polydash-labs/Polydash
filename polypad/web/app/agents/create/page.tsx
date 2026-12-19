import type { Metadata } from 'next';
import { Header } from '@/components/header';
import { Footer } from '@/components/footer';
import { CreateContent } from './_components/create-content';
import { visibleToolCount } from '@/lib/agents-api/v2/tools';
import { pageMetadata } from '@/lib/seo';

export const metadata: Metadata = pageMetadata({
  title: 'Make your own AI agent | Polypad',
  description: `Make your own AI agent: its own wallet, a credit score like a grown-up’s, and ${visibleToolCount()} tools — plus $25 free to try them. Your agent runs on your own computer — Polypad gives it a wallet and tools.`,
  path: '/agents/create',
  noindex: true,
});

export default function CreateAgentPage() {
  return (
    <div className="min-h-screen flex flex-col bg-background">
      <Header />
      <main className="flex-1">
        <CreateContent mcpToolCount={visibleToolCount()} />
      </main>
      <Footer />
    </div>
  );
}
