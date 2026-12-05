import type { ProductSlug } from '../../lib/products-data'

function Frame({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="w-full max-w-md rounded-2xl border border-white/10 bg-white/[0.03] shadow-[0_30px_80px_-30px_rgba(0,230,118,0.35)] overflow-hidden">
      <div className="flex items-center gap-1.5 px-4 py-3 border-b border-white/10">
        <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
        <span className="h-2.5 w-2.5 rounded-full bg-white/20" />
        <span className="h-2.5 w-2.5 rounded-full bg-polydash-green" />
        <span className="ml-3 font-mono text-[11px] tracking-wider text-white/40 uppercase">{title}</span>
      </div>
      <div className="p-5 font-mono text-[12px] leading-relaxed">{children}</div>
    </div>
  )
}

function TraderVisual() {
  return (
    <Frame title="poly trader · ai chat">
      <div className="flex justify-end">
        <p className="max-w-[80%] rounded-xl rounded-br-sm bg-polydash-green text-black px-3 py-2">
          Show me trending assets for a moderate risk level.
        </p>
      </div>
      <div className="mt-3 max-w-[90%] rounded-xl rounded-bl-sm bg-white/[0.06] text-white/80 px-3 py-2">
        Here is a research summary with suggested stop-loss levels. You confirm every trade.
      </div>
      <div className="mt-4 space-y-2">
        {[
          ['BUY', 'ETH', 'watching'],
          ['BUY', 'SOL', 'alert set'],
          ['SELL', 'ARB', 'closed'],
        ].map(([side, asset, res]) => (
          <div key={asset} className="flex items-center justify-between rounded-lg border border-white/10 px-3 py-2">
            <span className={side === 'BUY' ? 'text-polydash-green' : 'text-white/50'}>{side}</span>
            <span className="text-white/80">{asset}</span>
            <span className="text-white/40">{res}</span>
          </div>
        ))}
      </div>
      <p className="mt-4 text-white/30">&gt; example view · research mode_</p>
    </Frame>
  )
}

function PadVisual() {
  return (
    <Frame title="poly pad · new launch">
      <div className="flex gap-2">
        <span className="rounded-full bg-polydash-green text-black px-3 py-1">Base</span>
        <span className="rounded-full border border-white/15 text-white/60 px-3 py-1">Robinhood</span>
      </div>
      <div className="mt-4 space-y-2 text-white/70">
        {[
          ['Name', 'Your Token'],
          ['Ticker', '$TOKEN'],
          ['Liquidity', 'auto-paired'],
          ['Fee rewards', '20% → community'],
        ].map(([k, v]) => (
          <div key={k} className="flex justify-between border-b border-white/5 pb-2">
            <span className="text-white/40">{k}</span>
            <span>{v}</span>
          </div>
        ))}
      </div>
      <div className="mt-5 rounded-lg bg-polydash-green/10 border border-polydash-green/30 text-polydash-green text-center py-2">
        LAUNCH TOKEN →
      </div>
      <p className="mt-4 text-white/30">&gt; example view_</p>
    </Frame>
  )
}

function PredictVisual() {
  return (
    <Frame title="@polydashus_bot">
      <p className="text-white/40">Open market</p>
      <p className="mt-1 text-white text-[13px]">Will BTC close above its weekly open?</p>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <div className="rounded-lg bg-polydash-green text-black text-center py-2.5">YES</div>
        <div className="rounded-lg border border-white/15 text-white/70 text-center py-2.5">NO</div>
      </div>
      <div className="mt-4 h-1.5 rounded-full bg-white/10 overflow-hidden">
        <div className="h-full w-3/5 bg-polydash-green" />
      </div>
      <div className="mt-2 flex justify-between text-white/40">
        <span>Yes</span>
        <span>No</span>
      </div>
      <p className="mt-4 text-white/30">&gt; example market_</p>
    </Frame>
  )
}

function StakingVisual() {
  return (
    <Frame title="polydash staking · pool">
      <div className="flex items-center justify-between">
        <span className="text-white text-[13px]">TOKEN → REWARD</span>
        <span className="rounded-full bg-polydash-green/15 text-polydash-green px-2.5 py-0.5">LIVE</span>
      </div>
      <div className="mt-4 space-y-2 text-white/70">
        {[
          ['Your stake', '1,000 TOKEN'],
          ['Earned', '12.48 REWARD'],
          ['Claim fee', '2%'],
          ['Chain', 'Robinhood'],
        ].map(([k, v]) => (
          <div key={k} className="flex justify-between border-b border-white/5 pb-2">
            <span className="text-white/40">{k}</span>
            <span>{v}</span>
          </div>
        ))}
      </div>
      <div className="mt-5 grid grid-cols-2 gap-2">
        <div className="rounded-lg bg-polydash-green text-black text-center py-2">STAKE</div>
        <div className="rounded-lg border border-white/15 text-white/70 text-center py-2">CLAIM</div>
      </div>
      <p className="mt-4 text-white/30">&gt; example view_</p>
    </Frame>
  )
}

export default function ProductHeroVisual({ slug }: { slug: ProductSlug }) {
  if (slug === 'staking') return <StakingVisual />
  if (slug === 'poly-trader') return <TraderVisual />
  if (slug === 'poly-pad') return <PadVisual />
  return <PredictVisual />
}
