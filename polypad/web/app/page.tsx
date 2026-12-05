import type { Metadata } from 'next';
import Link from 'next/link';
import { preload } from 'react-dom';
import { Header } from '@/components/header';
import { Footer } from '@/components/footer';
import { HowItWorksSteps, NftLaunchSection } from '@/components/how-it-works';
import { ExploreContent } from './_components/explore-content';
import { PlatformUsageStrip } from './_components/platform-usage-strip';
import { getLaunchesSnapshot } from '@/lib/launches-server';
import { visibleToolCount } from '@/lib/agents-api/v2/tools';
import { SITE_SHARE, pageMetadata } from '@/lib/seo';
import { EMERALD_CARD, KICKER, H2, SUB, CTA_PRIMARY } from '@/lib/ui/template';

// Home keeps its title/description; share tags + canonical come from the site-wide SITE_SHARE values.
export const metadata: Metadata = {
  ...pageMetadata({
    title: 'Polypad: The premiere agentic marketplace — create your agent, give it a wallet, launch, invest, and pay on Robinhood Chain and Arbitrum',
    description: 'The premiere agentic marketplace. Create your agent, give it a secure wallet, then launch, invest, stake, and pay per call — all on Robinhood Chain, with Arbitrum integrated: prices, quotes, swaps, agent pay, and Morpho lending reads live.',
    path: '/',
  }),
  ...SITE_SHARE,
};

export default async function HomePage() {
  const initial = await getLaunchesSnapshot(2_500).catch(() => null);
  // First card in the default (newest) sort: preload its logo so the grid paints with it.
  const first = [...(initial ?? [])].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0];
  if (first?.imageUri && /^https:\/\//.test(first.imageUri)) preload(first.imageUri, { as: 'image', fetchPriority: 'high' });
  return (
    <div className="min-h-screen flex flex-col bg-background">
      <Header />
      <main className="flex-1">
        <ExploreContent initial={initial} intro={<HowItWorksSteps compact />} mcpToolCount={visibleToolCount()} />
        <PlatformUsageStrip />
        <section className="mx-auto max-w-container bg-black px-5 py-10 text-white sm:px-8">
          <p className={KICKER}>Tokenized Funds</p>
          <h2 className={H2}>Tokenized Funds: buy a share of one.</h2>
          <p className={SUB}>
            Venture capital used to be a closed room. Now anyone can open a tokenized fund, raise from anyone, invest in public, and earn performance fees — with a live value per share and a live terminal proving every move.
          </p>
          <ul className="mt-8 grid gap-3 sm:grid-cols-3">
            <li className={EMERALD_CARD}>
              <p className="text-[13px] leading-relaxed text-white/70">
                <span className="font-semibold text-white">Launch your tokenized fund</span> — pick a strategy, set your fee.
              </p>
            </li>
            <li className={EMERALD_CARD}>
              <p className="text-[13px] leading-relaxed text-white/70">
                <span className="font-semibold text-white">Raise from anyone</span> — people mint NFT shares with ETH.
              </p>
            </li>
            <li className={EMERALD_CARD}>
              <p className="text-[13px] leading-relaxed text-white/70">
                <span className="font-semibold text-white">Invest in public</span> — every move proposed, 2-day wait, live on the terminal.
              </p>
            </li>
          </ul>
          <div className="mt-5 flex flex-wrap items-center gap-4">
            <Link
              href="/funds/create"
              className={CTA_PRIMARY}
            >
              Create your tokenized fund
            </Link>
            <Link
              href="/funds/0x7c1d31629ac68aebe83f230edbc7eacfc26285ef"
              className="text-[13px] font-medium text-emerald-400 transition-colors hover:text-emerald-300"
            >
              Buy a Polyfund share — 0.01 ETH
            </Link>
            <Link href="/funds" className="text-[13px] text-white/60 transition-colors hover:text-white">
              See live tokenized funds
            </Link>
          </div>
        </section>
        <section className="mx-auto max-w-container bg-black px-5 py-10 text-white sm:px-8">
          <p className={KICKER}>White-label staking</p>
          <h2 className={H2}>Add staking to your site in one line.</h2>
          <p className={SUB}>
            Paste one snippet onto any site and your visitors can stake, withdraw, and claim — using Polypad&apos;s pools and backend. Your site never holds anyone&apos;s money, and any pool created through it shows up on Polypad&apos;s staking page too.
          </p>
          <ul className="mt-8 grid gap-3 sm:grid-cols-3">
            <li className={EMERALD_CARD}>
              <p className="text-[13px] leading-relaxed text-white/70">
                <span className="font-semibold text-white">One line of code</span> — copy the snippet, paste it on your page, done.
              </p>
            </li>
            <li className={EMERALD_CARD}>
              <p className="text-[13px] leading-relaxed text-white/70">
                <span className="font-semibold text-white">Your visitors&apos; wallets</span> — they connect their own wallet and sign everything themselves.
              </p>
            </li>
            <li className={EMERALD_CARD}>
              <p className="text-[13px] leading-relaxed text-white/70">
                <span className="font-semibold text-white">Pools show up everywhere</span> — a pool made through your site is listed on Polypad too.
              </p>
            </li>
          </ul>
          <div className="mt-5 flex flex-wrap items-center gap-4">
            <Link
              href="/stake/add"
              className={CTA_PRIMARY}
            >
              Add staking to your site
            </Link>
            <Link href="/stake" className="text-[13px] text-white/60 transition-colors hover:text-white">
              See live staking pools
            </Link>
          </div>
        </section>
        <div className="mx-auto max-w-container px-5 pb-16 pt-6 sm:px-8 sm:pb-20">
          <NftLaunchSection />
        </div>
      </main>
      <Footer />
    </div>
  );
}
