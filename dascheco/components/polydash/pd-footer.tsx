'use client'

import { useState } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import { Check, Copy, ShoppingCart } from 'lucide-react'
import { CONTACT_EMAIL, NAV_LINKS, POLYDASH_BUY_URL, PRODUCTS, POLYDASH_TOKEN, RELAY_ONRAMP_URL } from '../../lib/site-data'

function FooterLink({
  href,
  external,
  children,
}: {
  href: string
  external?: boolean
  children: React.ReactNode
}) {
  const cls = 'text-sm text-white/60 hover:text-polydash-green transition-colors'
  if (external) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={cls}>
        {children}
      </a>
    )
  }
  return (
    <Link href={href} className={cls}>
      {children}
    </Link>
  )
}

function ContractAddress() {
  const [copied, setCopied] = useState(false)
  const address = POLYDASH_TOKEN.address

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (err) {
      console.error('Failed to copy contract address', err)
    }
  }

  return (
    <div className="mt-6 max-w-sm">
      <p className="text-xs font-semibold tracking-widest text-white/50 uppercase mb-2">
        $POLYDASH contract (Robinhood Chain)
      </p>
      <div className="flex items-center gap-2 rounded-xl bg-[#1A1B1F] border border-white/10 pl-3 pr-1.5 py-1.5">
        <code className="flex-1 min-w-0 truncate font-mono text-xs text-white/80">{address}</code>
        <button
          type="button"
          onClick={copy}
          aria-label="Copy $POLYDASH contract address"
          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-polydash-green hover:bg-polydash-green-light text-white text-xs font-medium px-2.5 py-1.5 transition-colors"
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </div>
  )
}

export default function PdFooter({ showContract = false }: { showContract?: boolean }) {
  return (
    <footer className="bg-[#0A0A0A] border-t border-white/10">
      <div className="mx-auto max-w-container px-5 sm:px-8 py-16 sm:py-20">
        <div className="grid gap-12 lg:grid-cols-[1.4fr_1fr_1fr]">
          <div>
            <Link href="/" className="flex items-center gap-2.5">
              <Image
                src="/polydash-mark-white.png"
                alt="Polydash logo"
                width={30}
                height={30}
                className="h-[30px] w-[30px]"
              />
              <span className="text-xl font-bold tracking-tight text-white">Polydash</span>
            </Link>
            <p className="mt-5 text-sm text-white/60 max-w-sm leading-relaxed">
              Tokenized funds and AI infrastructure for Robinhood Chain — funds, agents, launches
              and staking.
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-2">
              <a
                href={POLYDASH_BUY_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-full bg-polydash-green px-4 py-2 text-sm font-semibold text-black transition-colors hover:bg-polydash-green-light"
              >
                <ShoppingCart className="h-4 w-4" />
                Buy $POLYDASH
              </a>
              <a
                href={RELAY_ONRAMP_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-sm font-medium text-white/70 hover:text-polydash-green transition-colors px-1 py-2"
              >
                No ETH? Get ETH →
              </a>
            </div>
            <p className="mt-5 text-sm text-white/60">
              Contact:{' '}
              <a
                href={`mailto:${CONTACT_EMAIL}`}
                className="text-white/85 hover:text-polydash-green transition-colors"
              >
                {CONTACT_EMAIL}
              </a>
            </p>
            <p className="mt-3 text-sm text-white/60">
              <a
                href="https://x.com/Polydash_"
                target="_blank"
                rel="noopener noreferrer"
                className="text-white/85 hover:text-polydash-green transition-colors"
              >
                X @Polydash_
              </a>
              {' · '}
              <a
                href="https://t.me/Aipolyagent_Bot"
                target="_blank"
                rel="noopener noreferrer"
                className="text-white/85 hover:text-polydash-green transition-colors"
              >
                Telegram
              </a>
              {' · '}
              <a
                href="https://github.com/polydash-labs"
                target="_blank"
                rel="noopener noreferrer"
                className="text-white/85 hover:text-polydash-green transition-colors"
              >
                GitHub
              </a>
            </p>
            {showContract && <ContractAddress />}
          </div>

          <div>
            <h4 className="text-xs font-semibold tracking-widest text-white/50 uppercase mb-4">
              Products
            </h4>
            <ul className="space-y-3">
              {PRODUCTS.map((p) => (
                <li key={p.name}>
                  <FooterLink href={p.href} external={p.external}>
                    {p.name}
                  </FooterLink>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <h4 className="text-xs font-semibold tracking-widest text-white/50 uppercase mb-4">
              Ecosystem
            </h4>
            <ul className="space-y-3">
              {NAV_LINKS.map((l) => (
                <li key={l.label}>
                  <FooterLink href={l.href} external={l.external}>
                    {l.label}
                  </FooterLink>
                </li>
              ))}
              <li>
                <FooterLink href="/branding">Branding</FooterLink>
              </li>
              <li>
                <FooterLink href="/catalog">AI Infra catalog</FooterLink>
              </li>
              <li>
                <FooterLink href="/polydash-whitepaper.pdf" external>
                  Whitepaper (PDF)
                </FooterLink>
              </li>
              <li>
                <FooterLink href="/polydash-ai-infrastructure-brochure.pdf" external>
                  AI Infra brochure (PDF)
                </FooterLink>
              </li>
              <li>
                <FooterLink href="https://github.com/polydash-labs" external>
                  GitHub
                </FooterLink>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-14 pt-8 border-t border-white/10 flex flex-col sm:flex-row items-center justify-between gap-4">
          <p className="text-sm text-white/60">
            © {new Date().getFullYear()} Polydash. All rights reserved.
          </p>
          <a
            href={`mailto:${CONTACT_EMAIL}`}
            className="text-sm text-white/60 hover:text-polydash-green transition-colors"
          >
            {CONTACT_EMAIL}
          </a>
        </div>
        <p className="mt-6 text-xs text-white/50 text-center sm:text-left">
          Not financial advice. Digital assets are volatile and you can lose money.
        </p>
      </div>
    </footer>
  )
}
