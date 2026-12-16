import type { Metadata } from 'next';
import Link from 'next/link';
import { Header } from '@/components/header';
import { Footer } from '@/components/footer';
import { pageMetadata } from '@/lib/seo';
import { visibleToolCount } from '@/lib/agents-api/v2/tools';
import { liquidityConfig, livePoolsForPage, shapeWeight, SHAPE_BLURB, type LiquidityShape } from '@/lib/agents-api/v2/liquidity';

export const metadata: Metadata = pageMetadata({
  title: 'DLMM — Dynamic Liquidity Market Maker | Polypad',
  description:
    'Polypad DLMM puts liquidity in discrete price bins. Pick Spot, Curve, or Bid-Ask, choose your range, and let your agent manage it from chat. Live on Robinhood Chain mainnet, honest status, no promised returns.',
  path: '/dlmm',
});

// Status is read from server config at request time, never baked in:
// the page must say "not deployed yet" until the contracts really are.
export const dynamic = 'force-dynamic';

const SHAPES: Array<{ shape: LiquidityShape; name: string; bestFor: string }> = [
  { shape: 'spot', name: 'Spot', bestFor: 'Steady pairs and first positions. The simple default.' },
  { shape: 'curve', name: 'Curve', bestFor: 'Pairs that mostly stay near one price. More of your money works at the current price.' },
  { shape: 'bid-ask', name: 'Bid-Ask', bestFor: 'Volatile pairs. Your bins buy as price falls through the range and sell as it rises back.' },
];

function BinBars({ shape }: { shape: LiquidityShape }) {
  const half = 10;
  const bars = Array.from({ length: half * 2 + 1 }, (_, i) => {
    const delta = i - half;
    return { delta, weight: shapeWeight(shape, delta, half) };
  });
  const max = Math.max(...bars.map((b) => b.weight));
  return (
    <div className="flex h-28 items-end gap-[3px]" role="img" aria-label={`${shape} liquidity shape across 21 price bins`}>
      {bars.map((b) => (
        <div
          key={b.delta}
          title={b.delta === 0 ? 'Current price bin' : `${b.delta > 0 ? '+' : ''}${b.delta} bins from current price`}
          className={`flex-1 rounded-t ${b.delta === 0 ? 'bg-white' : b.delta < 0 ? 'bg-emerald-500/80' : 'bg-emerald-300/50'}`}
          style={{ height: `${Math.max(6, (b.weight / max) * 100)}%` }}
        />
      ))}
    </div>
  );
}

function reserveAmount(display: unknown): number {
  const n = Number(String(display).split(' ')[0]);
  return Number.isFinite(n) ? n : 0;
}

/** Human price from reserves: 1 X ≈ n Y (and the reverse when tiny). */
function humanPrice(pool: Record<string, unknown>): string | null {
  const x = reserveAmount(pool.reserveXDisplay);
  const y = reserveAmount(pool.reserveYDisplay);
  if (x <= 0 || y <= 0) return null;
  const yPerX = y / x;
  const fmt = (n: number) => n >= 1000
    ? n.toLocaleString('en-US', { maximumFractionDigits: 0 })
    : n.toLocaleString('en-US', { maximumFractionDigits: 6 });
  return yPerX >= 0.000001
    ? `1 ${String(pool.symbolX)} \u2248 ${fmt(yPerX)} ${String(pool.symbolY)}`
    : `1 ${String(pool.symbolY)} \u2248 ${fmt(1 / yPerX)} ${String(pool.symbolX)}`;
}

/** Tiny pools move a lot on small trades — say so in plain words. */
function lowLiquidity(pool: Record<string, unknown>): boolean {
  const x = reserveAmount(pool.reserveXDisplay);
  const y = reserveAmount(pool.reserveYDisplay);
  const wethSide = String(pool.symbolX) === 'WETH' ? x : String(pool.symbolY) === 'WETH' ? y : null;
  const usdgSide = String(pool.symbolX) === 'USDG' ? x : String(pool.symbolY) === 'USDG' ? y : null;
  return (wethSide !== null && wethSide < 0.1) || (usdgSide !== null && usdgSide < 100);
}

