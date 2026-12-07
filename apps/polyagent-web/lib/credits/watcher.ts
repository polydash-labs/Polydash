/**
 * Credits watcher (docs/polyagent-credits.md, v1).
 *
 * The server only watches and credits; it never signs or moves funds.
 * A payment is a Transfer log whose address is the allowlisted token on
 * that chain, whose `to` is the treasury, and whose `from` is a wallet
 * linked to exactly one user. Credit only at confirmation depth, with the
 * receipt re-read at that depth, the $Polydash price guard passing, and
 * the (chain_id, tx_hash, log_index) insert succeeding — payment row +
 * ledger row + balance update in one DB transaction. Replays return the
 * existing credit without adding balance.
 */

import { createPublicClient, defineChain, http, type Address, type PublicClient } from "viem";
import { base } from "viem/chains";
import type { AccountStore, PaymentRow } from "../account-store.ts";
import {
  BASE_CHAIN_ID,
  HOOD_CHAIN_ID,
  POLYDASH_ADDRESS,
  TRANSFER_TOPIC,
  bonusBps,
  bonusCapCents,
  maxTopupCents,
  minConfirmations,
  rpcUrl4663,
  rpcUrl8453,
  startBlock,
  tokenForChain,
  treasuryAddress,
} from "./constants.ts";
import {
  ERC20_ABI,
  centsFromPolydash,
  centsFromUsdc,
  checkPriceGuard,
  getEthUsd,
  guardParams,
  polydashUsdFromSqrtPrice,
  readSlot0,
} from "./pricing.ts";

export const robinhoodChain = defineChain({
  id: HOOD_CHAIN_ID,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } },
  blockExplorers: { default: { name: "Blockscout", url: "https://robinhoodchain.blockscout.com" } },
});

export function publicClientFor(chainId: number, env: Record<string, string | undefined>): PublicClient {
  if (chainId === HOOD_CHAIN_ID) {
    return createPublicClient({ chain: robinhoodChain, transport: http(rpcUrl4663(env), { timeout: 10_000 }) }) as PublicClient;
  }
  return createPublicClient({ chain: base, transport: http(rpcUrl8453(env), { timeout: 10_000 }) }) as PublicClient;
}

export interface TransferLogInput {
  chainId: number;
  txHash: string;
  logIndex: number;
  tokenAddress: string;
  from: string;
  to: string;
  amountRaw: bigint;
  blockNumber: bigint;
  /** Block timestamp in ms (0 when unknown — the guard then cannot use a delayed reading). */
  blockTimestampMs: number;
}

export interface CreditDeps {
  /** Head block number at credit time. */
  headBlock: bigint;
  /** Receipt status re-read at depth: true = success. */
  receiptOk: boolean;
  /** Current pool price; required for $Polydash. Null = price unavailable. */
  currentPrice?: { sqrtPriceX96: bigint; ethUsd: number } | null;
  now?: number;
}

export interface CreditOutcome {
  outcome: "credited" | "replay" | "pending" | "unmatched" | "ignored";
  payment: PaymentRow | null;
  reason?: string;
  amountCents?: number;
}

function topicToAddress(topic: string): string {
  return `0x${topic.slice(-40)}`.toLowerCase();
}

/**
 * Decide + record one Transfer log. Pure except for the store and the
 * price-reading persistence. Callers supply chain state (head, receipt);
 * this function never invents a price.
 */
