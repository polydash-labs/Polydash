/**
 * $Polydash pricing for credits v1.
 *
 * Price comes ONLY from the Uniswap v4 POLYDASH/WETH pool via StateView
 * slot0 (pool id only — never assume the "1% fee, no hook" comment is the
 * pool key) times Coinbase ETH/USD. Never CoinGecko, never DexScreener.
 * USDG is priced at face value and never reads a pool. ETH is priced at
 * the same Coinbase ETH/USD spot price (Polypad's lib/eth-price.ts
 * approach: api.coinbase.com/v2/prices/ETH-USD/spot, 60 s cache) — a
 * public spot price, not a pool price, so no delayed-reading guard applies.
 *
 * Guard (docs/polyagent-credits.md): when crediting, use a reading from
 * before the payment by at least PRICE_DELAY_SEC (600s) and only if the
 * slot0 at credit time is within PRICE_BAND_BPS (200) of that reading.
 * Otherwise the payment stays unmatched with reason price_unavailable.
 */

import { POLYDASH_WETH_POOL_ID, STATE_VIEW, priceBandBps, priceDelaySec } from "./constants.ts";
import type { PriceReading } from "../account-store.ts";

const Q192 = 2n ** 192n;

export const STATE_VIEW_ABI = [
  {
    type: "function",
    name: "getSlot0",
    stateMutability: "view",
    inputs: [{ name: "poolId", type: "bytes32" }],
    outputs: [
      { name: "sqrtPriceX96", type: "uint160" },
      { name: "tick", type: "int24" },
      { name: "protocolFee", type: "uint24" },
      { name: "lpFee", type: "uint24" },
    ],
  },
] as const;

export const ERC20_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

/**
 * WETH (wei) for an amount of POLYDASH (wei) at a pool sqrtPriceX96.
 * Same formula as Polypad's lib/credits/pricing.ts and lib/total-tvl.ts:
 * wethWei = polydashWei * 2^192 / sqrtPriceX96^2.
 */
export function polydashWethFromSqrtPrice(sqrtPriceX96: bigint, amountWei: bigint): bigint {
  if (sqrtPriceX96 === 0n) return 0n;
  return (amountWei * Q192) / (sqrtPriceX96 * sqrtPriceX96);
}

/** POLYDASH/USD from a slot0 sqrt price and ETH/USD. Returns 0 when unusable. */
export function polydashUsdFromSqrtPrice(sqrtPriceX96: bigint, ethUsd: number): number {
  if (sqrtPriceX96 === 0n || !Number.isFinite(ethUsd) || ethUsd <= 0) return 0;
  const oneTokenWei = 10n ** 18n;
  const wethWei = polydashWethFromSqrtPrice(sqrtPriceX96, oneTokenWei);
  const weth = Number(wethWei) / 1e18;
  return weth * ethUsd;
}

/** Whole cents (floored) of a POLYDASH amount at a USD price. */
export function centsFromPolydash(amountWei: bigint, priceUsd: number): number {
  if (!Number.isFinite(priceUsd) || priceUsd <= 0 || amountWei <= 0n) return 0;
  const price12 = BigInt(Math.round(priceUsd * 1e12));
  if (price12 <= 0n) return 0;
  const usd6 = (amountWei * price12) / 10n ** 24n;
  return Number(usd6 / 10_000n);
}

/** USDC at face value: 1,000,000 base units (6 dp) = $1.00 = 100 cents. */
export function centsFromUsdc(amountRaw: bigint): number {
  if (amountRaw <= 0n) return 0;
  return Number(amountRaw / 10_000n);
}

/** USDG at face value, same 6-decimal math as USDC: $1 of USDG is $1 of credit. */
export function centsFromUsdg(amountRaw: bigint): number {
  return centsFromUsdc(amountRaw);
}

/** Whole cents (floored) of an ETH amount (wei) at a USD price. */
export function centsFromEth(amountWei: bigint, ethUsd: number): number {
  if (!Number.isFinite(ethUsd) || ethUsd <= 0 || amountWei <= 0n) return 0;
  const price12 = BigInt(Math.round(ethUsd * 1e12));
  if (price12 <= 0n) return 0;
  const usd6 = (amountWei * price12) / 10n ** 24n;
  return Number(usd6 / 10_000n);
}

