'use client';

/**
 * Chain switcher (Phase 0, Nov 30, 2026). Polypad runs on two chains —
 * Robinhood Chain (default) and Arbitrum One — and the wallet can sit on
 * either. The pill shows the connected chain; tapping it opens a small menu
 * to switch. It replaces the old force-switch-to-Hood flows: nothing here
 * pushes the wallet to one chain, it just offers the choice.
 *
 * Hood-only flows (launches, funds, staking, NFTs) still switch the wallet
 * to Hood when they run — they only exist on Hood until their own phases.
 */
import { useEffect, useRef, useState } from 'react';
import { useAccount, useSwitchChain } from 'wagmi';
import { Check, ChevronDown } from 'lucide-react';
import { arbitrumChain, chainById, chains, robinhoodChain } from '@/lib/chain';
import { useChainChoice } from '@/lib/chain-choice';
import { cn } from '@/lib/utils';

/** The chain the connected wallet is on (Hood when disconnected or unknown). */
export function useActiveChain() {
  const { chainId, isConnected } = useAccount();
  const supported = chainId === robinhoodChain.id || chainId === arbitrumChain.id;
  return {
    chain: chainById(chainId),
    chainId: chainId ?? robinhoodChain.id,
    isConnected,
    isSupported: supported,
  };
}

/** Display name of the connected chain, for chain-aware copy. */
export function useChainDisplayName(): string {
  return useActiveChain().chain.name;
}

export function ChainSwitcher() {
  const { chainId, isConnected } = useAccount();
  const { setChainId } = useChainChoice();
  const { switchChain, isPending } = useSwitchChain();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open ]);

  if (!isConnected) return null;
  const supported = chainId === robinhoodChain.id || chainId === arbitrumChain.id;
  const active = chainById(chainId);

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={supported ? `Connected to ${active.name} — tap to switch networks` : 'Your wallet is on an unsupported network — tap to switch to Robinhood Chain or Arbitrum'}
        className={cn(
          'inline-flex h-11 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12px] font-medium transition-colors sm:px-3.5 sm:text-[13px]',
          supported
            ? 'border border-white/15 bg-white/[0.04] text-white hover:bg-white/10'
            : 'border border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20'
        )}
      >
        <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', supported ? 'bg-polydash-green' : 'bg-red-400')} />
        <span>{supported ? active.name : 'Wrong network'}</span>
        <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 text-white/50 transition-transform duration-200', open && 'rotate-180')} />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-50 mt-2 w-64 rounded-xl border border-white/10 bg-[#0A0A0A] p-2 shadow-2xl shadow-black/60">
          <p className="px-2 pb-1 pt-1 text-[11px] font-medium text-white/40">Switch network</p>
          {chains.map((c) => {
            const isActive = c.id === chainId;
            return (
              <button
                key={c.id}
                type="button"
                role="menuitem"
                disabled={isPending || isActive}
                onClick={() => { setOpen(false); setChainId(c.id); switchChain({ chainId: c.id }); }}
                className={cn(
                  'flex w-full items-center justify-between rounded-lg px-2 py-2 text-left text-[13px] font-medium transition-colors',
                  isActive ? 'bg-white/10 text-white' : 'text-white/70 hover:bg-white/5 hover:text-white'
                )}
              >
                <span>
                  {c.name}
                  <span className="ml-2 font-mono text-[11px] text-white/40">{c.id}</span>
                </span>
                {isActive && <Check className="h-4 w-4 text-polydash-green" />}
              </button>
            );
          })}
          <p className="px-2 pb-1 pt-2 text-[11px] leading-relaxed text-white/40">
            Token launches, funds, staking, and NFTs live on Robinhood Chain only for now. Prices, quotes, and portfolio reads work on both chains.
          </p>
        </div>
      )}
    </div>
  );
}
