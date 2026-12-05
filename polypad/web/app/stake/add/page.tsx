import { Header } from '@/components/header';
import { Footer } from '@/components/footer';
import { pageMetadata } from '@/lib/seo';
import { AddStaking } from './add-staking';

export const metadata = pageMetadata({
  title: 'Add staking to your site | Polypad',
  description: 'Put a staking box on your own site in minutes. Your visitors stake with Polypad running behind it — no sign-up, no new contracts. Pools you create show up on Polypad too.',
  path: '/stake/add',
});

/**
 * White-label staking, in plain words: pick a pool, copy one line of code,
 * paste it on your site. The widget runs on Polypad's staking pools, and
 * pools created here are listed on polypad.family/stake automatically —
 * one shared list, read from the staking factories.
 */
export default function AddStakingPage() {
  return (
    <div className="min-h-screen flex flex-col bg-black text-white">
      <Header />
      <main className="flex-1">
        <AddStaking />
      </main>
      <Footer />
    </div>
  );
}
