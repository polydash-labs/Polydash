'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Bot,
  Coins,
  Home,
  Landmark,
  Layers,
  Menu,
  Rocket,
  Tag,
  Wallet,
  X,
} from 'lucide-react';
import { cn } from '@/lib/utils';

// Mobile simplicity chrome (≤768px only; hidden from 769px up):
// - a fixed bottom nav with the five core destinations (More opens a sheet),
// - an easy Back pill on subpages.
// The white-label embed (/embed/*) runs on other people's sites and gets
// none of this chrome, same as the site assistant.

type NavItem = { href: string; label: string; icon: typeof Home; exact?: boolean };

const primaryItems: NavItem[] = [
  { href: '/', label: 'Home', icon: Home, exact: true },
  { href: '/create', label: 'Create', icon: Rocket },
  { href: '/agents', label: 'Agents', icon: Bot },
  { href: '/funds', label: 'Funds', icon: Landmark },
];

// Tokens live in the home page's #tokens section (there is no /tokens
// index route; /token/[address] is a detail page).
const moreItems: NavItem[] = [
  { href: '/#tokens', label: 'Tokens', icon: Coins },
  { href: '/stake', label: 'Staking', icon: Layers },
  { href: '/portfolio', label: 'Portfolio', icon: Wallet },
  { href: '/docs', label: 'Docs', icon: BookOpen },
  { href: '/pricing', label: 'Pricing', icon: Tag },
];

const morePrefixes = ['/stake', '/portfolio', '/docs', '/pricing', '/token'];

function isActive(pathname: string | null, item: NavItem) {
  if (!pathname) return false;
  if (item.exact) return pathname === item.href;
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}

export function MobileBottomNav() {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);

  // Close the sheet on navigation and on Escape.
  useEffect(() => { setMoreOpen(false); }, [pathname]);
  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMoreOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [moreOpen]);

  if (pathname?.startsWith('/embed')) return null;

  const moreActive = !!pathname && morePrefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));

  return (
    <>
      {moreOpen && (
        <button
          type="button"
          aria-label="Close more menu"
          onClick={() => setMoreOpen(false)}
          className="fixed inset-0 z-40 bg-black/70 min-[769px]:hidden"
        />
      )}
      {moreOpen && (
        <div
          role="dialog"
          aria-label="More destinations"
          className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom,0px))] z-40 rounded-t-3xl border-t border-white/10 bg-[#0A0A0A] px-4 pb-4 pt-3 shadow-2xl shadow-black/60 min-[769px]:hidden"
        >
          <div className="mb-2 flex items-center justify-between">
            <p className="text-[13px] font-semibold text-white">More</p>
            <button
              type="button"
              aria-label="Close more menu"
              onClick={() => setMoreOpen(false)}
              className="flex h-11 w-11 items-center justify-center rounded-full text-white/70 transition-colors hover:bg-white/10 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <div className="grid grid-cols-5 gap-2">
            {moreItems.map((item) => {
              const Icon = item.icon;
              const active = isActive(pathname, item);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMoreOpen(false)}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex min-h-[64px] flex-col items-center justify-center gap-1.5 rounded-2xl border px-1 py-2 text-[11px] font-medium transition-colors',
                    active
                      ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300'
                      : 'border-white/10 bg-white/[0.03] text-white/70 active:bg-white/10',
                  )}
                >
                  <Icon className="h-5 w-5" strokeWidth={1.75} />
                  {item.label}
                </Link>
              );
            })}
          </div>
        </div>
      )}

      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-[#0A0A0A]/95 pb-[env(safe-area-inset-bottom,0px)] backdrop-blur-xl min-[769px]:hidden"
      >
        <div className="grid h-16 grid-cols-5">
          {primaryItems.map((item) => {
            const Icon = item.icon;
            const active = isActive(pathname, item);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors',
                  active ? 'text-emerald-400' : 'text-white/60 active:text-white',
                )}
              >
                <Icon className="h-[22px] w-[22px]" strokeWidth={active ? 2.25 : 1.75} />
                {item.label}
              </Link>
            );
          })}
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((v) => !v)}
            className={cn(
              'flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors',
              moreOpen || moreActive ? 'text-emerald-400' : 'text-white/60 active:text-white',
            )}
          >
            <Menu className="h-[22px] w-[22px]" strokeWidth={moreOpen || moreActive ? 2.25 : 1.75} />
            More
          </button>
        </div>
      </nav>
    </>
  );
}

export function MobileBackButton() {
  const pathname = usePathname();
  const router = useRouter();

  if (!pathname || pathname === '/' || pathname.startsWith('/embed')) return null;

  const goBack = () => {
    if (window.history.length > 1) router.back();
    else router.push('/');
  };

  return (
    <button
      type="button"
      onClick={goBack}
      aria-label="Go back"
      className="fixed left-3 top-[calc(3.5rem+env(safe-area-inset-top,0px)+0.5rem)] z-40 inline-flex h-12 min-w-12 items-center gap-1 rounded-full border border-white/15 bg-[#0A0A0A]/85 px-4 text-[14px] font-medium text-white shadow-lg shadow-black/40 backdrop-blur-xl transition-colors active:bg-white/10 min-[769px]:hidden"
    >
      <ArrowLeft className="h-5 w-5" strokeWidth={2} />
      Back
    </button>
  );
}
