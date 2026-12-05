import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowUpRight, ArrowRight } from 'lucide-react'
import PdFooter from '../../../components/polydash/pd-footer'
import ProductHeroVisual from '../../../components/polydash/product-hero-visual'
import TermsGate from '../../../components/polydash/terms-gate'
import { PRODUCT_DETAILS, getProductDetail } from '../../../lib/products-data'

export function generateStaticParams() {
  return PRODUCT_DETAILS.map((p) => ({ slug: p.slug }))
}

export function generateMetadata({ params }: { params: { slug: string } }): Metadata {
  const product = getProductDetail(params.slug)
  if (!product) return { title: 'Polydash' }
  return {
    title: `${product.name} - Polydash`,
    description: product.subcopy,
  }
}

function Eyebrow({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-block text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase mb-4">
      {children}
    </span>
  )
}

function AppButton({ href, label, dark = false }: { href: string; label: string; dark?: boolean }) {
  const cls = `inline-flex items-center justify-center gap-1.5 font-medium text-[13px] px-4 py-2 rounded-full transition-colors ${
    dark ? 'bg-black text-white hover:bg-black/80' : 'bg-polydash-green text-black hover:bg-polydash-green-light'
  }`
  if (href.startsWith('/')) {
    return (
      <Link href={href} className={cls}>
        {label}
        <ArrowRight className="h-3.5 w-3.5" />
      </Link>
    )
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cls}>
      {label}
      <ArrowUpRight className="h-3.5 w-3.5" />
    </a>
  )
}

