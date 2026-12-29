import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { loadPassport } from '@/lib/agents/passport-core';
import { PassportView } from './passport-view';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const passport = await loadPassport(id).catch(() => null);
  const name = passport?.name ?? 'Agent';
  const title = name + ' · Verified Agent Passport';
  const description = 'Verified Agent Passport for ' + name + ' on Robinhood Chain. Source-badged measurables and a highlight reel.';
  const image = 'https://polypad.family/agents/' + encodeURIComponent(id) + '/passport/opengraph-image';
  return {
    title,
    description,
    alternates: { canonical: '/agents/' + id + '/passport' },
    openGraph: {
      title,
      description,
      url: 'https://polypad.family/agents/' + id + '/passport',
      images: [{ url: image, width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [image],
    },
  };
}

export default async function PassportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const passport = await loadPassport(id).catch(() => null);
  if (!passport) notFound();
  return <PassportView passport={passport} />;
}