/**
 * Display a dollar amount: formatUsd(1448.46) -> "$1,448.46".
 * Input is DOLLARS, not cents. The pay page keeps its top-up amount in
 * dollars (presets, custom input, MAX_DOLLARS) and prices in dollars
 * (getEthUsd, polydashUsdFromSqrtPrice), so dollar values go through
 * here — never through dollars() (lib/routines.ts), which takes cents
 * and divides by 100. Passing dollars to dollars() is what showed
 * "~$14.49 per ETH" for a $1,448.46 spot price (Dec 8, 2026).
 */
export function formatUsd(amountDollars: number): string {
  if (!Number.isFinite(amountDollars)) return "$0.00";
  return `$${amountDollars.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Crypto units for a dollar amount at a USD price: cryptoAmountFor(0.05,
 * 1448.46) -> ~0.0000345 ETH; cryptoAmountFor(5, 1448.46) -> ~0.0035 ETH.
 * Both inputs are in dollars; the result is in the crypto's own units
 * (ETH, or $Polydash tokens). The pay page's amount is dollars, so this
 * is amount / price — do NOT divide the amount by 100 first (that was
 * the cents/dollars mix-up that would have suggested 100x too little).
 */
export function cryptoAmountFor(amountDollars: number, priceUsd: number): number {
  if (!Number.isFinite(amountDollars) || !Number.isFinite(priceUsd) || priceUsd <= 0 || amountDollars <= 0) return 0;
  return amountDollars / priceUsd;
}

let ethUsdCache: { price: number; at: number } | null = null;

/** ETH/USD from Coinbase's public spot API (60 s cache). 0 = unavailable. */
export async function getEthUsd(fetchImpl: typeof fetch = fetch): Promise<number> {
  try {
    if (ethUsdCache && Date.now() - ethUsdCache.at < 60_000) return ethUsdCache.price;
    const res = await fetchImpl("https://api.coinbase.com/v2/prices/ETH-USD/spot", { cache: "no-store" });
    const json = (await res.json()) as { data?: { amount?: string } };
    const price = Number(json?.data?.amount);
    if (!Number.isFinite(price) || price <= 0) throw new Error("bad price");
    ethUsdCache = { price, at: Date.now() };
    return price;
  } catch {
    return ethUsdCache?.price ?? 0;
  }
}

export interface PriceGuardResult {
  ok: boolean;
  /** Delayed reading used for the price, if any. */
  delayed: PriceReading | null;
  /** Current POLYDASH/USD at credit time, if readable. */
  currentUsd: number | null;
  reason?: string;
}

/**
 * Pure guard check over a readings series. `readings` must be sorted
 * ascending by recordedAt. `paymentAtMs` is the payment time; the delayed
 * reading must be at least `delaySec` seconds before it. `currentSqrt` is
 * the slot0 at credit time with its ETH/USD.
 */
export function checkPriceGuard(
  readings: PriceReading[],
  paymentAtMs: number,
  currentSqrt: bigint,
  currentEthUsd: number,
  delaySec: number,
  bandBps: number,
): PriceGuardResult {
  const cutoff = paymentAtMs - delaySec * 1000;
  const delayed = [...readings].reverse().find((r) => r.recordedAt <= cutoff) ?? null;
  if (!delayed) return { ok: false, delayed: null, currentUsd: null, reason: "price_unavailable" };
  const delayedUsd = polydashUsdFromSqrtPrice(BigInt(delayed.sqrtPriceX96), delayed.ethUsd);
  const currentUsd = polydashUsdFromSqrtPrice(currentSqrt, currentEthUsd);
  if (delayedUsd <= 0 || currentUsd <= 0) {
    return { ok: false, delayed, currentUsd: currentUsd > 0 ? currentUsd : null, reason: "price_unavailable" };
  }
  const diffBps = Math.abs(currentUsd - delayedUsd) / delayedUsd * 10_000;
  if (diffBps > bandBps) {
    return { ok: false, delayed, currentUsd, reason: "price_unavailable" };
  }
  return { ok: true, delayed, currentUsd };
}

/** Guard parameters from env, for callers that pass the raw env record. */
export function guardParams(env: Record<string, string | undefined>): { delaySec: number; bandBps: number } {
  return { delaySec: priceDelaySec(env), bandBps: priceBandBps(env) };
}

/** Read the current slot0 for the pool id via a viem public client. */
export async function readSlot0(client: {
  readContract: (args: unknown) => Promise<readonly [bigint, number, number, number]>;
}): Promise<bigint> {
  const [sqrtPriceX96] = await client.readContract({
    address: STATE_VIEW,
    abi: STATE_VIEW_ABI,
    functionName: "getSlot0",
    args: [POLYDASH_WETH_POOL_ID],
  });
  return sqrtPriceX96;
}
