// x402 settle volume — the real settled totals, read live from the chains.
//
// METHOD (shared with /proof — both pages count the same way, so they agree):
// a settled x402 payment is an inbound transfer of the settlement token to
// the fee wallet for EXACTLY a product price ($0.01 or $0.05). Anything else
// arriving at the wallet (escrow funding, escrow fees, test-card transfers)
// is NOT a payment and is excluded from every total and count here.
//
// What the fee-wallet BALANCE is not: settled volume. The fee wallet is the
// deployer wallet — stablecoins move in and out of it (the Dec 1 pilot job
// alone moved $10.21 in and $10 back out, and the Hood USDG balance is $0.00
// today though $11.28 arrived). An earlier version of this module reported
// the balance as "all-time settled" and counted every inbound transfer,
// which is how /x402 showed $0.19 / 21 payments while /proof showed the
// correct $0.25 / 17 — and how "this week" ($0.76, a transfer sum including
// $0.75 of non-product test-card transfers) came out above "all-time"
// ($0.19, a balance). The balance is still read live and reported per chain
// as walletBalanceUsd, clearly labeled as what's left in the wallet.
//
// Counts: Blockscout's token-transfer API for the same wallet (the
// "no dated transfer history" problem is gone — Blockscout's v2 API
// answers from curl and from the server; the earlier block was page
// fetches, not the API). Only inbound transfers of the real settlement
// tokens count (USDG 0x5fc5… on Hood, USDC 0x8335… on Base) — same-symbol
// impostor tokens are excluded by contract address. The two Nov 18
// USDG transfers are pre-launch facilitator tests (transferWithAuthorization
// for exactly $0.01, before the Nov 22 launch) — they count in the
// all-time total and dollars, not in the 7-day window.
//
// A failed transfer read degrades to nulls, never to a guessed number —
// in particular the 7-day split never falls back to the all-time total.

import { createPublicClient, http, parseAbi, type PublicClient } from 'viem';
import { base } from 'viem/chains';
import { robinhoodChain } from '@/lib/chain';
import { X402_PAY_TO, USDG_ADDRESS, USDC_BASE_ADDRESS } from './constants';
import { isX402Payment } from '@/lib/proof/settled';

const BALANCE_ABI = parseAbi(['function balanceOf(address account) view returns (uint256)']);

const HOOD_RPC = process.env.NEXT_PUBLIC_RPC_URL ?? 'https://rpc.mainnet.chain.robinhood.com';
const HOOD_RPC_FALLBACK = 'https://robinhood.drpc.org';
const BASE_RPC = process.env.NEXT_PUBLIC_BASE_RPC_URL ?? 'https://mainnet.base.org';

export interface X402VolumeChain {
  network: string;
  chainId: number;
  asset: string;
  symbol: string;
  /** Settled x402 payments on this chain, in USD — product-price transfers only. Null if the transfer read failed. */
  settledUsd: number | null;
  /** Settled x402 payments on this chain, by count. Null if the transfer read failed. */
  count: number | null;
  /** Settled x402 payments in the last 7 days, in USD. Null if the transfer read failed. */
  weekUsd: number | null;
  /** Settled x402 payments in the last 7 days, by count. Null if the transfer read failed. */
  weekCount: number | null;
  /** The fee wallet's CURRENT balance of the settlement token — what's left in the wallet, NOT settled volume. */
  walletBalanceUsd: number | null;
  source: string;
  note?: string;
  error?: string;
}

export interface X402Volume {
  ok: boolean;
  checkedAt: string;
  /** All settled x402 payments so far, in USD. Null if neither chain's transfer read worked. */
  allTimeUsd: number | null;
  /** Settled in the last 7 days. Null if either chain's transfer read failed — never the all-time total. */
  weekUsd: number | null;
  /** All settled x402 payments so far, by count. Null if neither chain's transfer read worked. */
  allTimeCount: number | null;
  /** Settled in the last 7 days, by count. Null if either chain's transfer read failed. */
  weekCount: number | null;
  weekStart: string;
  chains: X402VolumeChain[];
  method: string;
  note: string;
}

async function readBalance(
  client: PublicClient,
  token: string,
  holder: string,
): Promise<bigint> {
  return (await client.readContract({
    address: token as `0x${string}`,
    abi: BALANCE_ABI,
    functionName: 'balanceOf',
    args: [holder as `0x${string}`],
  })) as bigint;
}

