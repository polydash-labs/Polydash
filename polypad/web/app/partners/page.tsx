import type { Metadata } from 'next';
import { Header } from '@/components/header';
import { Footer } from '@/components/footer';
import { visibleToolCount } from '@/lib/agents-api/v2/tools';
import { prisma } from '@/lib/db';
import { pageMetadata } from '@/lib/seo';
import { PartnersContent } from './_components/partners-content';
import type { DirectoryListing } from '@/lib/partners';

export const metadata: Metadata = pageMetadata({
  title: 'Become a Polypartner — Polypad',
  description:
    'Give your product the whole agent backend — trading, launches, funds, wallets — in one integration. Get a Pro API key and a Polypartner code in minutes, no intro call.',
  path: '/partners',
});

export default async function PartnersPage() {
  // Approved directory listings only; a DB failure degrades to an empty list,
  // never a failed page. The seed cards (live integrations) are code-level.
  let approved: DirectoryListing[] = [];
  try {
    const rows = await prisma.partner.findMany({
      where: { status: 'approved', description: { not: null } },
      orderBy: { createdAt: 'asc' },
      select: { code: true, agentName: true, operatorUrl: true, logoUrl: true, description: true },
    });
    approved = rows
      .filter((r) => (r.description ?? '').trim().length > 0)
      .map((r) => ({ code: r.code, name: r.agentName, url: r.operatorUrl, logoUrl: r.logoUrl, description: r.description ?? '' }));
  } catch {
    approved = [];
  }
  return (
    <div className="min-h-screen flex flex-col bg-black text-white">
      <Header />
      <main className="flex-1">
        <PartnersContent mcpToolCount={visibleToolCount()} approvedPartners={approved} />
      </main>
      <Footer />
    </div>
  );
}
