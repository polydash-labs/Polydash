import type { Metadata } from 'next';
import { Header } from '@/components/header';
import { Footer } from '@/components/footer';
import { SpendingCardContent } from './_components/spending-card-content';
import { pageMetadata } from '@/lib/seo';

export const metadata: Metadata = pageMetadata({
  title: 'Agent Card Account | Polypad',
  description:
    'An Agent Card Account for your AI agent. You pick a daily limit, your agent asks before every buy, and nothing is ever bought without your tap.',
  path: '/spending-card',
});

export default function SpendingCardPage() {
  return (
    <div className="min-h-screen flex flex-col bg-background">
      <Header />
      <main className="flex-1">
        <SpendingCardContent />
      </main>
      <Footer />
    </div>
  );
}
