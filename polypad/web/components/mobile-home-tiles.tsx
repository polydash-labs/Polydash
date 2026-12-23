import Link from 'next/link';
import {
  BookOpen,
  Bot,
  Coins,
  Terminal,
  Landmark,
  Layers,
  Rocket,
  Wallet,
} from 'lucide-react';

// Mobile-only icon tiles right after the home hero: the whole marketplace
// in one glance, one-word labels, real routes. Tokens live in the home
// page's #tokens section (no /tokens index route exists).
const tiles = [
  { href: '/create', label: 'Create', icon: Rocket },
  { href: '/agents', label: 'Agents', icon: Bot },
  { href: '/#tokens', label: 'Tokens', icon: Coins },
  { href: '/funds', label: 'Funds', icon: Landmark },
  { href: '/stake', label: 'Stake', icon: Layers },
  { href: '/portfolio', label: 'Portfolio', icon: Wallet },
  { href: '/build', label: 'Build', icon: Terminal },
  { href: '/docs', label: 'Docs', icon: BookOpen },
];

export function MobileHomeTiles() {
  return (
    <nav aria-label="Explore Polypad" className="mx-auto max-w-container px-5 pb-10 min-[769px]:hidden">
      <div className="grid grid-cols-4 gap-2.5">
        {tiles.map((tile) => {
          const Icon = tile.icon;
          return (
            <Link
              key={tile.label}
              href={tile.href}
              className="flex min-h-[76px] flex-col items-center justify-center gap-2 rounded-2xl border border-white/10 bg-white/[0.03] px-1 py-3 text-[12px] font-medium text-white/80 transition-colors active:border-emerald-500/50 active:bg-emerald-500/10 active:text-emerald-300"
            >
              <span className="flex h-10 w-10 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
                <Icon className="h-5 w-5" strokeWidth={1.75} />
              </span>
              {tile.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
