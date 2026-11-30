'use client';

/**
 * The chain choice, made AT WALLET CONNECT (Jon, Nov 30, 2026).
 *
 * The user picks Robinhood Chain or Arbitrum as part of connecting — the
 * picker sits in the connect control itself (header Connect button, the
 * "Continue with email" Privy button, panel sign-in rows), never in a
 * settings page. The header chain switcher stays as the secondary way to
 * change chains after connecting.
 *
 * How it works:
 *   - The choice lives here (React context) and in localStorage
 *     (CHAIN_CHOICE_STORAGE_KEY), so a returning user keeps their chain.
 *   - ApplyChainChoice runs after a wallet connects (RainbowKit or the
 *     Privy embedded wallet) and switches it to the chosen chain, once per
 *     connection. It never fights a manual switch: after the first apply for
 *     a connection it stays out of the way, and the header switcher updates
 *     the stored choice when the user switches by hand.
 *   - A fresh Privy embedded wallet is created on the stored chain because
 *     lib/privy-config.ts reads the same key for defaultChain at page load.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAccount, useSwitchChain } from 'wagmi';
import type { Chain } from 'viem';
import { Check, ChevronDown } from 'lucide-react';
import { arbitrumChain, CHAIN_CHOICE_STORAGE_KEY, chainById, chains, robinhoodChain } from '@/lib/chain';
import { cn } from '@/lib/utils';

export type ChainChoice = {
  chainId: number;
  chain: Chain;
  setChainId: (id: number) => void;
};

const ChainChoiceContext = createContext<ChainChoice>({
  chainId: robinhoodChain.id,
  chain: robinhoodChain,
  setChainId: () => {},
});

function readStoredChainId(): number {
  if (typeof window === 'undefined') return robinhoodChain.id;
  try {
    if (window.localStorage.getItem(CHAIN_CHOICE_STORAGE_KEY) === String(arbitrumChain.id)) return arbitrumChain.id;
  } catch {
    // Storage unavailable (private mode) — Hood default.
  }
  return robinhoodChain.id;
}

export function ChainChoiceProvider({ children }: { children: ReactNode }) {
  // Hood first, then sync the stored choice after mount: reading localStorage
  // during render would mismatch the server render for returning Arbitrum users.
  const [chainId, setChainIdState] = useState<number>(robinhoodChain.id);
  useEffect(() => {
    setChainIdState(readStoredChainId());
  }, []);

  const setChainId = (id: number) => {
    const next = id === arbitrumChain.id ? arbitrumChain.id : robinhoodChain.id;
    setChainIdState(next);
    try {
      window.localStorage.setItem(CHAIN_CHOICE_STORAGE_KEY, String(next));
    } catch {
      // Storage unavailable — the in-memory choice still applies this session.
    }
  };

  const value = useMemo<ChainChoice>(() => ({ chainId, chain: chainById(chainId), setChainId }), [chainId]);
  return <ChainChoiceContext.Provider value={value}>{children}</ChainChoiceContext.Provider>;
}

export function useChainChoice(): ChainChoice {
  return useContext(ChainChoiceContext);
}

/**
 * After a wallet connects, move it to the chain the user picked at connect
 * time. Runs once per connection — it never overrides a manual switch made
 * afterwards. A rejected switch (user declined in the wallet) is left alone;
 * the header switcher shows the actual chain.
 */
export function ApplyChainChoice() {
  const { chainId: chosen } = useChainChoice();
  const { isConnected, chainId, address, connector } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const appliedFor = useRef<string | null>(null);

  useEffect(() => {
    if (!isConnected) {
      appliedFor.current = null;
      return;
    }
    const key = `${connector?.id ?? 'wallet'}:${address ?? ''}`;
    if (chainId === chosen) {
      appliedFor.current = key;
      return;
    }
    if (appliedFor.current === key) return;
    appliedFor.current = key;
    void switchChainAsync({ chainId: chosen }).catch(() => {});
  }, [isConnected, chainId, chosen, address, connector, switchChainAsync]);

  return null;
}

/**
 * The chain picker that sits in the connect control: "Robinhood Chain ▾" /
 * "Arbitrum One ▾". The user picks the network before (or as) they connect.
 */
export function ConnectChainPicker({ className }: { className?: string }) {
  const { chainId, setChainId } = useChainChoice();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open ]);

  const active = chainById(chainId);
  return (
    <div ref={ref} className={cn('relative shrink-0', className)}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title="Choose your network before connecting — Polypad runs on Robinhood Chain and Arbitrum"
        className="inline-flex h-11 items-center gap-1.5 whitespace-nowrap rounded-full border border-white/15 bg-white/[0.04] px-3 text-[12px] font-medium text-white transition-colors hover:bg-white/10 sm:px-3.5 sm:text-[13px]"
      >
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-polydash-green" />
        <span>{active.name}</span>
        <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 text-white/50 transition-transform duration-200', open && 'rotate-180')} />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-50 mt-2 w-64 rounded-xl border border-white/10 bg-[#0A0A0A] p-2 shadow-2xl shadow-black/60">
          <p className="px-2 pb-1 pt-1 text-[11px] font-medium text-white/40">Connect on</p>
          {chains.map((c) => {
            const isActive = c.id === chainId;
            return (
              <button
                key={c.id}
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  setChainId(c.id);
                }}
                className={cn(
                  'flex w-full items-center justify-between rounded-lg px-2 py-2 text-left text-[13px] font-medium transition-colors',
                  isActive ? 'bg-white/10 text-white' : 'text-white/70 hover:bg-white/5 hover:text-white',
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
            Launches, funds, staking, and NFTs run on Robinhood Chain. Prices, swap quotes, and portfolio reads work on both chains.
          </p>
        </div>
      )}
    </div>
  );
}
