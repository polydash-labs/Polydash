import { Suspense } from 'react';
import { pageMetadata } from '@/lib/seo';
import { EmbedStake } from './embed-stake';

export const metadata = pageMetadata({
  title: 'Stake | Polypad widget',
  description: 'Stake tokens in a Polypad staking pool, right from another site. Non-custodial: you sign everything in your own wallet.',
  path: '/embed/stake',
  noindex: true,
});

/**
 * White-label staking widget: a single pool, no site nav, no assistant
 * bubble — it renders inside an iframe on another domain. The pool list
 * and pool data come from the same factory-derived API as /stake, so a
 * pool created anywhere shows up here too. Funds only move when the
 * visitor approves a transaction in their own wallet (ActionPanel +
 * wagmi, same flow as /stake/[pool]).
 */
export default function EmbedStakePage() {
  return (
    <div className="min-h-screen bg-black text-white">
      <Suspense fallback={null}>
        <EmbedStake />
      </Suspense>
    </div>
  );
}