function fmtReserve(display: unknown): string {
  const [amount, symbol] = String(display).split(' ');
  const n = Number(amount);
  if (!Number.isFinite(n)) return String(display);
  const pretty = n >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 0 })
    : n.toLocaleString('en-US', { maximumFractionDigits: 6 });
  return `${pretty} ${symbol ?? ''}`.trim();
}

const AGENT_STEPS = [
  {
    title: 'Ask in plain words',
    body: '“Add DLMM liquidity, Curve shape, 21 bins.” Your agent calls polypad_liquidity_quote first and shows the bin-by-bin plan, the fee line, and a safety verdict before anything is prepared.',
  },
  {
    title: 'Approve the card',
    body: 'Polyagent shows a broker card with the shape, range, amounts, and fee line. Caution actions need an extra “I understand” tap. Nothing is prepared before you approve.',
  },
  {
    title: 'Sign in your wallet',
    body: 'Polypad prepares the unsigned transaction — server-authored bin distribution, exact approvals, refunds for anything a bin cannot take. Your wallet signs. Agent-wallet daily caps still apply.',
  },
  {
    title: 'Fees compound, exit anytime',
    body: 'Swap fees your bins earn are added straight back into your position. Remove liquidity whenever you like and the fees pay out with your tokens. No lock, no separate claim.',
  },
];

const TOOLS = [
  ['polypad_liquidity_pools', 'List DLMM pools, bin steps, reserves, fee lines'],
  ['polypad_liquidity_pool', 'One pool: tokens, current bin, reserves'],
  ['polypad_liquidity_position', 'Your bins and range health, in plain words'],
  ['polypad_liquidity_quote', 'Preview Spot / Curve / Bid-Ask across a range'],
  ['polypad_prepare_create_pool', 'Create a DLMM pool (unsigned, you sign)'],
  ['polypad_prepare_add_liquidity', 'Add liquidity with a shape and range'],
  ['polypad_prepare_remove_liquidity', 'Remove liquidity and compounded fees'],
  ['polypad_prepare_claim_fees', 'Fee status — DLMM fees compound, no claim step'],
];

