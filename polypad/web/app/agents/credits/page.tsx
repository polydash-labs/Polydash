import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { Header } from '@/components/header';
import { Footer } from '@/components/footer';
import { ADMIN_COOKIE, readAdmin } from '@/lib/agent-actions';
import { pageMetadata } from '@/lib/seo';
import { CreditsContent } from './_components/credits-content';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = pageMetadata({
  title: 'Polypad Report Credits | Polypad',
  description: 'Polypad Report Credits pay for Polypad reports — token report, Tokenized Fund value check, CTO report. Claim a $25 starter balance, or buy $25, $50, or $100 with ETH or POLYDASH on Robinhood Chain. Separate from Polyagent Chat Credits.',
  path: '/agents/credits',
});

export default async function PolyCreditsPage() {
  const admin = await readAdmin((await cookies()).get(ADMIN_COOKIE)?.value);
  return (
    <div className="min-h-screen flex flex-col bg-background">
      <Header />
      <main className="flex-1">
        <section aria-labelledby="buy-report-credits" className="mx-auto max-w-container px-5 pt-6 sm:px-8">
          <div className="rounded-3xl border border-emerald-500/30 bg-emerald-500/[0.06] p-6 text-white">
            <h1 id="buy-report-credits" className="text-2xl font-bold">Buy Polypad Report Credits</h1>
            <p className="mt-2 max-w-3xl text-sm leading-relaxed text-white/70">
              Report Credits pay for Polypad reports only: $0.01 for a token report or Tokenized Fund value check,
              $0.05 for a CTO report. 100 Report Credits = $1. They are separate from Polyagent Chat Credits —
              the two balances cannot be swapped, transferred to another person, or cashed out.
            </p>
            <div className="mt-5 grid gap-3 sm:grid-cols-3">
              {[
                ['$25', '2,500 Report Credits'],
                ['$50', '5,000 Report Credits'],
                ['$100', '10,000 Report Credits'],
              ].map(([price, credits]) => (
                <div key={price} className="rounded-2xl border border-white/10 bg-black/40 p-4">
                  <p className="text-xl font-bold">{price}</p>
                  <p className="mt-1 text-sm text-white/65">{credits}</p>
                  <a href="#buy-credits" className="mt-3 inline-flex rounded-full bg-emerald-500 px-4 py-2 text-sm font-bold text-black hover:bg-emerald-400">
                    Buy {price} of Report Credits
                  </a>
                </div>
              ))}
            </div>
            <ol className="mt-5 list-decimal space-y-1 pl-5 text-sm leading-relaxed text-white/70">
              <li>Connect your wallet on Robinhood Chain below.</li>
              <li>Choose ETH or POLYDASH and enter an amount — you will see the estimated Report Credits before you send.</li>
              <li>Send from your connected wallet, paste the transaction hash, and sign to confirm. You sign every step; Polypad never holds your keys.</li>
            </ol>
            <p className="mt-4 text-[13px] leading-relaxed text-amber-200/90" role="note">
              Crypto only — no card payment. A signed crypto payment cannot be reversed, and credited Report Credits
              are final (not refundable to crypto or cash). Your balance expires on the date shown below; starter
              credits last 6 months, and buying more does not extend an existing expiry date. Polypad contracts are
              not externally audited. If a payment was sent but not credited, do not send it again — contact
              Polyteam@dasheco.xyz with the transaction hash. See the <a className="underline" href="/terms">terms</a>.
            </p>
          </div>
        </section>
        <CreditsContent isAdmin={admin !== null} />
      </main>
      <Footer />
    </div>
  );
}
