/**
 * Credits watcher (docs/polyagent-credits.md, v1).
 *
 * The server only watches and credits; it never signs or moves funds.
 * Three accepted assets, all on Robinhood Chain (4663), all paid to the
 * same treasury:
 *   - ETH: native transfer, priced at the Coinbase ETH/USD spot price
 *     (Polypad's lib/eth-price.ts approach) at credit time.
 *   - USDG: ERC20 Transfer log, face value (6 decimals).
 *   - $POLYDASH: ERC20 Transfer log, priced from the pool with the
 *     delayed-reading price guard.
 * A payment is a Transfer log (ERC20) or a native value transfer (ETH)
 * whose `to` is the treasury and whose `from` is a wallet linked to
 * exactly one user. Credit only at confirmation depth, with the receipt
 * re-read at that depth, the price check passing, and the
 * (chain_id, tx_hash, log_index) insert succeeding — payment row +
 * ledger row + balance update in one DB transaction. Replays return the
 * existing credit without adding balance. Native ETH uses log_index -1:
 * it has no Transfer log, so it can never collide with an ERC20 log
 * from the same transaction.
 */

import { createPublicClient, defineChain, http, type Address, type PublicClient } from "viem";
import type { AccountStore, PaymentRow } from "../account-store.ts";
import {
  HOOD_CHAIN_ID,
  NATIVE_TRANSFER_LOG_INDEX,
  POLYDASH_ADDRESS,
  TRANSFER_TOPIC,
  USDG_HOOD_ADDRESS,
  bonusBps,
  bonusCapCents,
  ethScanBlocks,
  maxTopupCents,
  minConfirmations,
  rpcUrl4663,
  startBlock,
  tokenForChain,
  tokensForChain,
  treasuryAddress,
} from "./constants.ts";
import {
  ERC20_ABI,
  centsFromEth,
  centsFromPolydash,
  centsFromUsdg,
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
  if (chainId !== HOOD_CHAIN_ID) throw new Error(`Unsupported chain for credits: ${chainId}. Only Robinhood Chain (4663).`);
  return createPublicClient({ chain: robinhoodChain, transport: http(rpcUrl4663(env), { timeout: 10_000 }) }) as PublicClient;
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

export interface NativeTransferInput {
  chainId: number;
  txHash: string;
  from: string;
  to: string;
  /** Native value in wei. */
  amountRaw: bigint;
  blockNumber: bigint;
  blockTimestampMs: number;
}

export interface CreditDeps {
  /** Head block number at credit time. */
  headBlock: bigint;
  /** Receipt status re-read at depth: true = success. */
  receiptOk: boolean;
  /** Current pool price; required for $Polydash. Null = price unavailable. */
  currentPrice?: { sqrtPriceX96: bigint; ethUsd: number } | null;
  /** Current Coinbase ETH/USD; required for ETH. Null = price unavailable. */
  ethUsd?: number | null;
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
 * Reasons a recorded non-credited payment may still recover on a later
 * sighting — the wallet was linked since, confirmations have passed, the
 * price is available now, or the receipt reads now. below_minimum /
 * over_cap are amount-determined and never recover; flagged is an admin
 * decision. Without this, a payment recorded once as unmatched or
 * pending could never credit: the next sighting short-circuited on the
 * old row and the resubmit form told the user it was "still confirming"
 * when it would never credit on its own (Dec 8, 2026).
 */
const RECOVERABLE_REASONS = new Set(["awaiting_confirmations", "unlinked_wallet", "price_unavailable", "failed_receipt"]);

function isRecoverable(payment: PaymentRow): boolean {
  if (payment.status === "pending") return true;
  return payment.status === "unmatched" && RECOVERABLE_REASONS.has(payment.reason ?? "");
}

/** The payment fields known before pricing: user, amount, and status come later. */
type BasePayment = Omit<
  Parameters<AccountStore["creditPayment"]>[0],
  "userId" | "amountCents" | "priceUsd" | "status" | "reason" | "bonusCents"
>;

async function sharedChecks(
  store: AccountStore,
  env: Record<string, string | undefined>,
  input: { chainId: number; txHash: string; logIndex: number; asset: string; amountRaw: bigint; blockNumber: bigint; from: string; to: string },
  deps: CreditDeps,
  now: number,
): Promise<
  | { ok: true; userId: string; basePayment: BasePayment; existingPayment?: PaymentRow }
  | { ok: false; outcome: CreditOutcome }
> {
  if (input.to.toLowerCase() !== treasuryAddress(env)) {
    return { ok: false, outcome: { outcome: "ignored", payment: null, reason: "not_to_treasury" } };
  }
  const existing = await store.getPayment(input.chainId, input.txHash, input.logIndex);
  let existingPayment: PaymentRow | undefined;
  if (existing) {
    if (existing.status === "credited") {
      return { ok: false, outcome: { outcome: "replay", payment: existing, reason: existing.reason ?? undefined, amountCents: existing.amountCents ?? undefined } };
    }
    if (!isRecoverable(existing)) {
      // Terminal: report the row's true state. A resubmit must not claim
      // a below-minimum / over-cap payment is "still confirming".
      return { ok: false, outcome: { outcome: "unmatched", payment: existing, reason: existing.reason ?? undefined, amountCents: existing.amountCents ?? undefined } };
    }
    // Recoverable: fall through to the fresh checks below, carrying the
    // row so finishCredit upgrades it instead of inserting a duplicate.
    existingPayment = existing;
  }
  const basePayment = {
    chainId: input.chainId,
    txHash: input.txHash,
    logIndex: input.logIndex,
    asset: input.asset,
    amountRaw: input.amountRaw.toString(),
    blockNumber: Number(input.blockNumber),
    now,
  };
  const userId = await store.getWalletOwner(input.from);
  if (!userId) {
    const { payment } = await store.creditPayment({ ...basePayment, userId: null, amountCents: null, priceUsd: null, status: "unmatched", reason: "unlinked_wallet" });
    return { ok: false, outcome: { outcome: "unmatched", payment, reason: "unlinked_wallet" } };
  }
  if (!deps.receiptOk) {
    const { payment } = await store.creditPayment({ ...basePayment, userId, amountCents: null, priceUsd: null, status: "unmatched", reason: "failed_receipt" });
    return { ok: false, outcome: { outcome: "unmatched", payment, reason: "failed_receipt" } };
  }
  const needed = BigInt(minConfirmations(env));
  if (deps.headBlock - input.blockNumber < needed) {
    const { payment } = await store.creditPayment({ ...basePayment, userId, amountCents: null, priceUsd: null, status: "pending", reason: "awaiting_confirmations" });
    return { ok: false, outcome: { outcome: "pending", payment, reason: "awaiting_confirmations" } };
  }
  return { ok: true, userId, basePayment, existingPayment };
}

async function finishCredit(
  store: AccountStore,
  env: Record<string, string | undefined>,
  basePayment: BasePayment,
  userId: string,
  amountCents: number,
  priceUsd: string | null,
  bonusCents: number,
  existingPayment?: PaymentRow | null,
): Promise<CreditOutcome> {
  if (amountCents < 1) {
    const { payment } = await store.creditPayment({ ...basePayment, userId, amountCents, priceUsd, status: "unmatched", reason: "below_minimum" });
    return { outcome: "unmatched", payment, reason: "below_minimum" };
  }
  if (amountCents > maxTopupCents(env)) {
    const { payment } = await store.creditPayment({ ...basePayment, userId, amountCents, priceUsd, status: "unmatched", reason: "over_cap" });
    return { outcome: "unmatched", payment, reason: "over_cap" };
  }
  // A payment first recorded non-credited (pending / unmatched) upgrades
  // its existing row; a first sighting inserts a fresh one. Either way
  // the balance moves exactly once.
  const { payment, credited } = existingPayment
    ? await store.recreditPayment(existingPayment.id, userId, amountCents, priceUsd, bonusCents, basePayment.now)
    : await store.creditPayment({
      ...basePayment, userId, amountCents, priceUsd, status: "credited", bonusCents,
    });
  return { outcome: credited ? "credited" : "replay", payment, amountCents };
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
  const token = tokenForChain(log.chainId, log.tokenAddress);
  if (!token) {
    return { outcome: "ignored", payment: null, reason: "token_not_allowlisted" };
  }
  const checked = await sharedChecks(store, env, {
    chainId: log.chainId,
    txHash: log.txHash,
    logIndex: log.logIndex,
    asset: token.asset,
    amountRaw: log.amountRaw,
    blockNumber: log.blockNumber,
    from: log.from,
    to: log.to,
  }, deps, now);
  if (!checked.ok) return checked.outcome;
  const { userId, basePayment } = checked;

  let amountCents: number;
  let priceUsd: string | null = null;
  let bonusCents = 0;
  if (token.asset === "USDG") {
    amountCents = centsFromUsdg(log.amountRaw);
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

  return finishCredit(store, env, basePayment, userId, amountCents, priceUsd, bonusCents, checked.existingPayment);
}

/**
 * Decide + record one native ETH transfer to the treasury. Same
 * confirmation / receipt / wallet checks as the ERC20 path. ETH is priced
 * at the current Coinbase spot price — a public spot price, not a pool
 * price, so no delayed-reading guard applies. No bonus: the bonus is
 * $Polydash-only.
 */
export async function processNativeTransfer(
  store: AccountStore,
  env: Record<string, string | undefined>,
  tx: NativeTransferInput,
  deps: CreditDeps,
): Promise<CreditOutcome> {
  const now = deps.now ?? Date.now();
  if (tx.chainId !== HOOD_CHAIN_ID) {
    return { outcome: "ignored", payment: null, reason: "token_not_allowlisted" };
  }
  const checked = await sharedChecks(store, env, {
    chainId: tx.chainId,
    txHash: tx.txHash,
    logIndex: NATIVE_TRANSFER_LOG_INDEX,
    asset: "ETH",
    amountRaw: tx.amountRaw,
    blockNumber: tx.blockNumber,
    from: tx.from,
    to: tx.to,
  }, deps, now);
  if (!checked.ok) return checked.outcome;
  const { userId, basePayment } = checked;

  const ethUsd = deps.ethUsd ?? null;
  if (ethUsd === null || !Number.isFinite(ethUsd) || ethUsd <= 0) {
    const { payment } = await store.creditPayment({ ...basePayment, userId, amountCents: null, priceUsd: null, status: "unmatched", reason: "price_unavailable" });
    return { outcome: "unmatched", payment, reason: "price_unavailable" };
  }
  const amountCents = centsFromEth(tx.amountRaw, ethUsd);
  return finishCredit(store, env, basePayment, userId, amountCents, ethUsd.toString(), 0, checked.existingPayment);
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
  const outcomes: CreditOutcome[] = [];
  for (const log of receipt.logs) {
    const token = tokenForChain(chainId, log.address);
    if (!token) continue;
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
  // Native ETH: the transaction itself, when it carries value to the treasury.
  const tx = await c.getTransaction({ hash: txHash as `0x${string}` });
  if (tx.to && tx.to.toLowerCase() === treasuryAddress(env) && tx.value > 0n) {
    const block = await c.getBlock({ blockNumber: receipt.blockNumber });
    const ethUsd = await getEthUsd();
    outcomes.push(await processNativeTransfer(store, env, {
      chainId,
      txHash: tx.hash,
      from: tx.from,
      to: tx.to,
      amountRaw: tx.value,
      blockNumber: receipt.blockNumber,
      blockTimestampMs: Number(block.timestamp) * 1000,
    }, { headBlock: head, receiptOk: receipt.status === "success", ethUsd }));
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
  const tokens = tokensForChain(chainId);
  if (tokens.length === 0) return [];
  const fromBlock = startBlock(env) ?? 0n;
  const head = await c.getBlockNumber();
  const outcomes: CreditOutcome[] = [];
  for (const token of tokens) {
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
  }
  // Native ETH moves no Transfer log, so scan the trailing window of
  // blocks directly. The window must cover the gap between watch runs;
  // anything older is still recoverable through the hash fallback.
  outcomes.push(...(await scanNativeEth(store, env, c, head)));
  return outcomes;
}

async function scanNativeEth(
  store: AccountStore,
  env: Record<string, string | undefined>,
  c: PublicClient,
  head: bigint,
): Promise<CreditOutcome[]> {
  const windowBlocks = BigInt(Math.max(1, ethScanBlocks(env)));
  const floor = startBlock(env) ?? 0n;
  const fromBlock = head - windowBlocks + 1n > floor ? head - windowBlocks + 1n : floor;
  const numbers: bigint[] = [];
  for (let b = fromBlock; b <= head; b += 1n) numbers.push(b);
  const outcomes: CreditOutcome[] = [];
  let ethUsd: number | null = null;
  const BATCH = 25;
  for (let i = 0; i < numbers.length; i += BATCH) {
    const batch = numbers.slice(i, i + BATCH);
    const blocks = await Promise.all(
      batch.map((n) => c.getBlock({ blockNumber: n, includeTransactions: true }).catch(() => null)),
    );
    for (const block of blocks) {
      if (!block) continue;
      const txs = block.transactions.filter((tx) => typeof tx !== "string");
      for (const tx of txs) {
        if (!tx.to || tx.to.toLowerCase() !== treasuryAddress(env)) continue;
        if (!tx.value || tx.value <= 0n) continue;
        if (ethUsd === null) ethUsd = await getEthUsd();
        const receipt = await c.getTransactionReceipt({ hash: tx.hash }).catch(() => null);
        outcomes.push(await processNativeTransfer(store, env, {
          chainId: HOOD_CHAIN_ID,
          txHash: tx.hash,
          from: tx.from,
          to: tx.to,
          amountRaw: tx.value,
          blockNumber: block.number,
          blockTimestampMs: Number(block.timestamp) * 1000,
        }, { headBlock: head, receiptOk: receipt?.status === "success", ethUsd }));
      }
    }
  }
  return outcomes;
}

/** Live treasury token balances for the admin view. */
export async function treasuryBalances(
  env: Record<string, string | undefined>,
): Promise<{ polydashRaw: string; usdgRaw: string }> {
  const treasury = treasuryAddress(env) as Address;
  const [polydashRaw, usdgRaw] = await Promise.all([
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
        const c = publicClientFor(HOOD_CHAIN_ID, env);
        return (await c.readContract({ address: USDG_HOOD_ADDRESS as Address, abi: ERC20_ABI, functionName: "balanceOf", args: [treasury] })).toString();
      } catch {
        return "0";
      }
    })(),
  ]);
  return { polydashRaw, usdgRaw };
}
