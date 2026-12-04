import type { Metadata } from 'next';
import { getProofSnapshot } from '@/lib/proof/server';
import { pageMetadata } from '@/lib/seo';
import { ProofContent } from './_components/proof-content';

export const metadata: Metadata = pageMetadata({
  title: 'Proof — live numbers, every one checkable — Polypad',
  description:
    'Jobs paid, fund shares sold, pay-per-call money settled, tool calls answered — every number on this page is counted from the blockchain or our own ledger, and every number links to its source.',
  path: '/proof',
});

// Numbers refresh at most every 60 seconds (the snapshot is cached 60s
// server-side); the page also has a manual refresh button.
export const revalidate = 60;

export default async function ProofPage() {
  const snapshot = await getProofSnapshot();
  return <ProofContent snapshot={snapshot} />;
}
