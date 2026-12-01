/**
 * Multi-chain registry for the v2 agent API (Phase 0, Nov 30, 2026).
 *
 * Hood (4663) is the default everywhere: an omitted or unknown `chain`
 * parameter keeps the old behavior. Arbitrum One (42161) is the second chain.
 * Every handler that accepts a `chain` argument resolves it here, so the
 * spelling is the same in every tool: "hood" / "robinhood" / 4663 and
 * "arbitrum" / "arb" / 42161.
 *
 * No tool in this file signs or spends — this only picks which chain a
 * read runs against.
 */
import { createPublicClient, fallback, http, type PublicClient } from 'viem';
import { arbitrumChain, robinhoodChain } from '../../chain';
import { ARBITRUM_CHAIN_ID, ARBITRUM_EXPLORER, CHAIN_ID, EXPLORER, arbitrumRpcUrl, rpcUrl } from './config';
import { ApiError, type Ctx } from './core';

export type ChainRecord = {
  id: number;
  slug: 'hood' | 'arbitrum';
  name: string;
  explorer: string;
};

export const CHAINS: Record<number, ChainRecord> = {
  [CHAIN_ID]: { id: CHAIN_ID, slug: 'hood', name: 'Robinhood Chain', explorer: EXPLORER },
  [ARBITRUM_CHAIN_ID]: { id: ARBITRUM_CHAIN_ID, slug: 'arbitrum', name: 'Arbitrum One', explorer: ARBITRUM_EXPLORER },
};

export const HOOD = CHAINS[CHAIN_ID];
export const ARBITRUM = CHAINS[ARBITRUM_CHAIN_ID];

/**
 * Resolve the `chain` tool argument. Accepts "hood", "robinhood", 4663,
 * "arbitrum", "arb", 42161 (also numeric strings). Omitting it means Hood.
 * Anything else is the caller's error, not an outage.
 */
export function resolveChain(input: Record<string, unknown>): ChainRecord {
  const raw = input.chain ?? input.chainId;
  if (raw === undefined || raw === null || raw === '') return HOOD;
  const s = String(raw).trim().toLowerCase();
  if (s === 'hood' || s === 'robinhood' || s === 'robinhood chain' || s === '4663') return HOOD;
  if (s === 'arbitrum' || s === 'arbitrum one' || s === 'arb' || s === '42161') return ARBITRUM;
  throw new ApiError(
    400,
    'invalid_params',
    `Unknown chain "${String(raw).slice(0, 32)}". Use "hood" (Robinhood Chain, 4663) or "arbitrum" (Arbitrum One, 42161).`,
    { field: 'chain' },
  );
}

/** The chain id the ctx's client is reading from (Hood when the client carries no chain, e.g. in tests). */
export function ctxChainId(ctx: Ctx): number {
  const id = (ctx.client as PublicClient & { chain?: { id?: number } }).chain?.id;
  return id === ARBITRUM_CHAIN_ID ? ARBITRUM_CHAIN_ID : CHAIN_ID;
}

export function ctxChain(ctx: Ctx): ChainRecord {
  return CHAINS[ctxChainId(ctx)] ?? HOOD;
}

const clients = new Map<number, PublicClient>();

/**
 * Cached public client per chain. Hood reuses the shared default client.
 * Arbitrum uses a fallback across the three verified public RPCs, in order:
 * arb1 first — publicnode gates older receipt lookups behind a token
 * ("Archive requests require a personal token"), which breaks tx-status
 * reads; arb1 serves them. An explicit ARBITRUM_RPC_URL replaces the list.
 */
export function clientForChain(chainId: number): PublicClient {
  const hit = clients.get(chainId);
  if (hit) return hit;
  const client =
    chainId === ARBITRUM_CHAIN_ID
      ? (createPublicClient({
          chain: arbitrumChain,
          transport:
            process.env.ARBITRUM_RPC_URL?.trim() || process.env.NEXT_PUBLIC_ARBITRUM_RPC_URL?.trim()
              ? http(arbitrumRpcUrl(), { timeout: 12_000, retryCount: 1 })
              : fallback(
                  ['https://arb1.arbitrum.io/rpc', 'https://arbitrum-one.publicnode.com', 'https://arbitrum.drpc.org'].map(
                    (url) => http(url, { timeout: 12_000, retryCount: 1 }),
                  ),
                ),
          batch: { multicall: true },
        }) as PublicClient)
      : (createPublicClient({
          chain: robinhoodChain,
          transport: http(rpcUrl(), { timeout: 12_000, retryCount: 1 }),
          batch: { multicall: true },
        }) as PublicClient);
  clients.set(chainId, client);
  return client;
}

/** A ctx that reads from `chain` instead of the default Hood client. Shares rate limits, sink, and cache. A test-injected per-chain client (ctx.chainClients) wins over opening a real RPC, so multi-chain handlers stay testable offline. */
export function ctxForChain(ctx: Ctx, chain: ChainRecord): Ctx {
  if (chain.id === ctxChainId(ctx)) return ctx;
  const override = ctx.chainClients?.get(chain.id);
  if (override) return { ...ctx, client: override };
  return { ...ctx, client: clientForChain(chain.id) };
}

export function explorerForChain(chain: ChainRecord): string {
  return chain.explorer;
}
