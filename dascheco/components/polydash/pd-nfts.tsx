import { ArrowUpRight, Clock, TrendingUp, Vault, Store } from 'lucide-react'

const FEATURES = [
  {
    icon: Clock,
    title: 'Commitment-window mints',
    desc: 'Fixed-price collections with a 24-hour, 3-day or 7-day commitment window.',
  },
  {
    icon: TrendingUp,
    title: 'Bonding-curve collections',
    desc: 'Holders can sell back to the pool at the curve price until the collection graduates.',
  },
  {
    icon: Vault,
    title: 'Floor vault',
    desc: 'Every collection keeps part of the mint ETH in its contract, and any holder can burn an NFT to receive their share.',
  },
  {
    icon: Store,
    title: 'Marketplace and token rewards',
    desc: 'Creators can launch collections with a marketplace and token rewards for holders.',
  },
]

export default function PdNfts() {
  return (
    <section id="nfts" className="bg-[#0A0A0A] border-t border-white/5 scroll-mt-20">
      <div className="mx-auto max-w-container px-5 sm:px-8 py-12 sm:py-16">
        <div className="grid lg:grid-cols-2 gap-8 lg:gap-16 items-end mb-12 sm:mb-16">
          <div>
            <span className="inline-block text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase mb-4">
              NFTs
            </span>
            <h2 className="text-display-sm font-semibold text-white">NFTs on Polypad</h2>
          </div>
          <div className="lg:pb-2">
            <p className="text-base text-white/60 leading-relaxed">
              Launch and collect NFT collections on Polypad with flexible mint formats built into the
              launchpad.
            </p>
            <a
              href="https://polypad.family/nfts"
              target="_blank"
              rel="noopener noreferrer"
              className="mt-5 inline-flex items-center gap-1.5 bg-polydash-green hover:bg-polydash-green-light text-black font-medium text-sm px-5 py-2.5 rounded-full transition-colors"
            >
              Explore NFTs
              <ArrowUpRight className="h-4 w-4" />
            </a>
          </div>
        </div>

        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
          {FEATURES.map((f) => (
            <div key={f.title} className="h-full rounded-xl border border-white/10 bg-[#111111] p-4 sm:p-5">
              <span className="h-9 w-9 rounded-lg bg-polydash-green/10 flex items-center justify-center">
                <f.icon className="h-[18px] w-[18px] text-polydash-green" />
              </span>
              <h3 className="mt-4 text-[15px] font-semibold tracking-tight text-white">{f.title}</h3>
              <p className="mt-1 text-[13px] leading-relaxed text-white/60">{f.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