export async function processTransferLog(
  store: AccountStore,
  env: Record<string, string | undefined>,
  log: TransferLogInput,
  deps: CreditDeps,
): Promise<CreditOutcome> {
  const now = deps.now ?? Date.now();
  const token = tokenForChain(log.chainId);
  if (!token || log.tokenAddress.toLowerCase() !== token.address) {
    return { outcome: "ignored", payment: null, reason: "token_not_allowlisted" };
  }
  if (log.to.toLowerCase() !== treasuryAddress(env)) {
    return { outcome: "ignored", payment: null, reason: "not_to_treasury" };
  }
  const existing = await store.getPayment(log.chainId, log.txHash, log.logIndex);
  if (existing) {
    return { outcome: existing.status === "credited" ? "replay" : "pending", payment: existing, reason: existing.reason ?? undefined, amountCents: existing.amountCents ?? undefined };
  }

  const basePayment = {
    chainId: log.chainId,
    txHash: log.txHash,
    logIndex: log.logIndex,
    asset: token.asset,
    amountRaw: log.amountRaw.toString(),
    blockNumber: Number(log.blockNumber),
    now,
  };

  const userId = await store.getWalletOwner(log.from);
  if (!userId) {
    const { payment } = await store.creditPayment({ ...basePayment, userId: null, amountCents: null, priceUsd: null, status: "unmatched", reason: "unlinked_wallet" });
    return { outcome: "unmatched", payment, reason: "unlinked_wallet" };
  }
  if (!deps.receiptOk) {
    const { payment } = await store.creditPayment({ ...basePayment, userId, amountCents: null, priceUsd: null, status: "unmatched", reason: "failed_receipt" });
    return { outcome: "unmatched", payment, reason: "failed_receipt" };
  }
  const needed = BigInt(minConfirmations(env, log.chainId));
  if (deps.headBlock - log.blockNumber < needed) {
    const { payment } = await store.creditPayment({ ...basePayment, userId, amountCents: null, priceUsd: null, status: "pending", reason: "awaiting_confirmations" });
    return { outcome: "pending", payment, reason: "awaiting_confirmations" };
  }

  let amountCents: number;
  let priceUsd: string | null = null;
  let bonusCents = 0;
  if (token.asset === "USDC") {
    amountCents = centsFromUsdc(log.amountRaw);
  } else {
    const price = deps.currentPrice;
    if (!price) {
      const { payment } = await store.creditPayment({ ...basePayment, userId, amountCents: null, priceUsd: null, status: "unmatched", reason: "price_unavailable" });
      return { outcome: "unmatched", payment, reason: "price_unavailable" };
    }
    const { delaySec, bandBps } = guardParams(env);
    const readings = await store.listPriceReadings(now - 7 * 24 * 60 * 60 * 1000);
    const paymentAtMs = log.blockTimestampMs || now;
    const guard = checkPriceGuard(readings, paymentAtMs, price.sqrtPriceX96, price.ethUsd, delaySec, bandBps);
    if (!guard.ok || !guard.delayed) {
      const { payment } = await store.creditPayment({ ...basePayment, userId, amountCents: null, priceUsd: null, status: "unmatched", reason: "price_unavailable" });
      return { outcome: "unmatched", payment, reason: "price_unavailable" };
    }
    const delayedUsd = polydashUsdFromSqrtPrice(BigInt(guard.delayed.sqrtPriceX96), guard.delayed.ethUsd);
    priceUsd = delayedUsd.toString();
    amountCents = centsFromPolydash(log.amountRaw, delayedUsd);
    const bps = bonusBps(env);
    if (bps > 0) {
      const already = await store.totalBonusCents(userId);
      const cap = bonusCapCents(env);
      const room = Math.max(0, cap - already);
      bonusCents = Math.min(Math.floor((amountCents * bps) / 10_000), room);
    }
  }

  if (amountCents < 1) {
    const { payment } = await store.creditPayment({ ...basePayment, userId, amountCents, priceUsd, status: "unmatched", reason: "below_minimum" });
    return { outcome: "unmatched", payment, reason: "below_minimum" };
  }
  if (amountCents > maxTopupCents(env)) {
    const { payment } = await store.creditPayment({ ...basePayment, userId, amountCents, priceUsd, status: "unmatched", reason: "over_cap" });
    return { outcome: "unmatched", payment, reason: "over_cap" };
  }
  const { payment, credited } = await store.creditPayment({
    ...basePayment, userId, amountCents, priceUsd, status: "credited", bonusCents,
  });
  return { outcome: credited ? "credited" : "replay", payment, amountCents };
}

/** Live price read: current slot0 + ETH/USD, and persist the reading. */
export async function currentPolydashPrice(
  store: AccountStore,
  env: Record<string, string | undefined>,
  client?: PublicClient,
): Promise<{ sqrtPriceX96: bigint; ethUsd: number } | null> {
  try {
    const c = client ?? publicClientFor(HOOD_CHAIN_ID, env);
    const [sqrtPriceX96, ethUsd] = await Promise.all([readSlot0(c as never), getEthUsd()]);
    if (sqrtPriceX96 === 0n || ethUsd <= 0) return null;
    await store.recordPriceReading({ recordedAt: Date.now(), sqrtPriceX96: sqrtPriceX96.toString(), ethUsd });
    return { sqrtPriceX96, ethUsd };
  } catch {
    return null;
  }
}