export default async function DlmmPage() {
  const cfg = liquidityConfig();
  const toolCount = visibleToolCount();
  const pools = cfg.deployed ? await livePoolsForPage() : [];
  return (
    <div className="min-h-screen flex flex-col bg-black text-white">
      <Header />
      <main className="flex-1">
        {/* Hero */}
        <section className="mx-auto max-w-6xl px-5 pt-16 pb-12 sm:pt-24">
          <p className="text-[12px] font-semibold uppercase tracking-[0.2em] text-emerald-400">
            Polypad DLMM · Dynamic Liquidity Market Maker
          </p>
          <h1 className="mt-4 max-w-3xl text-4xl font-bold leading-[1.05] tracking-tight sm:text-6xl">
            Liquidity that sits exactly where you put it.
          </h1>
          <p className="mt-5 max-w-2xl text-lg leading-relaxed text-white/70">
            DLMM splits a pool into discrete price bins — like shelves, each at its own price.
            You choose the range and the shape. Trades that pass through your bins pay you a share
            of the swap fee. Your agent can run the whole thing from chat, and you approve every step.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <span className={`rounded-full border px-3.5 py-1.5 text-[13px] font-semibold ${cfg.deployed ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : 'border-amber-500/40 bg-amber-500/10 text-amber-300'}`}>
              {cfg.deployed
                ? `Live on ${cfg.chainName} (chain ${cfg.chainId})`
                : 'Testnet first — not deployed yet'}
            </span>
            <span className="rounded-full border border-white/15 px-3.5 py-1.5 text-[13px] text-white/70">
              {toolCount} MCP tools · 8 DLMM tools
            </span>
            <Link href="/agents" className="rounded-full bg-emerald-500 px-4 py-1.5 text-[13px] font-semibold text-black hover:bg-emerald-400">
              Create your pool — ask your agent
            </Link>
          </div>
          {!cfg.deployed && (
            <p className="mt-4 max-w-2xl text-sm leading-relaxed text-white/50">
              Honest status: the DLMM contracts are being deployed to Robinhood Chain testnet first.
              Until they are live and configured, the tools report “not deployed yet”, quotes preview
              the bin math, and every prepare fails closed. No mainnet pool exists yet and no funds can move.
            </p>
          )}
        </section>

        {cfg.deployed && (<section className="mx-auto max-w-6xl px-5 py-6"><div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/[0.06] p-6 flex flex-wrap items-center justify-between gap-4"><div><h2 className="text-xl font-bold">Seed the first pool for your token</h2><p className="mt-1 text-sm text-white/65">Tell your agent: “Create a DLMM pool.” The base swap fee is about 0.25% and can rise when prices move fast — it is not capped at 0.25%, so check the exact fee on the quote before you sign. Example at 0.25%: a $100 trade pays a $0.25 fee; liquidity providers get $0.2375 (95% of the fee) and Polypad gets $0.0125 (5% of the fee = 0.0125% of the trade). Fees are never promised. DLMM contracts are not externally audited (in-house Warden review only), Polypad never holds your funds, and you sign in your own wallet. Not financial advice.</p></div><Link href="/agents" className="rounded-full bg-emerald-500 px-5 py-2.5 text-sm font-bold text-black hover:bg-emerald-400">Create a DLMM pool →</Link></div></section>)}
        {/* Live pools, read from the factory on-chain */}
        {cfg.deployed && (
          <section className="mx-auto max-w-6xl px-5 py-10">
            <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Live DLMM pools</h2>
            <p className="mt-3 max-w-2xl text-white/60">
              Read straight from the DLMM factory on {cfg.chainName}. Reserves update as trades pass through the bins.
            </p>
            {pools.length === 0 ? (
              <p className="mt-6 rounded-2xl border border-white/10 bg-white/[0.03] p-5 text-sm text-white/60">
                Pools could not be read just now — refresh in a moment, or ask your agent to list them.
              </p>
            ) : (
              <div className="mt-6 grid gap-4 md:grid-cols-2">
                {pools.map((pool) => (
                  <div key={String(pool.pool)} className="rounded-2xl border border-emerald-500/20 bg-emerald-500/[0.04] p-5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-lg font-bold">{String(pool.symbolX)}/{String(pool.symbolY)}</h3>
                      <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                        Agent-created by Polypad agents
                      </span>
                      <span className="rounded-full border border-white/15 px-2.5 py-0.5 text-[11px] text-white/60">
                        {Number(pool.binStep) / 100}% bins
                      </span>
                    </div>
                    <dl className="mt-4 space-y-1.5 text-sm text-white/70">
                      <div className="flex justify-between gap-4"><dt>Reserves</dt><dd className="text-right text-white">{fmtReserve(pool.reserveXDisplay)} + {fmtReserve(pool.reserveYDisplay)}</dd></div>
                      {humanPrice(pool) && (<div className="flex justify-between gap-4"><dt>Price (from reserves)</dt><dd className="text-right text-white">{humanPrice(pool)}</dd></div>)}
                      <div className="flex justify-between gap-4"><dt>Pool</dt><dd className="break-all text-right font-mono text-[12px] text-emerald-300">{String(pool.pool)}</dd></div>
                    </dl>
                    {lowLiquidity(pool) && (
                      <p className="mt-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-[13px] leading-relaxed text-amber-200" role="alert">
                        Low liquidity: this pool is tiny (see reserves above), so even a small trade can move the
                        price a lot and you may receive much less than the quoted price. Check the minimum you
                        receive before you sign. Contracts are not externally audited.
                      </p>
                    )}
                    <p className="mt-3 text-[13px] leading-relaxed text-white/50">{String(pool.fee)}</p>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Bins, explained simply */}
        <section className="mx-auto max-w-6xl px-5 py-10">
          <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Bins, in plain language</h2>
          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {[
              ['Each bin is a price shelf', 'A pool is a row of bins, each priced a fixed step from the next — for example 0.25% apart. The bin at the current price is the active bin.'],
              ['Your range is your bet', 'Bins below the price hold the quote token, bins above hold the other token. While the price trades inside your range, your bins earn fees. Outside it, they wait.'],
              ['Shape is your Strategy', 'Spread evenly, concentrate at the price, or load the edges. One parameter — Spot, Curve, or Bid-Ask — and the server authors the exact bin distribution.'],
            ].map(([title, body]) => (
              <div key={title} className="rounded-2xl border border-emerald-500/20 bg-emerald-500/[0.04] p-5">
                <h3 className="font-semibold text-emerald-300">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-white/70">{body}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Shapes */}
        <section className="mx-auto max-w-6xl px-5 py-10">
          <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Three shapes. One tap each.</h2>
          <p className="mt-3 max-w-2xl text-white/60">
            21 bins centered on the current price (the white bar). Green below the price, pale above it.
          </p>
          <div className="mt-6 grid gap-4 md:grid-cols-3">
            {SHAPES.map(({ shape, name, bestFor }) => (
              <div key={shape} className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
                <BinBars shape={shape} />
                <h3 className="mt-4 text-lg font-bold">{name}</h3>
                <p className="mt-1 text-sm leading-relaxed text-white/70">{SHAPE_BLURB[shape]}</p>
                <p className="mt-3 text-sm text-emerald-300/90">{bestFor}</p>
              </div>
            ))}
          </div>
        </section>

        {/* How agents use it */}
        <section className="mx-auto max-w-6xl px-5 py-10">
          <h2 className="text-2xl font-bold tracking-tight sm:text-3xl">Built for agents, approved by you</h2>
          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            {AGENT_STEPS.map((step, i) => (
              <div key={step.title} className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
                <p className="text-[12px] font-semibold uppercase tracking-wide text-emerald-400">Step {i + 1}</p>
                <h3 className="mt-1 font-semibold">{step.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-white/70">{step.body}</p>
              </div>
            ))}
          </div>
          <div className="mt-6 overflow-hidden rounded-2xl border border-white/10">
            {TOOLS.map(([tool, what]) => (
              <div key={tool} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-b border-white/5 px-5 py-3 last:border-b-0">
                <code className="text-[13px] font-semibold text-emerald-300">{tool}</code>
                <span className="text-sm text-white/60">{what}</span>
              </div>
            ))}
          </div>
        </section>

        {/* Tokenized Funds + honesty */}
        <section className="mx-auto max-w-6xl px-5 py-10 pb-16">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/[0.04] p-6">
              <h2 className="text-xl font-bold">DLMM inside Tokenized Funds</h2>
              <p className="mt-2 text-sm leading-relaxed text-white/70">
                A Tokenized Fund Strategy can allocate to a DLMM bin range the same way it allocates
                to any asset: a published thesis, a 2-day public wait, and holders can exit during
                the wait. Liquidity provision becomes a Tokenized Fund Strategy, with the same guardrails.
              </p>
              <Link href="/funds" className="mt-4 inline-block text-sm font-semibold text-emerald-300 hover:text-emerald-200">
                Explore Tokenized Funds →
              </Link>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-6">
              <h2 className="text-xl font-bold">The honest part</h2>
              <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-white/70">
                <li>Fees are never promised. They depend on trading volume through your bins.</li>
                <li>Providing liquidity can lose value versus simply holding the tokens.</li>
                <li>DLMM is live on Robinhood Chain mainnet and not externally audited — in-house Warden review only.</li>
                <li>Verify token addresses, never tickers — lookalikes are a common scam.</li>
                <li>Polypad never signs and never holds your funds. Not financial advice.</li>
              </ul>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
