// Public proof page (/proof) — live snapshot aggregator, server-only.
//
// Every figure on the page comes from one of these live sources; nothing is
// hardcoded and nothing is estimated:
//  - Agent-earn escrow: settled jobs discovered from the escrow contract's
//    own event log (Released + PanelResolved), each verified against its
//    on-chain lock (getLock on the v2 escrow) via drpc. The lock is the
//    source of truth for money; the board database is only consulted for
//    job titles. A DB-first read was wrong once already: the Dec 1 pilot
//    job settled on-chain ($9.75 to the agent) but has no database row, so
//    a DB-first count reported 0.
//  - Polyfund: totalMinted / NAV / distribution rounds read live from the
//    fund NFT + vault contracts via drpc.
//  - x402: inbound transfers of the settlement token to the fee wallet,
//    counted ONLY when the amount is exactly a product price ($0.01 / $0.05).
//    The fee-wallet BALANCE is not settled volume — the same wallet also
//    received the Dec 1 pilot-job escrow funding ($10.21 in, $10 out) and the
//    $0.25 escrow fee, which is why the balance ($0.53 on Hood) is higher
//    than settled x402 ($0.07 on Hood). The page shows the transfer-derived
//    figure and says so.
//  - MCP tool calls: the ApiKeyUsage ledger via getUsageTotals().
// A failed source degrades to nulls with a note — never a stale or guessed
// number. Results are cached 60s in memory so a page load never hammers the
// chain or the database.

import { createPublicClient, http, parseAbi, type PublicClient } from 'viem';
import { base } from 'viem/chains';
import { robinhoodChain } from '@/lib/chain';
import { prisma, withTimeout } from '@/lib/db';
import { getUsageTotals, type UsageTotals } from '@/lib/usage-totals';
import { visibleToolCount } from '@/lib/agents-api/v2/tools';
import { AgentEarnEscrowABI } from '@/lib/earn/abi';
import {
  AGENT_EARN_ESCROW_ADDRESS,
  AGENT_EARN_TOKEN_DECIMALS,
} from '@/lib/earn/constants';
import { USDG_ADDRESS, USDC_BASE_ADDRESS, X402_PAY_TO } from '@/lib/x402/constants';
import {
  HOOD_EXPLORER,
  X402_PRODUCT_AMOUNTS,
  netPaidUsd,
  summarizeNonProductInflows,
  summarizeSettledPayments,
} from './settled';

export const PROOF_CACHE_TTL_MS = 60_000;
const QUERY_TIMEOUT_MS = 12_000;

const HOOD_RPC = 'https://robinhood.drpc.org';
const HOOD_RPC_FALLBACK =
  process.env.NEXT_PUBLIC_RPC_URL ?? 'https://rpc.mainnet.chain.robinhood.com';
const BASE_RPC = 'https://base.publicnode.com';

export const POLYFUND_ADDRESS = '0x7C1D31629AC68AebE83F230eDbc7eacFC26285ef' as const;
export const POLYFUND_VAULT = '0xbcC982b6a5AbBbB5d94cce7e772E923F88d29Dd9' as const;

const FUND_ABI = parseAbi([
  'function totalMinted() view returns (uint256)',
  'function maxSupply() view returns (uint256)',
  'function mintPrice() view returns (uint256)',
  'function outstanding() view returns (uint256)',
  'function name() view returns (string)',
]);
const VAULT_ABI = parseAbi([
  'function raised() view returns (uint256)',
  'function nav() view returns (uint256)',
  'function navPerNft() view returns (uint256)',
  'function distRound() view returns (uint256)',
  'function distributionReserved() view returns (uint256)',
  'function raiseDeadline() view returns (uint256)',
  'function rounds(uint256) view returns (uint256 perUnit, uint256 pot)',
]);
const BALANCE_ABI = parseAbi(['function balanceOf(address) view returns (uint256)']);