/** Process every Transfer log in a transaction receipt (user-submitted hash). */
export async function processTxHash(
  store: AccountStore,
  env: Record<string, string | undefined>,
  chainId: number,
  txHash: string,
  client?: PublicClient,
): Promise<CreditOutcome[]> {
  const c = client ?? publicClientFor(chainId, env);
  const receipt = await c.getTransactionReceipt({ hash: txHash as `0x${string}` });
  const head = await c.getBlockNumber();
  const token = tokenForChain(chainId);
  const outcomes: CreditOutcome[] = [];
  for (const log of receipt.logs) {
    if (!token || log.address.toLowerCase() !== token.address) continue;
    if (log.topics[0]?.toLowerCase() !== TRANSFER_TOPIC) continue;
    const from = topicToAddress(log.topics[1] ?? "0x");
    const to = topicToAddress(log.topics[2] ?? "0x");
    const block = await c.getBlock({ blockNumber: log.blockNumber });
    const price = token.asset === "POLYDASH" ? await currentPolydashPrice(store, env) : null;
    outcomes.push(await processTransferLog(store, env, {
      chainId,
      txHash: log.transactionHash,
      logIndex: log.logIndex,
      tokenAddress: log.address,
      from,
      to,
      amountRaw: log.data ? BigInt(log.data) : 0n,
      blockNumber: log.blockNumber,
      blockTimestampMs: Number(block.timestamp) * 1000,
    }, { headBlock: head, receiptOk: receipt.status === "success", currentPrice: price }));
  }
  return outcomes;
}

/** Scan Transfer logs to the treasury from the configured start block. */
export async function scanChain(
  store: AccountStore,
  env: Record<string, string | undefined>,
  chainId: number,
  client?: PublicClient,
): Promise<CreditOutcome[]> {
  const c = client ?? publicClientFor(chainId, env);
  const token = tokenForChain(chainId);
  if (!token) return [];
  const fromBlock = startBlock(env, chainId) ?? 0n;
  const head = await c.getBlockNumber();
  const logs = await c.getLogs({
    address: token.address as Address,
    event: {
      type: "event",
      name: "Transfer",
      inputs: [
        { name: "from", type: "address", indexed: true },
        { name: "to", type: "address", indexed: true },
        { name: "value", type: "uint256", indexed: false },
      ],
    },
    args: { to: treasuryAddress(env) as Address },
    fromBlock,
    toBlock: head,
  });
  const outcomes: CreditOutcome[] = [];
  for (const log of logs) {
    const receipt = await c.getTransactionReceipt({ hash: log.transactionHash });
    const block = await c.getBlock({ blockNumber: log.blockNumber });
    const price = token.asset === "POLYDASH" ? await currentPolydashPrice(store, env) : null;
    outcomes.push(await processTransferLog(store, env, {
      chainId,
      txHash: log.transactionHash,
      logIndex: log.logIndex,
      tokenAddress: log.address,
      from: log.args.from ?? "",
      to: log.args.to ?? "",
      amountRaw: log.args.value ?? 0n,
      blockNumber: log.blockNumber,
      blockTimestampMs: Number(block.timestamp) * 1000,
    }, { headBlock: head, receiptOk: receipt.status === "success", currentPrice: price }));
  }
  return outcomes;
}

/** Live treasury token balances for the admin view. */
export async function treasuryBalances(
  env: Record<string, string | undefined>,
): Promise<{ polydashRaw: string; usdcRaw: string }> {
  const treasury = treasuryAddress(env) as Address;
  const [polydashRaw, usdcRaw] = await Promise.all([
    (async () => {
      try {
        const c = publicClientFor(HOOD_CHAIN_ID, env);
        return (await c.readContract({ address: POLYDASH_ADDRESS as Address, abi: ERC20_ABI, functionName: "balanceOf", args: [treasury] })).toString();
      } catch {
        return "0";
      }
    })(),
    (async () => {
      try {
        const c = publicClientFor(BASE_CHAIN_ID, env);
        return (await c.readContract({ address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address, abi: ERC20_ABI, functionName: "balanceOf", args: [treasury] })).toString();
      } catch {
        return "0";
      }
    })(),
  ]);
  return { polydashRaw, usdcRaw };
}
