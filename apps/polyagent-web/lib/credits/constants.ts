/**
 * Polyagent credits v1 — constants and env parsing.
 * Source of truth: docs/polyagent-credits.md. Public defaults only; no
 * secrets here. Anything unset must 503/skip cleanly, never invent a value.
 */

export const POLYDASH_ADDRESS = "0x319525528f42167eF7fC18b77b889958080568e4" as const;
export const USDC_BASE_ADDRESS = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
export const HOOD_CHAIN_ID = 4663;
export const BASE_CHAIN_ID = 8453;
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

export function rpcUrl8453(env: Env): string {
  return env.POLYAGENT_RPC_URL_8453 ?? "https://mainnet.base.org";
}

export function minConfirmations(env: Env, chainId: number): number {
  return chainId === HOOD_CHAIN_ID
    ? envInt(env, "POLYAGENT_CREDITS_MIN_CONFIRMATIONS_4663", 10)
    : envInt(env, "POLYAGENT_CREDITS_MIN_CONFIRMATIONS_8453", 5);
}

export function startBlock(env: Env, chainId: number): bigint | null {
  const raw = chainId === HOOD_CHAIN_ID
    ? env.POLYAGENT_CREDITS_START_BLOCK_4663
    : env.POLYAGENT_CREDITS_START_BLOCK_8453;
  if (!raw) return null;
  try {
    return BigInt(raw);
  } catch {
    return null;
  }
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

/** Token allowlist for a chain. Anything else to the treasury is unmatched. */
export function tokenForChain(chainId: number): { address: string; decimals: number; asset: string } | null {
  if (chainId === HOOD_CHAIN_ID) return { address: POLYDASH_ADDRESS.toLowerCase(), decimals: 18, asset: "POLYDASH" };
  if (chainId === BASE_CHAIN_ID) return { address: USDC_BASE_ADDRESS.toLowerCase(), decimals: 6, asset: "USDC" };
  return null;
}