async function hoodBalanceUsd(): Promise<number> {
  const attempts = [
    createPublicClient({ chain: robinhoodChain, transport: http(HOOD_RPC, { timeout: 5_000 }) }),
    createPublicClient({ chain: robinhoodChain, transport: http(HOOD_RPC_FALLBACK, { timeout: 5_000 }) }),
  ];
  let lastErr: unknown = null;
  for (const client of attempts) {
    try {
      // Cast: the viem client type is chain-specific; readContract works
      // identically at runtime for a plain balanceOf call.
      const raw = await readBalance(client as PublicClient, USDG_ADDRESS, X402_PAY_TO);
      return Number(raw) / 1e6;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Hood USDG balance read failed');
}

async function baseBalanceUsd(): Promise<number> {
  const client = createPublicClient({ chain: base, transport: http(BASE_RPC, { timeout: 5_000 }) });
  const raw = await readBalance(client as PublicClient, USDC_BASE_ADDRESS, X402_PAY_TO);
  return Number(raw) / 1e6;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

// --- Settlement counts from Blockscout -------------------------------------
// Blockscout's v2 token-transfers API lists every ERC-20 transfer for an
// address (newest first, 50/page, next_page_params to walk). We filter to
// inbound transfers of the exact settlement-token contract — the symbol
// alone is not enough (same-symbol impostor tokens exist on Hood).
// A failed fetch returns null, never throws: counts degrade, dollars don't.

const BLOCKSCOUT_API = {
  8453: 'https://base.blockscout.com/api/v2',
  4663: 'https://robinhoodchain.blockscout.com/api/v2',
} as const;

interface InboundTransfer {
  timestamp: string;
  value: number; // raw token units
}

async function fetchInboundTransfers(
  chainId: 8453 | 4663,
  token: string,
  holder: string,
): Promise<InboundTransfer[] | null> {
  const out: InboundTransfer[] = [];
  let url: string | null =
    `${BLOCKSCOUT_API[chainId]}/addresses/${holder}/token-transfers?type=ERC-20`;
  // Counts are small (a dozen so far); cap the walk so a pathological
  // address can never turn a page render into a crawl.
  for (let pages = 0; pages < 10 && url; pages++) {
    let res: Response;
    try {
      res = await fetch(url, {
        signal: AbortSignal.timeout(5_000),
        // Blockscout sits behind Cloudflare: a bare non-browser UA gets
        // a 403 "Just a moment..." even for the public API, so identify
        // as Polypad inside a browser-style UA. Verified Nov 26.
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (compatible; Polypad/1.0; +https://polypad.family)',
        },
      });
    } catch {
      return null;
    }
    if (!res.ok) return null;
    let data: {
      items?: {
        timestamp?: string;
        total?: { value?: string };
        to?: { hash?: string };
        token?: { address_hash?: string };
      }[];
      next_page_params?: Record<string, string> | null;
    };
    try {
      data = (await res.json()) as typeof data;
    } catch {
      return null;
    }
    for (const t of data.items ?? []) {
      if (
        (t.token?.address_hash ?? '').toLowerCase() === token.toLowerCase() &&
        (t.to?.hash ?? '').toLowerCase() === holder.toLowerCase()
      ) {
        out.push({
          timestamp: t.timestamp ?? '',
          value: Number(t.total?.value ?? 0),
        });
      }
    }
    const next = data.next_page_params;
    url = next
      ? `${BLOCKSCOUT_API[chainId]}/addresses/${holder}/token-transfers?type=ERC-20&${new URLSearchParams(next).toString()}`
      : null;
  }
  return out;
}

// --- Pure counting (unit-tested in volume.test.ts) --------------------------

/** Settled totals for one chain's inbound transfers. Null when the transfer
 * read failed — a failed read is reported, never estimated. Only exact
 * product-price transfers count (see isX402Payment); everything else
 * arriving at the fee wallet is excluded from every figure. */
export function summarizeVolumeTransfers(
  transfers: InboundTransfer[] | null,
  weekStartMs: number,
): { settledUsd: number; count: number; weekUsd: number; weekCount: number } | null {
  if (transfers == null) return null;
  let settledRaw = 0;
  let count = 0;
  let weekRaw = 0;
  let weekCount = 0;
  for (const t of transfers) {
    if (!isX402Payment(t.value)) continue;
    count += 1;
    settledRaw += t.value;
    if (Date.parse(t.timestamp) >= weekStartMs) {
      weekCount += 1;
      weekRaw += t.value;
    }
  }
  return {
    settledUsd: round2(settledRaw / 1e6),
    count,
    weekUsd: round2(weekRaw / 1e6),
    weekCount,
  };
}

/** Live settled totals. Never throws — a failed chain read is reported per chain. */
export async function getX402Volume(): Promise<X402Volume> {
  const now = Date.now();
  const weekStart = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
  const weekStartMs = now - 7 * 24 * 60 * 60 * 1000;
  const [hoodBal, baseBal, hoodTx, baseTx] = await Promise.allSettled([
    hoodBalanceUsd(),
    baseBalanceUsd(),
    fetchInboundTransfers(4663, USDG_ADDRESS, X402_PAY_TO),
    fetchInboundTransfers(8453, USDC_BASE_ADDRESS, X402_PAY_TO),
  ]);

  const transfers = (chainId: 4663 | 8453): InboundTransfer[] | null => {
    const r = chainId === 4663 ? hoodTx : baseTx;
    return r.status === 'fulfilled' ? r.value : null;
  };
  const balance = (chainId: 4663 | 8453): number | null => {
    const r = chainId === 4663 ? hoodBal : baseBal;
    return r.status === 'fulfilled' ? round2(r.value) : null;
  };

  const hoodSummary = summarizeVolumeTransfers(transfers(4663), weekStartMs);
  const baseSummary = summarizeVolumeTransfers(transfers(8453), weekStartMs);

  const chains: X402VolumeChain[] = [
    {
      network: 'eip155:8453',
      chainId: 8453,
      asset: USDC_BASE_ADDRESS,
      symbol: 'USDC',
      settledUsd: baseSummary?.settledUsd ?? null,
      count: baseSummary?.count ?? null,
      weekUsd: baseSummary?.weekUsd ?? null,
      weekCount: baseSummary?.weekCount ?? null,
      walletBalanceUsd: balance(8453),
      source: 'Inbound USDC transfers to the fee wallet on Base, counted only when the amount is exactly a product price ($0.01 or $0.05). Source: Blockscout token-transfer records.',
      ...(baseSummary == null ? { error: 'Base transfer records could not be read — try again shortly.' } : {}),
    },
    {
      network: 'eip155:4663',
      chainId: 4663,
      asset: USDG_ADDRESS,
      symbol: 'USDG',
      settledUsd: hoodSummary?.settledUsd ?? null,
      count: hoodSummary?.count ?? null,
      weekUsd: hoodSummary?.weekUsd ?? null,
      weekCount: hoodSummary?.weekCount ?? null,
      walletBalanceUsd: balance(4663),
      source: 'Inbound USDG transfers to the fee wallet on Robinhood Chain, counted only when the amount is exactly a product price ($0.01 or $0.05). Source: Blockscout token-transfer records.',
      note: 'Includes the Nov 22 cross-chain demo settlement.',
      ...(hoodSummary == null ? { error: 'Robinhood Chain transfer records could not be read — try again shortly.' } : {}),
    },
  ];

  // All-time totals count only the chains whose transfer records could be
  // read; the 7-day split is shown only when BOTH chains read — it is a
  // subset of all-time by construction, never above it.
  const readChains = chains.filter((c) => c.settledUsd != null);
  const allTimeUsd = readChains.length
    ? round2(readChains.reduce((s, c) => s + (c.settledUsd ?? 0), 0))
    : null;
  const allTimeCount = readChains.length === chains.length
    ? chains.reduce((s, c) => s + (c.count ?? 0), 0)
    : null;
  const weekUsd =
    hoodSummary != null && baseSummary != null
      ? round2(hoodSummary.weekUsd + baseSummary.weekUsd)
      : null;
  const weekCount =
    hoodSummary != null && baseSummary != null
      ? hoodSummary.weekCount + baseSummary.weekCount
      : null;

  // The per-chain counts, derived from the same transfer records — never
  // hardcoded (an earlier hardcoded "9 on Base, 3 on Robinhood" went stale
  // while the real counts moved on).
  const baseCount = chains.find((c) => c.chainId === 8453)?.count;
  const hoodCount = chains.find((c) => c.chainId === 4663)?.count;
  const note =
    baseCount != null && hoodCount != null
      ? `So far these are test and demo payments — ${baseCount} on Base, ${hoodCount} on Robinhood Chain. When real buyers start paying for reports, this counter moves — that is the number that shows whether being listed is working.`
      : 'One chain could not be read — the totals above count only the chain that could be verified.';

  return {
    ok: readChains.length === chains.length,
    checkedAt: new Date().toISOString(),
    allTimeUsd,
    weekUsd,
    allTimeCount,
    weekCount,
    weekStart,
    chains,
    method:
      'Live inbound transfers of the settlement token to the x402 fee wallet (0x9a21…76d0), counted only when the amount is exactly a product price ($0.01 or $0.05) — the same method /proof uses, so the two pages agree. The fee-wallet balance is shown per chain for transparency; it is what is left in the wallet, not what settled. No volume is estimated or projected.',
    note,
  };
}
