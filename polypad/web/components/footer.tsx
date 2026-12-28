import Image from 'next/image';
import Link from 'next/link';

type FooterLink = { label: string; href: string; external?: boolean };

const columns: { title: string; links: FooterLink[] }[] = [
  {
    title: 'Product',
    links: [
      { label: 'Explore', href: '/' },
      { label: 'Create', href: '/create' },
      { label: 'Tokenized Funds', href: '/funds' },
      { label: 'Bonds', href: '/bond' },
      { label: 'Treasury', href: '/treasury' },
      { label: 'Stake', href: '/stake' },
      { label: 'NFTs', href: '/nfts' },
      { label: 'Pulse', href: '/pulse' },
    ],
  },
  {
    title: 'Agents',
    links: [
      { label: 'Agents', href: '/agents' },
      { label: 'Agent Accounts', href: '/agents/accounts' },
      { label: 'Agent Wallets', href: '/agents/wallets' },
      { label: 'Build', href: '/build' },
      { label: 'Docs', href: '/docs' },
      { label: 'Contracts', href: '/contracts' },
      { label: 'Security', href: '/security' },
      { label: 'Audits', href: '/audits' },
    ],
  },
  {
    title: 'Activity',
    links: [
      { label: 'Portfolio', href: '/portfolio' },
      { label: 'Leaderboard', href: '/leaderboard' },
      { label: 'Buybacks', href: '/buybacks' },
      { label: 'POLYDASH Rewards Pool', href: '/rewards-pool' },
      { label: 'Airdrop slice', href: '/slice' },
      { label: 'Status', href: '/status' },
      { label: 'Changelog', href: '/changelog' },
      { label: 'Pricing', href: '/pricing' },
    ],
  },
  {
    title: 'Company',
    links: [
      { label: 'About', href: '/about' },
      { label: 'How it works', href: '/about#how-it-works' },
      { label: 'FAQ', href: '/about#faq' },
      { label: 'Brand kit', href: '/brand' },
      { label: 'Contact', href: '/contact' },
      { label: 'Terms', href: '/terms' },
      { label: 'Privacy', href: '/privacy' },
      { label: 'Risk disclosure', href: '/risk' },
    ],
  },
];

function XIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="currentColor">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.45-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117L17.083 19.77Z" />
    </svg>
  );
}

function InstagramIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
      <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
    </svg>
  );
}

export function Footer() {
  return (
    <footer className="border-t border-white/10 bg-[#0A0A0A] text-white">
      <div className="mx-auto max-w-container px-5 py-8 sm:px-8 sm:py-10">
        <div className="grid grid-cols-2 gap-x-6 gap-y-8 lg:grid-cols-[1.4fr_1fr_1fr_1fr_1fr]">
          <div className="col-span-2 lg:col-span-1">
            <Link href="/" className="inline-flex items-center gap-2">
              <Image src="/polydash-mark-white.png" alt="Polypad logo" width={26} height={26} className="h-[26px] w-[26px]" />
              <span className="text-lg font-semibold tracking-tight">Polypad</span>
            </Link>
            <p className="mt-3 max-w-xs text-[13px] leading-relaxed text-white/65">
              Launch, trade and stake tokens, and create tokenized funds, on Robinhood Chain.
            </p>
            <a
              href="mailto:Polyteam@dasheco.xyz"
              className="mt-2 block text-[13px] text-white/65 transition-colors hover:text-white"
            >
              Polyteam@dasheco.xyz
            </a>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <a
                href="https://x.com/Polydash_"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-9 items-center gap-2 rounded-xl border border-white/10 px-3 text-[13px] text-white/80 transition-colors hover:border-white/25 hover:text-white"
                aria-label="Polypad on X (@Polydash_)"
              >
                <XIcon className="h-3.5 w-3.5" />
                @Polydash_
              </a>
              <a
                href="https://www.instagram.com/polydash_/"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-9 items-center gap-2 rounded-xl border border-white/10 px-3 text-[13px] text-white/80 transition-colors hover:border-white/25 hover:text-white"
                aria-label="Polypad on Instagram (@polydash_)"
              >
                <InstagramIcon className="h-3.5 w-3.5" />
                @polydash_
              </a>
            </div>
          </div>
          {columns.map((col) => (
            <nav key={col.title} aria-label={col.title}>
              <h2 className="mb-3 text-xs font-semibold uppercase tracking-widest text-white/55">{col.title}</h2>
              <ul className="space-y-0.5">
                {col.links.map((l) => (
                  <li key={l.label}>
                    <Link href={l.href} className="inline-flex min-h-7 items-center text-[13px] text-white/70 transition-colors hover:text-white">
                      {l.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
                <div className="mt-4 flex flex-wrap items-center gap-3 text-[13px]">
          <a
            href="https://glama.ai/mcp/connectors/family.polypad/polypad"
            target="_blank"
            rel="noopener noreferrer"
            className="text-white/70 transition-colors hover:text-white"
          >
            Polypad on Glama
          </a>
          <a href="https://aiagentsdirectory.com" target="_blank" rel="noopener noreferrer">
            <img
              src="https://aiagentsdirectory.com/featured-badge.svg"
              alt="Featured on AI Agents Directory"
              width={160}
              height={40}
            />
          </a>
        </div>
        <div className="mt-8 flex flex-col gap-2 border-t border-white/10 pt-5 text-xs text-white/55 sm:flex-row sm:items-center sm:justify-between sm:text-[13px]">
          <p>© 2026 Polypad</p>
          <p>Not financial advice. Scans are not audits.</p>
        </div>
      </div>
    </footer>
  );
}