function hoodClient(): PublicClient {
  return createPublicClient({
    chain: robinhoodChain,
    transport: http(HOOD_RPC, { timeout: 8_000 }),
  });
}

function hoodFallbackClient(): PublicClient {
  return createPublicClient({
    chain: robinhoodChain,
    transport: http(HOOD_RPC_FALLBACK, { timeout: 8_000 }),
  });
}

async function withTimeoutMs<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms),
    ),
  ]);
}

// --- Types -----------------------------------------------------------------

export type SettledJobProof = {
  jobId: string;
  /** Board title when the job has a database row; null for jobs settled
   * directly on-chain (e.g. the Dec 1 pilot), which the page shows by jobId. */
  title: string | null;
  agentWallet: string;
  /** What the agent was paid, USDG (6dp -> dollars). From the on-chain lock. */
  paidUsd: number;
  /** Platform fee taken, USDG dollars. From the on-chain lock. */
  feeUsd: number;
  /** The job's total price, USDG dollars. */
  priceUsd: number;
  settledAt: string | null;
  releaseTxHash: string | null;
};

export type EscrowProof = {
  status: 'ok' | 'error';
  jobsCompleted: number | null;
  totalPaidUsd: number | null;
  totalFeesUsd: number | null;
  jobs: SettledJobProof[];
  escrowAddress: string;
  note: string | null;
};

export type FundProof = {
  status: 'ok' | 'error';
  sharesSold: number | null;
  maxShares: number | null;
  sharesOutstanding: number | null;
  mintPriceEth: number | null;
  raisedEth: number | null;
  navEth: number | null;
  navPerShareEth: number | null;
  /** Distribution rounds completed. 0 means no dividends have gone out yet. */
  distributions: number | null;
  /** Total dividends actually paid out across all rounds, ETH. */
  dividendsPaidEth: number | null;
  reservedEth: number | null;
  raiseEndsAt: string | null;
  fundAddress: string;
  vaultAddress: string;
  note: string | null;
};

export type X402ChainProof = {
  chain: 'Robinhood Chain' | 'Base';
  chainId: number;
  symbol: string;
  status: 'ok' | 'transfers-unavailable' | 'error';
  /** Transfer-verified settled payments. Null when the transfer read failed. */
  payments: number | null;
  settledUsd: number | null;
  /** Fee-wallet balance of the settlement token (live chain read). Shown
   * separately — it is NOT settled volume (see module header). */
  walletBalanceUsd: number | null;
  /** Inbound transfers that are NOT product-price payments (escrow funding,
   * fees, dust). Explains balance > settled volume. */
  nonProductInflows: { count: number; totalUsd: number } | null;
  /** Up to 10 most recent settled payments, newest first, with tx links. */
  recent: { txHash: string; amountUsd: number; at: string }[];
  source: string;
  note: string | null;
};

export type X402Proof = {
  status: 'ok' | 'partial' | 'error';
  /** Transfer-verified settled total across chains that could be read. */
  totalSettledUsd: number | null;
  totalPayments: number | null;
  chains: X402ChainProof[];
  note: string | null;
};

export type ProofSnapshot = {
  checkedAt: string;
  escrow: EscrowProof;
  fund: FundProof;
  x402: X402Proof;
  usage: UsageTotals & { toolsLive: number | null };
};

// --- Escrow ----------------------------------------------------------------
//
// Chain-first: the settled jobs are discovered from the escrow contract's
// own event log (Released + PanelResolved), NOT from the board database.
// The Dec 1 pilot job proved why: its lock reads Released on-chain and
// $9.75 reached the agent, but the board database has no row for that
// jobId at all ("Job not found") — a DB-first read reported 0 jobs, which
// was wrong. The database is only consulted for job TITLES (best effort);
// the count and the money come from the chain every time.

import { decodeEventLog, type Hex } from 'viem';

