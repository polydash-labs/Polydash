import { defineChain } from 'viem';

export const robinhoodChain = defineChain({
  id: Number(process.env.NEXT_PUBLIC_CHAIN_ID ?? '4663'),
  name: 'Robinhood Chain',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: {
    default: {
      http: [process.env.NEXT_PUBLIC_RPC_URL ?? 'https://rpc.mainnet.chain.robinhood.com'],
    },
  },
  contracts: {
    multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' },
  },
  blockExplorers: {
    default: {
      name: 'Blockscout',
      url: process.env.NEXT_PUBLIC_EXPLORER_URL ?? 'https://robinhoodchain.blockscout.com',
    },
  },
});

/**
 * Arbitrum One (42161) — Polypad's second chain (Phase 0, Nov 30, 2026).
 * Public RPCs verified live Nov 30: arb1.arbitrum.io, arbitrum-one.publicnode.com,
 * arbitrum.drpc.org. Explorer: https://arbiscan.io.
 */
export const arbitrumChain = defineChain({
  id: 42161,
  name: 'Arbitrum One',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: {
    default: {
      // arb1 first: publicnode gates older receipt lookups behind a token,
      // which breaks tx-status reads (verified Nov 30). Env override wins.
      http: [
        process.env.NEXT_PUBLIC_ARBITRUM_RPC_URL ??
          process.env.ARBITRUM_RPC_URL ??
          'https://arb1.arbitrum.io/rpc',
        'https://arbitrum-one.publicnode.com',
        'https://arbitrum.drpc.org',
      ],
    },
  },
  contracts: {
    multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' },
  },
  blockExplorers: {
    default: {
      name: 'Arbiscan',
      url: process.env.NEXT_PUBLIC_ARBITRUM_EXPLORER_URL ?? 'https://arbiscan.io',
    },
  },
});

/** Every chain Polypad supports, in the order the switcher lists them. Hood stays first (default). */
export const chains = [robinhoodChain, arbitrumChain] as const;

/** Short slug per chain id, for URLs, tool params, and copy. */
export const CHAIN_SLUGS: Record<number, string> = {
  [robinhoodChain.id]: 'hood',
  [arbitrumChain.id]: 'arbitrum',
};

/** Display name per chain id, for chain-aware copy. */
export const CHAIN_NAMES: Record<number, string> = {
  [robinhoodChain.id]: 'Robinhood Chain',
  [arbitrumChain.id]: 'Arbitrum',
};

export function chainById(id: number | undefined | null) {
  if (id === arbitrumChain.id) return arbitrumChain;
  return robinhoodChain;
}

export function chainBySlug(slug: string | undefined | null) {
  if (!slug) return robinhoodChain;
  const s = slug.trim().toLowerCase();
  if (s === 'arbitrum' || s === 'arb' || s === '42161') return arbitrumChain;
  return robinhoodChain;
}

/** The chain Polypad defaults to everywhere: Robinhood Chain. */
export const defaultChain = robinhoodChain;

/**
 * localStorage key for the chain the user picked at connect time. The pick is
 * made in the connect control itself (header / email sign-in), not in a
 * settings page — see lib/chain-choice.tsx. Read at page load by
 * lib/privy-config.ts so a fresh Privy embedded wallet is created on the
 * chosen chain.
 */
export const CHAIN_CHOICE_STORAGE_KEY = 'polypad-chain-choice';