export default function ProductPage({ params }: { params: { slug: string } }) {
  const product = getProductDetail(params.slug)
  if (!product) notFound()
  const others = PRODUCT_DETAILS.filter((p) => p.slug !== product.slug)

  return (
    <main className="min-h-screen bg-polydash-ink text-white">
      <TermsGate product={product.slug} />
      {/* Hero */}
      <section className="relative overflow-hidden">
        <div className="absolute -top-40 right-0 h-[480px] w-[480px] rounded-full bg-polydash-green/10 blur-3xl pointer-events-none" />
        <div className="relative mx-auto max-w-container px-5 sm:px-8 pt-16 sm:pt-24 pb-16 sm:pb-24 grid lg:grid-cols-2 gap-12 items-center">
          <div>
            <Eyebrow>{product.eyebrow}</Eyebrow>
            <h1 className="text-display font-semibold leading-[1.05]">
              {product.headline[0]}
              <br />
              <span className="text-polydash-green">{product.headline[1]}</span>
            </h1>
            <p className="mt-6 max-w-lg text-base sm:text-lg leading-relaxed text-white/60">{product.subcopy}</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <AppButton href={product.appUrl} label={product.ctaLabel} />
              <a
                href="#how-it-works"
                className="inline-flex items-center justify-center font-medium text-[13px] px-4 py-2 rounded-full border border-white/15 text-white hover:bg-white/5 transition-colors"
              >
                How it works
              </a>
            </div>
          </div>
          <div className="flex justify-center lg:justify-end">
            <ProductHeroVisual slug={product.slug} />
          </div>
        </div>
      </section>

      {/* Use cases */}
      <section className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-24">
        <Eyebrow>Use cases</Eyebrow>
        <h2 className="text-display-sm font-semibold max-w-2xl">{product.useCasesTitle}</h2>
        <div className="mt-10 grid md:grid-cols-2 gap-4">
          {product.useCases.map((u, i) => (
            <div
              key={u.title}
              className={`rounded-2xl border border-white/10 bg-white/[0.03] p-6 sm:p-8 ${i === 0 ? 'md:col-span-2' : ''}`}
            >
              <span className="font-mono text-xs text-polydash-green">0{i + 1}</span>
              <h3 className="mt-3 text-lg font-semibold">{u.title}</h3>
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-white/50">{u.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* How it works */}
      <section id="how-it-works" className="scroll-mt-20 border-y border-white/10 bg-white/[0.02]">
        <div className="mx-auto max-w-3xl px-5 sm:px-8 py-16 sm:py-24">
          <div className="text-center">
            <Eyebrow>{product.stepsEyebrow}</Eyebrow>
            <h2 className="text-display-sm font-semibold">{product.stepsTitle}</h2>
            <p className="mt-4 text-white/50">{product.stepsSub}</p>
          </div>
          <ol className="mt-12 space-y-3">
            {product.steps.map((s, i) => (
              <li key={s.title} className="flex gap-4 rounded-xl border border-white/10 bg-polydash-ink p-5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-polydash-green/10 font-mono text-xs text-polydash-green">
                  {i + 1}
                </span>
                <div>
                  <h3 className="text-[15px] font-semibold">{s.title}</h3>
                  <p className="mt-1 text-sm text-white/50">{s.desc}</p>
                </div>
              </li>
            ))}
          </ol>
          <div className="mt-8 text-center">
            <AppButton href={product.appUrl} label={product.ctaLabel} />
          </div>
        </div>
      </section>

      {/* Highlights */}
      <section className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-20">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-8 text-center">
          {product.highlights.map((h) => (
            <div key={h.label}>
              <p className="text-3xl sm:text-4xl font-semibold tracking-tight">{h.value}</p>
              <p className="mt-2 text-[11px] font-mono uppercase tracking-[0.15em] text-white/40">{h.label}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Features */}
      <section className="mx-auto max-w-container px-5 sm:px-8 pb-16 sm:pb-24">
        <Eyebrow>Why {product.name}</Eyebrow>
        <h2 className="text-display-sm font-semibold">Built for real usage.</h2>
        <div className="mt-10 grid md:grid-cols-2 gap-4">
          {product.features.map((f) => (
            <div
              key={f.title}
              className={`relative overflow-hidden rounded-2xl p-6 sm:p-8 min-h-[240px] flex flex-col justify-end ${
                f.tone === 'green' ? 'bg-polydash-green text-black' : 'bg-white/[0.04] border border-white/10'
              }`}
            >
              <div
                className={`absolute inset-0 pointer-events-none opacity-20 ${
                  f.tone === 'green'
                    ? 'bg-[repeating-linear-gradient(90deg,rgba(0,0,0,0.25)_0_1px,transparent_1px_14px)]'
                    : 'bg-[repeating-linear-gradient(90deg,rgba(0,230,118,0.4)_0_1px,transparent_1px_14px)]'
                }`}
              />
              <h3 className="relative text-xl font-semibold">{f.title}</h3>
              <p className={`relative mt-2 max-w-md text-sm leading-relaxed ${f.tone === 'green' ? 'text-black/70' : 'text-white/50'}`}>
                {f.desc}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Other products */}
      <section className="mx-auto max-w-container px-5 sm:px-8 pb-16 sm:pb-24">
        <Eyebrow>Ecosystem</Eyebrow>
        <h2 className="text-display-sm font-semibold">More from Polydash.</h2>
        <div className="mt-10 grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {others.map((o) => (
            <Link
              key={o.slug}
              href={`/products/${o.slug}`}
              className="group rounded-2xl border border-white/10 bg-white/[0.03] p-6 hover:border-polydash-green/50 transition-colors"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-semibold">{o.name}</h3>
                <ArrowRight className="h-4 w-4 text-white/40 group-hover:text-polydash-green transition-colors" />
              </div>
              <p className="mt-2 text-sm text-white/50 line-clamp-2">{o.subcopy}</p>
            </Link>
          ))}
        </div>
      </section>

      {/* Closing CTA */}
      <section className="bg-polydash-green text-black">
        <div className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-20 flex flex-col md:flex-row md:items-end md:justify-between gap-6">
          <div>
            <h2 className="text-display-sm font-semibold">{product.closingTitle}</h2>
            <p className="mt-3 text-black/70">{product.closingSub}</p>
            {product.disclaimer && <p className="mt-2 text-sm text-black/70">{product.disclaimer}</p>}
          </div>
          <div className="flex flex-wrap gap-3">
            <AppButton href={product.appUrl} label={product.ctaLabel} dark />
            <Link
              href="/about"
              className="inline-flex items-center justify-center font-medium text-[13px] px-4 py-2 rounded-full border border-black/20 hover:bg-black/5 transition-colors"
            >
              About Polydash
            </Link>
          </div>
        </div>
      </section>

      <PdFooter />
    </main>
  )
}
