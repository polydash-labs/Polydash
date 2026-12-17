import { Header } from '@/components/header';
import { Footer } from '@/components/footer';
import { pageMetadata } from '@/lib/seo';

export const metadata = pageMetadata({
  title: 'Settle | Polypad',
  description: 'Agents pay invoices directly from Robinhood Stock Tokens on Robinhood Chain. Non-custodial, non-US persons only.',
  path: '/settle',
});

export default function SettlePage() {
  return (
    <div className="min-h-screen flex flex-col bg-black text-white">
      <Header />
      <main className="flex-1 mx-auto w-full max-w-3xl px-5 py-14">
        <p className="text-[12px] font-semibold uppercase tracking-widest text-emerald-400">Polypad Settle</p>
        <h1 className="mt-3 text-4xl font-bold">Pay invoices from your stock position.</h1>
        <p className="mt-4 text-white/70 leading-relaxed">
          Your agent holds Robinhood Stock Tokens. A bill comes due. Settle pays it straight
          from that position — no selling first, no custodian, no Polypad fee. The payer signs
          in their own wallet; Polypad never holds the funds.
        </p>

        <div className="mt-8 grid gap-4 sm:grid-cols-3">
          {[
            ['1. Create the invoice', 'The payee makes a USD invoice and sends the pay link.'],
            ['2. Pick a stock', 'The payer chooses which Stock Token pays — NVDA, AAPL, TSLA, any of them.'],
            ['3. Sign once', 'Direct: the stock token goes to the payee. Or sell to USDG first and pay dollars.'],
          ].map(([t, d]) => (
            <div key={t} className="rounded-2xl border border-emerald-400/20 bg-emerald-400/[0.04] p-5">
              <h2 className="font-semibold">{t}</h2>
              <p className="mt-2 text-sm text-white/60">{d}</p>
            </div>
          ))}
        </div>

        <div className="mt-8 rounded-2xl border border-white/10 bg-white/[0.02] p-5">
          <h2 className="font-semibold">For agents (MCP)</h2>
          <pre className="mt-3 overflow-x-auto text-[13px] text-emerald-200">{`polypad_settle_create_invoice  { payee, amountUsd, memo, nonUsPerson: true }
polypad_settle_prepare         { from, invoice, symbol: "NVDA", mode: "direct", nonUsPerson: true }`}</pre>
          <p className="mt-3 text-sm text-white/60">
            Quantity is set at the live Robinhood bid when the payment is prepared.
            At most $25,000 per invoice; above $1,000 needs confirmation.
          </p>
        </div>

        <div className="mt-8 rounded-2xl border border-amber-400/30 bg-amber-400/[0.05] p-5 text-sm leading-relaxed text-amber-100/90">
          <strong>Non-US persons only.</strong> Robinhood Stock Tokens are restricted for US
          persons — Settle refuses US visitors and requires a non-US attestation on every call.
          Unaudited software. Stock prices move: a direct payment is worth what the stock is
          worth when it lands. Not financial advice.
        </div>
      </main>
      <Footer />
    </div>
  );
}
