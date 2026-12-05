import { Download } from 'lucide-react'
import PdFooter from '../../components/polydash/pd-footer'

type Variant = { label: string; href: string; format: string }
type Asset = {
  name: string
  desc: string
  preview: string
  previewBg: 'dark' | 'light' | 'checker'
  previewClass?: string
  variants: Variant[]
  note?: string
}

const ASSETS: Asset[] = [
  {
    name: 'Polypad cube mark',
    desc: 'The Polypad mark — the white geometric open-cube on black. The primary mark for Polypad and the AI infrastructure stack.',
    preview: '/brand/polypad-cube-white-transparent.png',
    previewBg: 'dark',
    variants: [
      { label: 'Transparent · White · PNG', href: '/brand/polypad-cube-white-transparent.png', format: 'PNG · 1024×1024' },
      { label: 'Transparent · Black · PNG', href: '/brand/polypad-cube-black-transparent.png', format: 'PNG · 1024×1024' },
      { label: 'On dark · JPG', href: '/brand/polypad-logo.jpg', format: 'JPG · 1024×1024' },
    ],
  },
  {
    name: 'Polydash mark',
    desc: 'The Polydash cube mark, as used across the site header and app. Available transparent in white and black, PNG and SVG.',
    preview: '/brand/polydash-mark-white-512.png',
    previewBg: 'dark',
    variants: [
      { label: 'Transparent · White · PNG', href: '/brand/polydash-mark-white-512.png', format: 'PNG · 512×512' },
      { label: 'Transparent · Black · PNG', href: '/brand/polydash-mark-black-512.png', format: 'PNG · 512×512' },
      { label: 'Transparent · White · SVG', href: '/brand/polydash-mark-white-transparent.svg', format: 'SVG' },
      { label: 'Transparent · Black · SVG', href: '/brand/polydash-mark-black-transparent.svg', format: 'SVG' },
      { label: 'On dark · SVG', href: '/brand/polydash-mark-32.svg', format: 'SVG · rounded tile' },
    ],
  },
  {
    name: 'Polydash lockup',
    desc: 'The full Polydash lockup — cube mark with the PolyDash wordmark. Use it when the name needs to appear with the mark.',
    preview: '/brand/polydash-mark-256.png',
    previewBg: 'dark',
    variants: [
      { label: 'On dark · PNG', href: '/brand/polydash-mark-256.png', format: 'PNG · 256×256' },
    ],
    note: 'No clean transparent version exists for this lockup — its burst background does not separate cleanly from the mark. Use the cube mark above when you need transparency.',
  },
  {
    name: 'Polydash banner',
    desc: 'The wide Polydash banner for headers and social covers.',
    preview: '/brand/polydash-banner-1360x430.png',
    previewBg: 'dark',
    previewClass: 'w-full max-w-xl',
    variants: [
      { label: 'Banner · PNG', href: '/brand/polydash-banner-1360x430.png', format: 'PNG · 1360×430' },
    ],
  },
]

const RULES = [
  {
    title: 'Clear space',
    desc: 'Leave at least the height of one cube panel empty around the mark on every side. Nothing else enters that space — no text, no other logos, no edges.',
  },
  {
    title: 'Dark vs light',
    desc: 'Use the white mark on dark backgrounds and the black mark on light backgrounds. Never put the white mark on a light background, or the black mark on a dark one.',
  },
  {
    title: 'Don’t stretch or recolor',
    desc: 'Never stretch, squash, rotate or recolor the mark. Use the files as supplied — white, black, or the original on-dark version. No gradients, shadows or effects on the mark itself.',
  },
  {
    title: 'Minimum size',
    desc: 'Don’t use the cube mark smaller than 24px on screen. Below that, it stops reading as a cube. The lockup needs at least 120px wide.',
  },
  {
    title: 'Busy backgrounds',
    desc: 'Place the mark on a flat background, or on a solid tile. Don’t place it over photos, gradients or patterns where the edges get lost.',
  },
  {
    title: 'What the mark means',
    desc: 'The open cube is Polypad — the open, composable infrastructure for agents. Use it for Polypad and the AI infra stack; use the Polydash lockup for the company as a whole.',
  },
]