/** Block the v2 escrow deployed in (Nov 28, 2026) — the RPC fallback scan starts here. */
const ESCROW_DEPLOY_BLOCK = 125169479n;
const ESCROW_LOG_CHUNK = 99_000n;

type EscrowSettlementEvent = {
  event: 'Released' | 'PanelResolved';
  jobId: string;
  txHash: string;
  blockNumber: number;
  blockTimestamp: string | null;
};

/** Settled-job events from Blockscout's log index (newest first, paginated).
 * Null when the index does not answer. */
async function fetchEscrowEventsFromBlockscout(): Promise<EscrowSettlementEvent[] | null> {
  const out: EscrowSettlementEvent[] = [];
  let url: string | null =
    `${HOOD_EXPLORER}/api/v2/addresses/${AGENT_EARN_ESCROW_ADDRESS}/logs`;
  for (let pages = 0; pages < 10 && url; pages++) {
    let res: Response;
    try {
      res = await fetch(url, {
        signal: AbortSignal.timeout(8_000),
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
      items?: { data?: string; topics?: string[]; transaction_hash?: string; block_number?: number; block_timestamp?: string }[];
      next_page_params?: Record<string, string> | null;
    };
    try {
      data = (await res.json()) as typeof data;
    } catch {
      return null;
    }
    for (const item of data.items ?? []) {
      try {
        const decoded = decodeEventLog({
          abi: AgentEarnEscrowABI,
          data: (item.data ?? '0x') as Hex,
          topics: (item.topics ?? []) as [Hex, ...Hex[]],
        });
        if (decoded.eventName !== 'Released' && decoded.eventName !== 'PanelResolved') continue;
        const args = decoded.args as unknown as { jobId?: string };
        if (!args.jobId) continue;
        out.push({
          event: decoded.eventName,
          jobId: args.jobId,
          txHash: item.transaction_hash ?? '',
          blockNumber: item.block_number ?? 0,
          blockTimestamp: item.block_timestamp ?? null,
        });
      } catch {
        // Not an escrow event — ignore.
      }
    }
    const next = data.next_page_params;
    url = next
      ? `${HOOD_EXPLORER}/api/v2/addresses/${AGENT_EARN_ESCROW_ADDRESS}/logs?${new URLSearchParams(next).toString()}`
      : null;
  }
  return out;
}

/** Fallback: the same events via a chunked eth_getLogs scan on the official
 * RPC (drpc's free plan caps log ranges at 100 blocks; the official RPC
 * takes 99k-block chunks — the same scan lib/earn/chain.ts runs). */
async function fetchEscrowEventsFromRpc(): Promise<EscrowSettlementEvent[] | null> {
  try {
    const client = hoodFallbackClient();
    const latest = await withTimeoutMs(client.getBlockNumber(), QUERY_TIMEOUT_MS, 'block number');
    const out: EscrowSettlementEvent[] = [];
    for (let from = ESCROW_DEPLOY_BLOCK; from <= latest; from += ESCROW_LOG_CHUNK) {
      const to = from + ESCROW_LOG_CHUNK - 1n > latest ? latest : from + ESCROW_LOG_CHUNK - 1n;
      const logs = await withTimeoutMs(
        client.getLogs({ address: AGENT_EARN_ESCROW_ADDRESS, fromBlock: from, toBlock: to }),
        QUERY_TIMEOUT_MS,
        'escrow log scan',
      );
      for (const log of logs) {
        try {
          const decoded = decodeEventLog({
            abi: AgentEarnEscrowABI,
            data: log.data,
            topics: log.topics,
          });
          if (decoded.eventName !== 'Released' && decoded.eventName !== 'PanelResolved') continue;
          const args = decoded.args as unknown as { jobId?: string };
          if (!args.jobId) continue;
          out.push({
            event: decoded.eventName,
            jobId: args.jobId,
            txHash: log.transactionHash,
            blockNumber: Number(log.blockNumber),
            blockTimestamp: null,
          });
        } catch {
          // Not an escrow event — ignore.
        }
      }
    }
    return out;
  } catch (e) {
    console.error('[proof] escrow RPC log scan failed:', e instanceof Error ? e.message : e);
    return null;
  }
}

async function readEscrow(): Promise<EscrowProof> {
  const base_out: EscrowProof = {
    status: 'error',
    jobsCompleted: null,
    totalPaidUsd: null,
    totalFeesUsd: null,
    jobs: [],
    escrowAddress: AGENT_EARN_ESCROW_ADDRESS,
    note: null,
  };
  try {
    // 1. Discover settled jobs from the chain's event log.
    const events =
      (await fetchEscrowEventsFromBlockscout()) ?? (await fetchEscrowEventsFromRpc());
    if (events == null) {
      return {
        ...base_out,
        note: 'The escrow event log could not be read right now — try again shortly.',
      };
    }
    // One entry per job (a job settles once; keep the first event seen).
    const byJob = new Map<string, EscrowSettlementEvent>();
    for (const ev of events) {
      if (!byJob.has(ev.jobId)) byJob.set(ev.jobId, ev);
    }
    // 2. Titles are the only thing the database adds (best effort — a
    // missing row or a down database never changes the count or the money).
    let titles = new Map<string, string>();
    try {
      const rows = await withTimeoutMs(
        withTimeout(
          prisma.agentEarnJob.findMany({
            where: { id: { in: [...byJob.keys()] } },
            select: { id: true, title: true },
          }),
        ),
        QUERY_TIMEOUT_MS,
        'job titles query',
      );
      titles = new Map((rows ?? []).map((r) => [r.id, r.title]));
    } catch {
      titles = new Map();
    }
    // 3. Verify each settlement against its on-chain lock — the lock is
    // the source of truth for money.
    const clients = [hoodClient(), hoodFallbackClient()];
    const jobs: SettledJobProof[] = [];
    let unverified = 0;
    for (const [jobId, ev] of byJob) {
      type ProofLock = {
        state: number;
        agent: string;
        amount: bigint;
        agentShare: bigint;
        feePaid: bigint;
        settledAt: bigint;
      };
      let lock: ProofLock | null = null;
      let lastErr: unknown = null;
      for (const client of clients) {
        try {
          lock = (await withTimeoutMs(
            client.readContract({
              address: AGENT_EARN_ESCROW_ADDRESS,
              abi: AgentEarnEscrowABI,
              functionName: 'getLock',
              args: [jobId as `0x${string}`],
            }),
            QUERY_TIMEOUT_MS,
            'getLock',
          )) as unknown as ProofLock;
          break;
        } catch (e) {
          lastErr = e;
        }
      }
      if (!lock) {
        // A settled event whose lock cannot be read is not a zero — it is
        // an unverified count. The section degrades instead of undercounting.
        console.error('[proof] getLock failed for job', jobId, lastErr);
        unverified += 1;
        continue;
      }
      // Lock states: 2 = Released, 4 = PanelResolved. Anything else is not
      // a completed, paid job — the on-chain lock wins over the event.
      if (lock.state !== 2 && lock.state !== 4) continue;
      // Contract semantics (AgentEarnEscrowV2.sol release/panelResolve):
      // lock.agentShare is the GROSS agent portion; lock.feePaid is the
      // platform fee taken from it. What the agent actually received is
      // agentShare - feePaid. Verified on the pilot release tx
      // 0xc5973ecf…: Transfer $9.75 to the agent, $0.25 to the fee wallet.
      const agentShare = Number(lock.agentShare) / 10 ** AGENT_EARN_TOKEN_DECIMALS;
      const feePaid = Number(lock.feePaid) / 10 ** AGENT_EARN_TOKEN_DECIMALS;
      const paidUsd = netPaidUsd(lock.agentShare, lock.feePaid, AGENT_EARN_TOKEN_DECIMALS);
      jobs.push({
        jobId,
        title: titles.get(jobId) ?? null,
        agentWallet: lock.agent,
        paidUsd,
        feeUsd: Math.round(feePaid * 100) / 100,
        priceUsd: Math.round((Number(lock.amount) / 10 ** AGENT_EARN_TOKEN_DECIMALS) * 100) / 100,
        settledAt:
          lock.settledAt > 0n
            ? new Date(Number(lock.settledAt) * 1000).toISOString()
            : (ev.blockTimestamp ?? null),
        releaseTxHash: ev.txHash || null,
      });
    }
    return {
      ...base_out,
      status: unverified > 0 ? 'error' : 'ok',
      jobsCompleted: jobs.length,
      totalPaidUsd: Math.round(jobs.reduce((s, j) => s + j.paidUsd, 0) * 100) / 100,
      totalFeesUsd: Math.round(jobs.reduce((s, j) => s + j.feeUsd, 0) * 100) / 100,
      jobs: jobs.sort((a, b) =>
        (a.settledAt ?? '') < (b.settledAt ?? '') ? -1 : (a.settledAt ?? '') > (b.settledAt ?? '') ? 1 : 0,
      ),
      note:
        unverified > 0
          ? `${unverified} settled job${unverified === 1 ? '' : 's'} could not be verified on-chain right now — the count is not shown rather than undercounted.`
          : null,
    };
  } catch (e) {
    console.error('[proof] escrow read failed:', e instanceof Error ? e.message : e);
    return { ...base_out, note: 'Could not read the escrow right now — try again shortly.' };
  }
}

// --- Fund ------------------------------------------------------------------

async function readFund(): Promise<FundProof> {
  const out: FundProof = {
    status: 'error',
    sharesSold: null,
    maxShares: null,
    sharesOutstanding: null,
    mintPriceEth: null,
    raisedEth: null,
    navEth: null,
    navPerShareEth: null,
    distributions: null,
    dividendsPaidEth: null,
    reservedEth: null,
    raiseEndsAt: null,
    fundAddress: POLYFUND_ADDRESS,
    vaultAddress: POLYFUND_VAULT,
    note: null,
  };
  try {
    const clients = [hoodClient(), hoodFallbackClient()];
    let res: readonly unknown[] | null = null;
    let lastErr: unknown = null;
    for (const client of clients) {
      try {
        res = await withTimeoutMs(
          client.multicall({
            allowFailure: false,
            contracts: [
              { address: POLYFUND_ADDRESS, abi: FUND_ABI, functionName: 'totalMinted' },
              { address: POLYFUND_ADDRESS, abi: FUND_ABI, functionName: 'maxSupply' },
              { address: POLYFUND_ADDRESS, abi: FUND_ABI, functionName: 'mintPrice' },
              { address: POLYFUND_ADDRESS, abi: FUND_ABI, functionName: 'outstanding' },
              { address: POLYFUND_VAULT, abi: VAULT_ABI, functionName: 'raised' },
              { address: POLYFUND_VAULT, abi: VAULT_ABI, functionName: 'nav' },
              { address: POLYFUND_VAULT, abi: VAULT_ABI, functionName: 'navPerNft' },
              { address: POLYFUND_VAULT, abi: VAULT_ABI, functionName: 'distRound' },
              { address: POLYFUND_VAULT, abi: VAULT_ABI, functionName: 'distributionReserved' },
              { address: POLYFUND_VAULT, abi: VAULT_ABI, functionName: 'raiseDeadline' },
            ],
          }),
          QUERY_TIMEOUT_MS,
          'fund multicall',
        );
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (!res) throw lastErr instanceof Error ? lastErr : new Error('fund read failed');
    const [
      totalMinted, maxSupply, mintPrice, outstanding,
      raised, nav, navPerNft, distRound, reserved, raiseDeadline,
    ] = res as [bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint];
    // Distribution rounds: each completed round paid out its pot. Sum them.
    let dividendsPaid = 0n;
    const rounds = Number(distRound);
    if (rounds > 0) {
      const client = clients[0];
      for (let r = 1; r <= Math.min(rounds, 200); r++) {
        try {
          const round = (await withTimeoutMs(
            client.readContract({
              address: POLYFUND_VAULT,
              abi: VAULT_ABI,
              functionName: 'rounds',
              args: [BigInt(r)],
            }),
            QUERY_TIMEOUT_MS,
            'rounds read',
          )) as [bigint, bigint];
          dividendsPaid += round[1];
        } catch {
          // One unreadable round must not sink the page — report nulls.
          return { ...out, note: 'A distribution round could not be read — try again shortly.' };
        }
      }
    }
    const eth = (w: bigint) => Math.round((Number(w) / 1e18) * 1e5) / 1e5;
    return {
      ...out,
      status: 'ok',
      sharesSold: Number(totalMinted),
      maxShares: Number(maxSupply),
      sharesOutstanding: Number(outstanding),
      mintPriceEth: eth(mintPrice),
      raisedEth: eth(raised),
      navEth: eth(nav),
      navPerShareEth: eth(navPerNft),
      distributions: rounds,
      dividendsPaidEth: eth(dividendsPaid),
      reservedEth: eth(reserved),
      raiseEndsAt: new Date(Number(raiseDeadline) * 1000).toISOString(),
    };
  } catch (e) {
    console.error('[proof] fund read failed:', e instanceof Error ? e.message : e);
    return { ...out, note: 'Could not read the fund right now — try again shortly.' };
  }
}

// --- x402 ------------------------------------------------------------------

type RawTransfer = { timestamp: string; value: number; txHash: string };

async function fetchInboundTransfers(
  chainId: 4663 | 8453,
  token: string,
  holder: string,
): Promise<RawTransfer[] | null> {
  const api =
    chainId === 4663
      ? 'https://robinhoodchain.blockscout.com/api/v2'
      : 'https://base.blockscout.com/api/v2';
  const out: RawTransfer[] = [];
  let url: string | null = `${api}/addresses/${holder}/token-transfers?type=ERC-20`;
  for (let pages = 0; pages < 10 && url; pages++) {
    let res: Response;
    try {
      res = await fetch(url, {
        signal: AbortSignal.timeout(5_000),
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
        transaction_hash?: string;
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
          txHash: t.transaction_hash ?? '',
        });
      }
    }
    const next = data.next_page_params;
    url = next
      ? `${api}/addresses/${holder}/token-transfers?type=ERC-20&${new URLSearchParams(next).toString()}`
      : null;
  }
  return out;
}

async function readChainBalance(
  chainId: 4663 | 8453,
  token: string,
  holder: string,
): Promise<number | null> {
  try {
    if (chainId === 4663) {
      const clients = [hoodClient(), hoodFallbackClient()];
      for (const client of clients) {
        try {
          const raw = await withTimeoutMs(
            client.readContract({
              address: token as `0x${string}`,
              abi: BALANCE_ABI,
              functionName: 'balanceOf',
              args: [holder as `0x${string}`],
            }),
            QUERY_TIMEOUT_MS,
            'hood balance',
          );
          return Math.round((Number(raw as bigint) / 1e6) * 100) / 100;
        } catch {
          // try the fallback client
        }
      }
      return null;
    }
    const client = createPublicClient({ chain: base, transport: http(BASE_RPC, { timeout: 8_000 }) });
    const raw = await withTimeoutMs(
      client.readContract({
        address: token as `0x${string}`,
        abi: BALANCE_ABI,
        functionName: 'balanceOf',
        args: [holder as `0x${string}`],
      }),
      QUERY_TIMEOUT_MS,
      'base balance',
    );
    return Math.round((Number(raw as bigint) / 1e6) * 100) / 100;
  } catch {
    return null;
  }
}

async function readX402Chain(
  chainId: 4663 | 8453,
  chainName: 'Robinhood Chain' | 'Base',
  token: string,
  symbol: string,
): Promise<X402ChainProof> {
  const [transfers, balance] = await Promise.all([
    fetchInboundTransfers(chainId, token, X402_PAY_TO),
    readChainBalance(chainId, token, X402_PAY_TO),
  ]);
  const base_out: X402ChainProof = {
    chain: chainName,
    chainId,
    symbol,
    status: 'error',
    payments: null,
    settledUsd: null,
    walletBalanceUsd: balance,
    nonProductInflows: null,
    recent: [],
    source: '',
    note: null,
  };
  if (transfers == null) {
    return {
      ...base_out,
      status: 'transfers-unavailable',
      source: `Fee-wallet ${symbol} balance on ${chainName}, read live from the chain. Transfer breakdown unavailable right now.`,
      note:
        chainId === 8453
          ? 'The Base explorer is not answering, so settled payments on Base cannot be listed right now. The balance below is the whole wallet balance — it is not the settled total.'
          : 'The explorer is not answering, so settled payments here cannot be listed right now.',
    };
  }
  const settled = summarizeSettledPayments(transfers);
  const nonProduct = summarizeNonProductInflows(transfers);
  const recent = transfers
    .filter((t) => (X402_PRODUCT_AMOUNTS as readonly number[]).includes(t.value))
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    .slice(0, 10)
    .map((t) => ({ txHash: t.txHash, amountUsd: t.value / 1e6, at: t.timestamp }));
  return {
    ...base_out,
    status: 'ok',
    payments: settled.count,
    settledUsd: settled.totalUsd,
    nonProductInflows: nonProduct,
    recent,
    source: `Inbound ${symbol} transfers to the fee wallet on ${chainName}, counted only when the amount is exactly a product price ($0.01 or $0.05). Source: Blockscout token-transfer records.`,
  };
}

async function readX402(): Promise<X402Proof> {
  const chains = await Promise.all([
    readX402Chain(4663, 'Robinhood Chain', USDG_ADDRESS, 'USDG'),
    readX402Chain(8453, 'Base', USDC_BASE_ADDRESS, 'USDC'),
  ]);
  const verified = chains.filter((c) => c.status === 'ok');
  const totalSettledUsd =
    verified.length > 0
      ? Math.round(verified.reduce((s, c) => s + (c.settledUsd ?? 0), 0) * 100) / 100
      : null;
  const totalPayments =
    verified.length > 0 ? verified.reduce((s, c) => s + (c.payments ?? 0), 0) : null;
  const status =
    verified.length === chains.length ? 'ok' : verified.length > 0 ? 'partial' : 'error';
  return {
    status,
    totalSettledUsd,
    totalPayments,
    chains,
    note:
      status === 'partial'
        ? 'One chain could not be fully read — the total above counts only the chains that could be verified.'
        : null,
  };
}

// --- Aggregate -------------------------------------------------------------

let cache: { at: number; value: ProofSnapshot } | null = null;

export async function getProofSnapshot(): Promise<ProofSnapshot> {
  if (cache && Date.now() - cache.at < PROOF_CACHE_TTL_MS) return cache.value;
  const checkedAt = new Date().toISOString();
  const [escrow, fund, x402, usage] = await Promise.all([
    readEscrow(),
    readFund(),
    readX402(),
    getUsageTotals(),
  ]);
  const value: ProofSnapshot = {
    checkedAt,
    escrow,
    fund,
    x402,
    usage: { ...usage, toolsLive: visibleToolCount() },
  };
  // Cache even partial results for a minute — a failed source must not
  // trigger a fresh chain scan on every page load.
  cache = { at: Date.now(), value };
  return value;
}
