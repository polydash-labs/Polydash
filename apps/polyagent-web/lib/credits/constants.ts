/**
 * Polyagent credits v1 — constants and env parsing.
 * Source of truth: docs/polyagent-credits.md. Public defaults only; no
 * secrets here. Anything unset must 503/skip cleanly, never invent a value.
 */

export const POLYDASH_ADDRESS = "0x319525528f42167eF7fC18b77b889958080568e4" as const;
/** USDG on Robinhood Chain (6 decimals) — confirmed in Polypad lib/agents/pay-tokens.ts. */
export const USDG_HOOD_ADDRESS = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as const;
export const HOOD_CHAIN_ID = 4663;
export const TREASURY_DEFAULT = "0x976A793c51C5266382B6A949D8C3F13428bC8Aa5" as const;
/** NOT the Polyagent treasury. Polypad's X402_PAY_TO — never use it here. */
export const POLYDASH_WETH_POOL_ID =
  "0xc37d18932ac3bf4d8482ae1b210bbc640a367e708fedda95cfa6724f685274b5" as const;
export const STATE_VIEW = "0xf3334192d15450cdd385c8b70e03f9a6bd9e673b" as const;
export const POLYDASH_BUY_URL =
  "https://app.uniswap.org/swap?chain=robinhood&inputCurrency=ETH&outputCurrency=0x319525528f42167eF7fC18b77b889958080568e4" as const;

export const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef" as const;

type Env = Record<string, string | undefined>;

export function envInt(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.floor(value) : fallback;
}

export function envNum(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export function treasuryAddress(env: Env): string {
  return (env.POLYAGENT_TREASURY_ADDRESS ?? TREASURY_DEFAULT).toLowerCase();
}

export function rpcUrl4663(env: Env): string {
  // Polypad's public Hood default (polypad/web/lib/chain.ts).
  return env.POLYAGENT_RPC_URL_4663 ?? "https://rpc.mainnet.chain.robinhood.com";
}

export function minConfirmations(env: Env): number {
  return envInt(env, "POLYAGENT_CREDITS_MIN_CONFIRMATIONS_4663", 10);
}

export function startBlock(env: Env): bigint | null {
  const raw = env.POLYAGENT_CREDITS_START_BLOCK_4663;
  if (!raw) return null;
  try {
    return BigInt(raw);
  } catch {
    return null;
  }
}

/**
 * How many trailing blocks the native-ETH scan covers per watch run.
 * Native ETH moves no Transfer log, so the scan reads blocks directly;
 * the window must be wide enough to cover the gap between watch runs.
 */
export function ethScanBlocks(env: Env): number {
  return envInt(env, "POLYAGENT_CREDITS_ETH_SCAN_BLOCKS", 2000);
}

export function priceDelaySec(env: Env): number {
  return envInt(env, "POLYAGENT_CREDITS_PRICE_DELAY_SEC", 600);
}

export function priceBandBps(env: Env): number {
  return envInt(env, "POLYAGENT_CREDITS_PRICE_BAND_BPS", 200);
}

export function maxTopupCents(env: Env): number {
  return envInt(env, "POLYAGENT_CREDITS_MAX_TOPUP_CENTS", 100_000);
}

export function trialCents(env: Env): number {
  return envInt(env, "POLYAGENT_CREDITS_TRIAL_CENTS", 0);
}

export function bonusBps(env: Env): number {
  return envInt(env, "POLYAGENT_CREDITS_POLYDASH_BONUS_BPS", 0);
}

export function bonusCapCents(env: Env): number {
  return envInt(env, "POLYAGENT_CREDITS_POLYDASH_BONUS_CAP_CENTS", 0);
}

export function adminEmails(env: Env): Set<string> {
  return new Set(
    (env.POLYAGENT_CREDITS_ADMIN_EMAILS ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

export function isAdmin(env: Env, email: string | null): boolean {
  return email !== null && adminEmails(env).has(email.toLowerCase());
}

export interface AllowlistedToken {
  address: string;
  decimals: number;
  asset: string;
}

/**
 * The three accepted top-up assets, all on Robinhood Chain (4663), all
 * paid to the same treasury. USDC on Base was the v1 leg and is dropped:
 * it shared nothing with the Hood rails (different chain, RPC, and
 * token) and the brief supersedes it with ETH / USDG / $POLYDASH.
 */
export function tokensForChain(chainId: number): AllowlistedToken[] {
  if (chainId !== HOOD_CHAIN_ID) return [];
  return [
    { address: POLYDASH_ADDRESS.toLowerCase(), decimals: 18, asset: "POLYDASH" },
    { address: USDG_HOOD_ADDRESS.toLowerCase(), decimals: 6, asset: "USDG" },
  ];
}

/** The allowlisted token for a Transfer log, or null when not allowlisted. */
export function tokenForChain(chainId: number, tokenAddress: string): AllowlistedToken | null {
  return tokensForChain(chainId).find((t) => t.address === tokenAddress.toLowerCase()) ?? null;
}

/** log_index sentinel for a native ETH payment: it has no Transfer log. */
export const NATIVE_TRANSFER_LOG_INDEX = -1;