function PreviewBg({ bg, children }: { bg: Asset['previewBg']; children: React.ReactNode }) {
  if (bg === 'checker') {
    return (
      <div
        className="rounded-xl border border-white/10 p-6 flex items-center justify-center min-h-[180px]"
        style={{
          backgroundImage:
            'linear-gradient(45deg, #1a1a1a 25%, transparent 25%), linear-gradient(-45deg, #1a1a1a 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #1a1a1a 75%), linear-gradient(-45deg, transparent 75%, #1a1a1a 75%)',
          backgroundSize: '16px 16px',
          backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
          backgroundColor: '#2a2a2a',
        }}
      >
        {children}
      </div>
    )
  }
  return (
    <div
      className={`rounded-xl border border-white/10 p-6 flex items-center justify-center min-h-[180px] ${
        bg === 'dark' ? 'bg-[#0A0A0A]' : 'bg-white'
      }`}
    >
      {children}
    </div>
  )
}

export default function BrandingPage() {
  return (
    <main className="min-h-screen bg-[#0A0A0A] text-white">
      <section className="relative overflow-hidden pd-soft-bg">
        <div className="absolute inset-0 pd-grid-fade pointer-events-none" />
        <div className="relative mx-auto max-w-container px-5 sm:px-8 pt-20 sm:pt-28 pb-14 sm:pb-20">
          <div className="max-w-3xl">
            <span className="inline-block text-[11px] sm:text-xs font-semibold tracking-[0.2em] text-polydash-green uppercase mb-5">
              Brand assets
            </span>
            <h1 className="text-display font-semibold text-white">Branding</h1>
            <p className="mt-6 max-w-xl text-base sm:text-lg leading-relaxed text-white/60">
              Every Polydash and Polypad logo, downloadable — on dark, on light, and with real
              transparency where it exists. Use them as supplied; the rules below keep them
              looking right.
            </p>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-20">
        <div className="grid gap-4 lg:grid-cols-2">
          {ASSETS.map((a) => (
            <article key={a.name} className="rounded-2xl border border-white/10 bg-[#111111] p-6 sm:p-8">
              <h2 className="text-xl font-semibold text-white">{a.name}</h2>
              <p className="mt-2 text-sm leading-relaxed text-white/60">{a.desc}</p>
              <div className="mt-5">
                <PreviewBg bg={a.previewBg}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={a.preview}
                    alt={`${a.name} preview`}
                    className={`h-40 w-auto object-contain ${a.previewClass ?? ''}`}
                    loading="lazy"
                  />
                </PreviewBg>
              </div>
              <div className="mt-5 flex flex-wrap gap-2">
                {a.variants.map((v) => (
                  <a
                    key={v.label}
                    href={v.href}
                    download
                    className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.03] px-3.5 py-2 text-[13px] font-medium text-white transition-colors hover:border-polydash-green/50 hover:text-polydash-green"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {v.label}
                    <span className="text-white/40">· {v.format}</span>
                  </a>
                ))}
              </div>
              {a.note && (
                <p className="mt-4 text-xs leading-relaxed text-white/50">{a.note}</p>
              )}
            </article>
          ))}
        </div>

        <div className="mt-14">
          <h2 className="text-2xl font-semibold text-white">Usage rules</h2>
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {RULES.map((r) => (
              <div key={r.title} className="rounded-2xl border border-white/10 bg-[#111111] p-6">
                <h3 className="text-[15px] font-semibold text-white">{r.title}</h3>
                <p className="mt-2 text-[13px] leading-relaxed text-white/60">{r.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <PdFooter />
    </main>
  )
}
