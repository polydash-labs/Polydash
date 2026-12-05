'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { Download, FileText, Menu, X } from 'lucide-react'
import { APP_PAGES, NAV_LINKS, SOCIAL_LINKS } from '../../lib/site-data'

function Anchor({
  href,
  external,
  className,
  children,
  onClick,
}: {
  href: string
  external?: boolean
  className?: string
  children: React.ReactNode
  onClick?: () => void
}) {
  if (external) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={className} onClick={onClick}>
        {children}
      </a>
    )
  }
  return (
    <Link href={href} className={className} onClick={onClick}>
      {children}
    </Link>
  )
}

export default function SiteNav({ light }: { light: boolean }) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    document.body.style.overflow = open ? 'hidden' : ''
    return () => {
      document.body.style.overflow = ''
    }
  }, [open])

  // Theme tokens: light (Base-style) on light routes, dark elsewhere.
  const bar = light
    ? 'bg-white/70 border-black/5'
    : 'bg-[#0A0A0A]/70 border-white/10'
  const wordmark = light ? 'text-black' : 'text-white'
  const iconBtn = light
    ? 'text-black hover:bg-black/[0.05]'
    : 'text-white hover:bg-white/10'
  const navLink = light
    ? 'text-black/70 hover:text-black'
    : 'text-white/70 hover:text-white'

  const panel = light ? 'bg-white text-black' : 'bg-[#0A0A0A] text-white'
  const panelBorder = light ? 'border-black/5' : 'border-white/10'
  const rowHover = light ? 'hover:bg-black/[0.05]' : 'hover:bg-white/[0.06]'
  const muted = light ? 'text-black/50' : 'text-white/50'
  const rowText = light ? 'text-black/80' : 'text-white/80'

  return (
    <>
      <header
        className={`fixed top-0 inset-x-0 z-50 h-14 border-b backdrop-blur-xl transition-colors ${bar}`}
      >
        <div className="mx-auto max-w-container h-full px-4 sm:px-6 flex items-center justify-between gap-2">
          {/* Left: brand */}
          <Link href="/" className="flex items-center gap-2 shrink-0">
              <Image
                src={light ? '/polydash-mark-black.png' : '/polydash-mark-white.png'}
                alt="Polydash logo"
                width={26}
                height={26}
                className="h-[26px] w-[26px]"
                priority
              />
              <span className={`text-[18px] font-bold tracking-tight ${wordmark}`}>Polydash</span>
          </Link>

          {/* Center: desktop link row */}
          <nav className="hidden lg:flex items-center gap-5 xl:gap-6 min-w-0" aria-label="Primary">
            {NAV_LINKS.map((link) => (
              <Anchor
                key={link.label}
                href={link.href}
                external={link.external}
                className={`text-sm font-medium whitespace-nowrap transition-colors ${navLink}`}
              >
                {link.label}
              </Anchor>
            ))}
          </nav>

          {/* Right: Whitepaper + Polypad App + hamburger.
              Dasheco is descriptive only — the Polypad App button is the way
              to the operational site, and nothing here connects a wallet. */}
          <div className="flex items-center gap-2 shrink-0">
          <a
            href="/polydash-whitepaper.pdf"
            target="_blank"
            rel="noopener noreferrer"
            className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.03] px-3.5 py-2 text-sm font-medium text-white/85 transition-colors hover:border-white/30 hover:text-white"
          >
            <FileText className="h-4 w-4" />
            Whitepaper
          </a>
          <a
            href="https://polypad.family"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-full bg-polydash-green px-4 sm:px-5 py-2.5 text-sm font-semibold text-black transition-all hover:bg-polydash-green-light shadow-[0_0_24px_-4px_rgba(0,230,118,0.65)] hover:shadow-[0_0_32px_-2px_rgba(0,230,118,0.8)]"
          >
            <Image
              src="/polydash-mark-black.png"
              alt=""
              width={18}
              height={18}
              className="h-[18px] w-[18px]"
            />
            Polypad App
          </a>
          <button
            aria-label="Open menu"
            onClick={() => setOpen(true)}
            className={`-mr-2 h-10 w-10 flex items-center justify-center rounded-full transition-colors ${iconBtn}`}
          >
            <Menu className="h-6 w-6" />
          </button>
          </div>
        </div>
      </header>

      {/* Drawer */}
      {open && (
        <div className="fixed inset-0 z-[70]">
          <div
            className="absolute inset-0 bg-black/40 backdrop-blur-sm"
            onClick={() => setOpen(false)}
          />
          <div
            className={`absolute right-0 top-0 h-full w-[86%] max-w-sm shadow-2xl flex flex-col ${panel}`}
          >
            {/* Drawer header */}
            <div className={`flex items-center justify-between h-14 px-4 border-b ${panelBorder}`}>
              <Link href="/" onClick={() => setOpen(false)} className="flex items-center gap-2">
                <Image
                  src={light ? '/polydash-mark-black.png' : '/polydash-mark-white.png'}
                  alt="Polydash logo"
                  width={24}
                  height={24}
                  className="h-6 w-6"
                />
                <span className="text-lg font-bold tracking-tight">Polydash</span>
              </Link>
              <button
                aria-label="Close menu"
                onClick={() => setOpen(false)}
                className={`h-10 w-10 flex items-center justify-center rounded-full ${rowHover}`}
              >
                <X className="h-6 w-6" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-3 py-4">
              {/* Primary actions */}
              <div className="mb-5 px-1 space-y-2">
                <a
                  href="https://polypad.family"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setOpen(false)}
                  className="flex items-center justify-center gap-2 rounded-full bg-polydash-green px-4 py-3 text-[15px] font-semibold text-black shadow-[0_0_24px_-4px_rgba(0,230,118,0.65)]"
                >
                  <Image
                    src="/polydash-mark-black.png"
                    alt=""
                    width={18}
                    height={18}
                    className="h-[18px] w-[18px]"
                  />
                  Open Polypad App
                </a>
                <a
                  href="/polydash-ai-infrastructure-brochure.pdf"
                  download="Polydash-AI-Infrastructure-Brochure.pdf"
                  onClick={() => setOpen(false)}
                  className="flex items-center justify-center gap-2 rounded-full border border-white/15 bg-white/[0.03] px-4 py-3 text-[15px] font-medium text-white"
                >
                  <Download className="h-4 w-4" />
                  Download AI Infra brochure
                </a>
              </div>

              {/* Navigate */}
              <p className={`px-3 mb-1.5 text-[11px] font-semibold tracking-widest uppercase ${muted}`}>
                Navigate
              </p>
              <div className="mb-5">
                {APP_PAGES.map((link) => (
                  <Anchor
                    key={link.label}
                    href={link.href}
                    external={link.external}
                    onClick={() => setOpen(false)}
                    className={`block px-3 py-3 text-[15px] font-medium rounded-xl transition-colors ${rowText} ${rowHover}`}
                  >
                    {link.label}
                  </Anchor>
                ))}
              </div>

              {/* Connect */}
              <p className={`px-3 mb-1.5 text-[11px] font-semibold tracking-widest uppercase ${muted}`}>
                Connect
              </p>
              <div className="space-y-0.5">
                {SOCIAL_LINKS.map((link) => (
                  <Anchor
                    key={link.label}
                    href={link.href}
                    external={link.external}
                    onClick={() => setOpen(false)}
                    className={`block px-3 py-3 text-[15px] font-medium rounded-xl transition-colors ${rowText} ${rowHover}`}
                  >
                    {link.label}
                  </Anchor>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
