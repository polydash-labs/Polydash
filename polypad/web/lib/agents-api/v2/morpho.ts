/**
 * Plain Morpho Blue lending on Arbitrum One (42161) for the Polypad agent API.
 *
 * This is NOT Longbow. Longbow is a Hood-only curator: its 14 tools stay
 * Hood-only and its contracts do not exist on Arbitrum. Morpho Blue itself
 * is live on Arbitrum (0x6c247b…), with 271 indexed markets, and this file
 * integrates it directly — no curator, no vaults, no BOW.
 *
 * Data sources (read-only, keyless):
 *   - Morpho Read API: GET https://api.morpho.org/v0/blue/markets
 *     (configuration only: loan/collateral tokens, oracle, IRM, LLTV) and
 *     GET /v0/tokens/42161:{address} (+ /price). The old GraphQL API
 *     (api.morpho.org/graphql) is deprecated and is NOT used: Morpho's own
 *     migration guide says it is being removed (Jan 2027), and the Read API
 *     is its replacement. Cached 60s (config) / 60s (prices) / 1h (metadata).
 *   - Morpho Blue reads through viem on Arbitrum (idToMarketParams,
 *     market, position). On-chain state is preferred wherever it exists:
 *     totals and positions always come from the contract, never the API.
 *
 * Two phases, one registry (same shape as Longbow):
 *   - Phase 1 (read, live now): markets, market, position. No flag, no signing.
 *   - Phase 2 (prepare, built but gated): supply, borrow, repay,
 *     add_collateral, withdraw_collateral, close. Gated by
 *     MORPHO_PREPARE_ENABLED (default false); runTool refuses them and
 *     tools/list hides them while the flag is off. Prepares ship only after
 *     adapter verification + Warden review — this file builds the code, it
 *     never flips the flag.
 *
 * Prepare design (direct Morpho calls, exactly like Longbow's prepares):
 * supply / supplyCollateral / borrow / repay / withdrawCollateral against
 * Morpho Blue on Arbitrum. Exact-amount approvals only, never unlimited.
 * Step 1 is simulated; the signing page re-checks later steps. Attribution
 * is OFF for every Morpho prepare: the ERC-8021 suffix must never be
 * appended to third-party (Morpho) calldata.
 *
 * Guardrails (all enforced before anything is built):
 *   - Per-market screen (prepare only): Chainlink-oracled markets only, and
 *     LLTV <= 0.625. Jon-approved exceptions go in MORPHO_MARKET_ALLOWLIST
 *     (comma-separated marketIds, e.g. "0x021b…").
 *   - Health factor floor 1.15 on every borrow / withdraw / close check.
 *     The resulting health factor and liquidation price are in every summary.
 *   - Amounts: $25,000 USD cap per prepared action (loan or collateral,
 *     priced by Morpho's token-price endpoint), confirmLarge above $1,000
 *     USD. There is no single loan token here, so the cap is in USD value,
 *     not in one token's units.
 *   - A market with LLTV 0 (or an oracle that is the zero address) is dead
 *     and is refused by the screen.
 *
 * Known limits:
 *   - Health factors use Morpho's token-price endpoint (DefiLlama provider)
 *     and Morpho's stored totals, which are stale since the market's last
 *     interaction (interest accrues lazily). The on-chain simulation is the
 *     safety net.
 *   - There is no Morpho "multiply" here: a multiply needs Bundler3 (or
 *     BlueBundlesV1) plus a Uniswap swap leg, and the adapter addresses for
 *     that flow are not all verified yet (see the build record). Out of scope.
 *   - Withdrawing supplied loan assets (Morpho.withdraw) is not built yet;
 *     withdraw_collateral covers posted collateral only. It is a one-function
 *     addition once this pattern is reviewed.
 */
import { encodeFunctionData, getAddress, isAddress, type Hex } from 'viem';
import { ARBITRUM_CHAIN_ID, CHAIN_ADDRESSES } from './config';
import { CHAINLINK_FEEDS_ARBITRUM } from './markets';
import { ARBITRUM, ctxForChain } from './chains';
import {
  ApiError, assertNotFeeWallet, bodyGuard, cached, optUint, parseUnits10, reqAddress,
  unitsDisplay, type Addr, type Ctx, type Meta,
} from './core';
import { finishPrepared, validReturnUrl, type StepInput } from './prepared';
import { fmtHf, parseTokenAmount, toAssetsDown } from './longbow';
import { erc20Abi, morphoAbi } from './abis';

const MORPHO_API = 'https://api.morpho.org';
const FETCH_TIMEOUT_MS = 8_000;
const UA = 'Polypad/2.2 (+https://polypad.family)';

/** Health factor below this is refused. Same floor as Longbow. */
export const MORPHO_HF_FLOOR = 1.15;
/** Default per-market screen: LLTV at or below this (wad 0.625e18). */
export const MORPHO_MAX_LLTV_WAD = 625_000_000_000_000_000n;
/** USD-value cap per prepared action, and the confirmLarge threshold. */
export const MORPHO_USD_MAX = 25_000;
export const MORPHO_USD_CONFIRM = 1_000;

/** Morpho Blue on Arbitrum (docs.morpho.org; 15,582 bytes of code, verified live Nov 30, 2026). */
export const MORPHO_ARB = CHAIN_ADDRESSES[ARBITRUM_CHAIN_ID].morpho;
/**
 * Morpho Bundler3 on Arbitrum (0x1FA4…). Verified Nov 30, 2026: identical
 * bytecode to the Hood Bundler3 (same length, 1,547 bytes, same code hash),
 * same empty-multicall revert, Arbiscan labels it "Morpho: Bundler3", and
 * its recent internal transactions call the Morpho adapters. It is NOT
 * used by any prepare in this file (direct Morpho calls need no bundler);
 * it is recorded here for the future multiply design + Warden review.
 */
export const MORPHO_ARB_BUNDLER3 = CHAIN_ADDRESSES[ARBITRUM_CHAIN_ID].bundler3;
/**
 * Morpho BlueBundlesV1 on Arbitrum (0x30a3…). From docs.morpho.org
 * addresses page (arbiscan link); 18,095 bytes of code, verified live
 * Nov 30, 2026. The successor to Bundler3 for Blue flows. Also not used
 * by any prepare in this file; recorded for the Warden package.
 */
export const MORPHO_ARB_BLUE_BUNDLES = CHAIN_ADDRESSES[ARBITRUM_CHAIN_ID].blueBundlesV1;

/** Phase 2 flag. Default false; Warden review gates turning it on. */
export function morphoPrepareEnabled(): boolean {
  return process.env.MORPHO_PREPARE_ENABLED === 'true';
}

export const MORPHO_PREPARE_TOOL_NAMES = new Set([
  'polypad_prepare_morpho_supply',
  'polypad_prepare_morpho_borrow',
  'polypad_prepare_morpho_repay',
  'polypad_prepare_morpho_add_collateral',
  'polypad_prepare_morpho_withdraw_collateral',
  'polypad_prepare_morpho_close',
]);

export function isMorphoPrepareTool(name: string): boolean {
  return MORPHO_PREPARE_TOOL_NAMES.has(name);
}

/** MarketIds Jon has approved as exceptions to the per-market screen (comma-separated marketIds). */
function marketAllowlist(): Set<string> {
  return new Set(
    (process.env.MORPHO_MARKET_ALLOWLIST ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

// ---------------------------------------------------------------- Morpho Read API

async function fetchMorphoApi(path: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${MORPHO_API}${path}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/json', 'user-agent': UA } });
  } catch {
    throw new ApiError(503, 'morpho_unavailable', 'Morpho did not answer. Try again shortly.');
  }
  if (!res.ok) {
    if (res.status === 404) throw new ApiError(404, 'not_found', 'Morpho has no record for that market or token.');
    throw new ApiError(503, 'morpho_unavailable', `Morpho did not answer (HTTP ${res.status}). Try again shortly.`);
  }
  return res.json() as Promise<unknown>;
}

export type MorphoMarketConfig = {
  marketId: string;
  loanToken: Addr;
  collateralToken: Addr;
  oracle: Addr;
  irm: Addr;
  /** LLTV in wad (1e18 = 100%). */
  lltv: bigint;
  listed: boolean;
  creationBlock: string;
  loanSymbol: string;
  loanDecimals: number;
  collateralSymbol: string;
  collateralDecimals: number;
};

export type TokenMeta = { symbol: string; decimals: number; name: string };

async function tokenMeta(ctx: Ctx, token: Addr): Promise<TokenMeta> {
  return cached(ctx, `morpho-token:${token.toLowerCase()}`, 3_600_000, async () => {
    try {
      const j = (await fetchMorphoApi(`/v0/tokens/42161:${token}`)) as { data?: { symbol?: unknown; decimals?: unknown; name?: unknown } };
      const d = j.data ?? {};
      const symbol = typeof d.symbol === 'string' && d.symbol !== '' ? d.symbol : token.slice(0, 8);
      const decimals = typeof d.decimals === 'number' ? d.decimals : 18;
      const name = typeof d.name === 'string' ? d.name : symbol;
      return { symbol, decimals, name };
    } catch {
      // A metadata miss must not kill a market read: fall back to the
      // address prefix and 18 decimals, and say so in the response.
      return { symbol: token.slice(0, 8), decimals: 18, name: token.slice(0, 8) };
    }
  });
}

/** USD price of a token from Morpho's token-price endpoint (DefiLlama provider). Null when unknown. */
async function tokenPrice(ctx: Ctx, token: Addr): Promise<number | null> {
  return cached(ctx, `morpho-price:${token.toLowerCase()}`, 60_000, async () => {
    try {
      const j = (await fetchMorphoApi(`/v0/tokens/42161:${token}/price`)) as { data?: { price?: unknown } };
      const p = j.data?.price;
      return typeof p === 'number' && Number.isFinite(p) && p > 0 ? p : null;
    } catch {
      return null;
    }
  });
}

type ApiMarketRow = {
  chain_id?: unknown;
  market_id?: unknown;
  loan_token?: unknown;
  collateral_token?: unknown;
  oracle_address?: unknown;
  irm_address?: unknown;
  lltv_wad?: unknown;
  creation_block_number?: unknown;
};

function asConfigRow(row: ApiMarketRow, listed: boolean): Omit<MorphoMarketConfig, 'loanSymbol' | 'loanDecimals' | 'collateralSymbol' | 'collateralDecimals'> {
  const marketId = typeof row.market_id === 'string' ? row.market_id : '';
  const loan = typeof row.loan_token === 'string' ? row.loan_token : '';
  const collateral = typeof row.collateral_token === 'string' ? row.collateral_token : '';
  const oracle = typeof row.oracle_address === 'string' ? row.oracle_address : '';
  const irm = typeof row.irm_address === 'string' ? row.irm_address : '';
  if (!/^0x[0-9a-fA-F]{64}$/.test(marketId) || !isAddress(loan) || !isAddress(collateral) || !isAddress(oracle) || !isAddress(irm)) {
    throw new ApiError(503, 'morpho_unavailable', 'Morpho returned a market in an unexpected shape.');
  }
  return {
    marketId: marketId.toLowerCase(),
    loanToken: getAddress(loan),
    collateralToken: getAddress(collateral),
    oracle: getAddress(oracle),
    irm: getAddress(irm),
    lltv: BigInt(typeof row.lltv_wad === 'string' ? row.lltv_wad : '0'),
    listed,
    creationBlock: typeof row.creation_block_number === 'string' ? row.creation_block_number : '',
  };
}

async function enrichConfig(ctx: Ctx, row: Omit<MorphoMarketConfig, 'loanSymbol' | 'loanDecimals' | 'collateralSymbol' | 'collateralDecimals'>): Promise<MorphoMarketConfig> {
  const [loan, collateral] = await Promise.all([tokenMeta(ctx, row.loanToken), tokenMeta(ctx, row.collateralToken)]);
  return { ...row, loanSymbol: loan.symbol, loanDecimals: loan.decimals, collateralSymbol: collateral.symbol, collateralDecimals: collateral.decimals };
}

/** Walk the cursor pages of List markets. Cached 60s; one page holds all 271 at limit 1000. */
async function fetchMarketRows(ctx: Ctx, listedOnly: boolean): Promise<ApiMarketRow[]> {
  return cached(ctx, `morpho-market-rows:${listedOnly ? 'listed' : 'all'}`, 60_000, async () => {
    const rows: ApiMarketRow[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page += 1) {
      const qs = `chain_id=42161&limit=1000${listedOnly ? '&listed=true' : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const j = (await fetchMorphoApi(`/v0/blue/markets?${qs}`)) as { data?: unknown; cursor?: unknown };
      if (!Array.isArray(j.data)) throw new ApiError(503, 'morpho_unavailable', 'Morpho returned markets in an unexpected shape.');
      rows.push(...(j.data as ApiMarketRow[]));
      cursor = typeof j.cursor === 'string' && j.cursor !== '' ? j.cursor : null;
      if (!cursor) break;
    }
    return rows;
  });
}

async function fetchMarketConfig(ctx: Ctx, marketId: string): Promise<MorphoMarketConfig> {
  const j = (await fetchMorphoApi(`/v0/blue/markets/42161:${marketId.toLowerCase()}`)) as { data?: ApiMarketRow };
  if (!j.data || typeof j.data !== 'object') throw new ApiError(404, 'not_found', `Morpho has no market with marketId ${marketId.slice(0, 18)}… on Arbitrum One.`);
  // The single-market route carries no `listed` flag; look it up in the
  // listed set (cached) so the response can say whether Morpho lists it.
  const listedRows = await fetchMarketRows(ctx, true).catch(() => [] as ApiMarketRow[]);
  const listed = listedRows.some((r) => typeof r.market_id === 'string' && (r.market_id as string).toLowerCase() === marketId.toLowerCase());
  return enrichConfig(ctx, asConfigRow(j.data, listed));
}

// ---------------------------------------------------------------- on-chain (Arbitrum Morpho Blue)

export type MorphoMarketParams = readonly [Addr, Addr, Addr, Addr, bigint];

export async function morphoMarketParamsOf(actx: Ctx, marketId: string): Promise<MorphoMarketParams> {
  const p = await actx.client.readContract({
    address: MORPHO_ARB, abi: morphoAbi, functionName: 'idToMarketParams', args: [marketId as `0x${string}`],
  });
  return [p[0], p[1], p[2], p[3], p[4]];
}

export type MorphoMarketState = {
  totalSupplyAssets: bigint;
  totalSupplyShares: bigint;
  totalBorrowAssets: bigint;
  totalBorrowShares: bigint;
  lastUpdate: bigint;
  fee: bigint;
};

export async function morphoMarketStateOf(actx: Ctx, marketId: string): Promise<MorphoMarketState> {
  const m = await actx.client.readContract({
    address: MORPHO_ARB, abi: morphoAbi, functionName: 'market', args: [marketId as `0x${string}`],
  });
  return {
    totalSupplyAssets: m[0], totalSupplyShares: m[1], totalBorrowAssets: m[2],
    totalBorrowShares: m[3], lastUpdate: m[4], fee: m[5],
  };
}

export type MorphoPositionState = { supplyShares: bigint; borrowShares: bigint; collateral: bigint };

export async function morphoPositionOf(actx: Ctx, marketId: string, user: Addr): Promise<MorphoPositionState> {
  const p = await actx.client.readContract({
    address: MORPHO_ARB, abi: morphoAbi, functionName: 'position', args: [marketId as `0x${string}`, user],
  });
  return { supplyShares: p[0], borrowShares: p[1], collateral: p[2] };
}

async function arbTokenDecimals(actx: Ctx, token: Addr): Promise<number> {
  return cached(actx, `morpho-decimals:${token.toLowerCase()}`, 3_600_000, async () => {
    try {
      const d = await actx.client.readContract({ address: token, abi: erc20Abi, functionName: 'decimals' });
      return Number(d);
    } catch {
      return 18;
    }
  });
}

/**
 * Health factor with both sides in USD: (collateral value x LLTV) / debt
 * value. Infinity when there is no debt. Unlike Longbow's version, the loan
 * token is generic here, so the debt leg needs the loan token's USD price —
 * a $1-pegged loan token is NOT assumed.
 */
export function healthFactorUsd(
  collateralBase: bigint, collateralDec: number, collateralPriceUsd: number,
  lltv: number, debtBase: bigint, loanDec: number, loanPriceUsd: number,
): number {
  if (debtBase <= 0n) return Number.POSITIVE_INFINITY;
  const collateralValue = (Number(collateralBase) / 10 ** collateralDec) * collateralPriceUsd;
  const debtValue = (Number(debtBase) / 10 ** loanDec) * loanPriceUsd;
  if (debtValue <= 0) return Number.POSITIVE_INFINITY;
  return (collateralValue * lltv) / debtValue;
}

/** The collateral USD price at which the health factor hits 1 (liquidation). Null when there is no position. */
export function liquidationPriceUsd(
  collateralBase: bigint, collateralDec: number, lltv: number,
  debtBase: bigint, loanDec: number, loanPriceUsd: number,
): number | null {
  if (collateralBase <= 0n || debtBase <= 0n || lltv <= 0) return null;
  const collateral = Number(collateralBase) / 10 ** collateralDec;
  const debtValue = (Number(debtBase) / 10 ** loanDec) * loanPriceUsd;
  return debtValue / (collateral * lltv);
}

// ---------------------------------------------------------------- oracle screen

/**
 * Is this oracle Chainlink-priced? Two shapes exist on Arbitrum:
 * (a) the oracle IS a Chainlink feed address itself (e.g. the WETH/USDC
 * market whose oracle is the ETH/USD feed 0x639F…), or (b) the oracle is a
 * Morpho ChainlinkOracle wrapper, which exposes BASE_FEED_1() returning a
 * nonzero feed address. Anything else (zero address, TWAP, exchange-rate
 * oracle) fails. Cached 1h per oracle address. This is a heuristic the
 * Warden review should confirm per market before prepares go live.
 */
const CHAINLINK_ORACLE_BASE_FEED_1 = '0xf50a4718' as Hex;

export async function isChainlinkOracle(actx: Ctx, oracle: Addr): Promise<boolean> {
  if (Object.values(CHAINLINK_FEEDS_ARBITRUM).some((f) => f.address.toLowerCase() === oracle.toLowerCase())) return true;
  return cached(actx, `morpho-oracle:${oracle.toLowerCase()}`, 3_600_000, async () => {
    try {
      const res = await actx.client.call({ to: oracle, data: CHAINLINK_ORACLE_BASE_FEED_1 });
      const data = res.data;
      if (!data || data === '0x') return false;
      return BigInt(data) !== 0n;
    } catch {
      return false;
    }
  });
}

/** Per-market screen for prepare tools. Reads are never screened. */
export function screenMorphoMarket(cfg: MorphoMarketConfig, chainlinkOracle: boolean): { ok: true } | { ok: false; reason: string } {
  if (marketAllowlist().has(cfg.marketId.toLowerCase())) return { ok: true };
  if (cfg.lltv <= 0n) {
    return { ok: false, reason: `The ${cfg.collateralSymbol}/${cfg.loanSymbol} market has LLTV 0 — it is not borrowable on Morpho right now.` };
  }
  if (cfg.oracle === '0x0000000000000000000000000000000000000000') {
    return { ok: false, reason: `The ${cfg.collateralSymbol}/${cfg.loanSymbol} market has no oracle (zero address). Morpho prepares need a priced market.` };
  }
  if (!chainlinkOracle) {
    return { ok: false, reason: `The ${cfg.collateralSymbol}/${cfg.loanSymbol} market is not priced by Chainlink (oracle ${cfg.oracle}). Morpho prepares only use Chainlink-priced markets by default; Jon can allowlist this market with MORPHO_MARKET_ALLOWLIST.` };
  }
  if (cfg.lltv > MORPHO_MAX_LLTV_WAD) {
    const pct = Number(cfg.lltv) / 1e16;
    return { ok: false, reason: `The ${cfg.collateralSymbol}/${cfg.loanSymbol} market lets a borrower take up to ${pct.toFixed(0)}% of the collateral value (LLTV), above the 62.5% limit for Morpho prepares. Jon can allowlist this market with MORPHO_MARKET_ALLOWLIST.` };
  }
  return { ok: true };
}

async function requireScreen(actx: Ctx, cfg: MorphoMarketConfig): Promise<void> {
  const chainlink = await isChainlinkOracle(actx, cfg.oracle);
  const s = screenMorphoMarket(cfg, chainlink);
  if (!s.ok) throw new ApiError(409, 'market_not_approved', s.reason, { marketId: cfg.marketId, oracle: cfg.oracle, lltv: cfg.lltv.toString() });
}

/** USD-value guard for prepare amounts: $25,000 cap per action, confirmLarge above $1,000. */
async function guardUsdAmount(actx: Ctx, token: Addr, amount: bigint, decimals: number, input: Record<string, unknown>, label: string): Promise<void> {
  if (amount <= 0n) throw new ApiError(400, 'invalid_params', `${label} must be above zero.`);
  const price = await tokenPrice(actx, token);
  if (price === null) {
    throw new ApiError(409, 'morpho_price_unavailable', `No USD price is available for ${token} right now, so the $${MORPHO_USD_MAX.toLocaleString('en-US')} per-action cap cannot be checked. Try again shortly.`);
  }
  const usd = (Number(amount) / 10 ** decimals) * price;
  if (usd > MORPHO_USD_MAX) {
    throw new ApiError(400, 'amount_too_large', `${label} is worth about $${usd.toLocaleString('en-US', { maximumFractionDigits: 0 })}, above the $${MORPHO_USD_MAX.toLocaleString('en-US')} cap for one prepared action. Split it into smaller actions.`);
  }
  if (usd > MORPHO_USD_CONFIRM && input.confirmLarge !== true) {
    throw new ApiError(400, 'confirm_large_required', `${label} is worth about $${usd.toLocaleString('en-US', { maximumFractionDigits: 0 })}. Ask the user to confirm the amount, then resend with "confirmLarge": true.`);
  }
}

function boolFlag(input: Record<string, unknown>, field: string): boolean {
  return input[field] === true || input[field] === 'true' || input[field] === '1';
}

function contractsExtra(addrs: Record<string, string>): Record<string, unknown> {
  return { contracts: addrs };
}

function marketView(cfg: MorphoMarketConfig): Record<string, unknown> {
  return {
    marketId: cfg.marketId,
    loanToken: cfg.loanToken, loanSymbol: cfg.loanSymbol, loanDecimals: cfg.loanDecimals,
    collateralToken: cfg.collateralToken, collateralSymbol: cfg.collateralSymbol, collateralDecimals: cfg.collateralDecimals,
    oracle: cfg.oracle, irm: cfg.irm,
    lltv: cfg.lltv.toString(), lltvPct: `${(Number(cfg.lltv) / 1e16).toFixed(1)}%`,
    listed: cfg.listed, creationBlock: cfg.creationBlock,
  };
}

// ---------------------------------------------------------------- resolve

/** Resolve a market by marketId, by "COLLATERAL/LOAN" pair, or by one token symbol. Prefers an exact marketId. */
export async function resolveMorphoMarket(ctx: Ctx, ref: unknown): Promise<MorphoMarketConfig> {
  const raw = String(ref ?? '').trim();
  if (!raw) throw new ApiError(400, 'invalid_params', 'market is required: a marketId (0x…), a "COLLATERAL/LOAN" pair such as WETH/USDC, or one token symbol.', { field: 'market' });
  if (/^0x[0-9a-fA-F]{64}$/.test(raw)) {
    try {
      return await fetchMarketConfig(ctx, raw);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'not_found') {
        // Unindexed but real: fall back to the on-chain params, which are
        // the truth about whether a market exists.
        const actx = ctxForChain(ctx, ARBITRUM);
        try {
          const params = await morphoMarketParamsOf(actx, raw);
          const base = {
            marketId: raw.toLowerCase(), loanToken: params[0], collateralToken: params[1],
            oracle: params[2], irm: params[3], lltv: params[4], listed: false, creationBlock: '',
          };
          return enrichConfig(ctx, base);
        } catch {
          throw new ApiError(404, 'not_found', `No Morpho market has marketId ${raw.slice(0, 18)}… on Arbitrum One.`);
        }
      }
      throw e;
    }
  }
  const rows = await fetchMarketRows(ctx, true);
  const configs = await Promise.all(rows.map(async (r) => enrichConfig(ctx, asConfigRow(r, true))));
  const q = raw.toLowerCase();
  const pair = q.split('/');
  let hits: MorphoMarketConfig[] = [];
  if (pair.length === 2) {
    // "WETH/USDC" names the market the way it is displayed everywhere:
    // WETH collateral, USDC loan.
    const [col, loan] = pair.map((s) => s.trim());
    hits = configs.filter((c) => c.collateralSymbol.toLowerCase() === col && c.loanSymbol.toLowerCase() === loan);
  } else {
    hits = configs.filter((c) => c.loanSymbol.toLowerCase() === q || c.collateralSymbol.toLowerCase() === q);
  }
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) {
    throw new ApiError(409, 'ambiguous_market', `More than one listed Morpho market matches "${raw}". Use the marketId.`, {
      matches: hits.slice(0, 8).map((m) => ({ marketId: m.marketId, loan: m.loanSymbol, collateral: m.collateralSymbol })),
    });
  }
  throw new ApiError(404, 'not_found', `No listed Morpho market matches "${raw}" on Arbitrum One. List them with polypad_morpho_markets.`);
}

// ---------------------------------------------------------------- Phase 1: read tools

export async function listMorphoMarkets(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const listedOnly = input.listedOnly === undefined ? true : boolFlag(input, 'listedOnly');
  const includeDead = input.includeDead === undefined ? false : boolFlag(input, 'includeDead');
  const loan = typeof input.loan === 'string' && input.loan !== '' ? input.loan.trim().toLowerCase() : undefined;
  const collateral = typeof input.collateral === 'string' && input.collateral !== '' ? input.collateral.trim().toLowerCase() : undefined;
  const maxLltv = typeof input.maxLltv === 'number' && Number.isFinite(input.maxLltv) ? input.maxLltv : undefined;
  const limit = optUint(input.limit, 'limit', 20, 1, 100);
  const [listedRows, allRows] = await Promise.all([fetchMarketRows(ctx, true), fetchMarketRows(ctx, false)]);
  const rows = listedOnly ? listedRows : allRows;
  let list = rows.map((r) => asConfigRow(r, listedOnly ? true : listedRows.some((lr) => lr.market_id === r.market_id)));
  // Dead markets (LLTV 0, or the zero address as collateral) are real rows
  // in Morpho's index but nothing can borrow in them; 16 of the 271 are
  // dead. They are excluded by default and counted, not silently dropped.
  const isDead = (c: { lltv: bigint; collateralToken: Addr }) =>
    c.lltv <= 0n || c.collateralToken === '0x0000000000000000000000000000000000000000';
  const deadExcluded = list.filter(isDead).length;
  if (!includeDead) list = list.filter((c) => !isDead(c));
  const loanIsAddress = loan !== undefined && loan.startsWith('0x');
  const collateralIsAddress = collateral !== undefined && collateral.startsWith('0x');
  // Address filters apply before enrichment; symbol filters after (they
  // need the token metadata). A symbol must not pre-filter the list away.
  if (loanIsAddress) list = list.filter((c) => c.loanToken.toLowerCase() === loan);
  if (collateralIsAddress) list = list.filter((c) => c.collateralToken.toLowerCase() === collateral);
  if (maxLltv !== undefined) list = list.filter((c) => Number(c.lltv) / 1e18 <= maxLltv);
  // Symbol filters need metadata; enrich the filtered set (bounded by the
  // page size below, so this stays a handful of token lookups).
  const enriched = await Promise.all(list.map((c) => enrichConfig(ctx, c)));
  let shown = enriched;
  if (loan && !loanIsAddress) shown = shown.filter((c) => c.loanSymbol.toLowerCase() === loan);
  if (collateral && !collateralIsAddress) shown = shown.filter((c) => c.collateralSymbol.toLowerCase() === collateral);
  const page = shown.slice(0, limit);
  return {
    ok: true,
    chain: 'arbitrum',
    chainId: ARBITRUM_CHAIN_ID,
    source: 'Morpho Read API (api.morpho.org/v0/blue/markets), cached 60s. Market configuration only — totals and rates come from the Morpho Blue contract, per market.',
    indexedTotal: allRows.length,
    listedTotal: listedRows.length,
    listedOnly,
    deadExcluded,
    includeDead,
    showing: page.length,
    markets: page.map(marketView),
    reading: 'Morpho Blue is the lending primitive; there is no curator on Arbitrum. 271 is every market Morpho indexes on Arbitrum One; 30 are in Morpho\u2019s public listed registry. LLTV is the most a borrower can take against the collateral.',
  };
}

export async function getMorphoMarket(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const cfg = await resolveMorphoMarket(ctx, input.market ?? input.marketId);
  const actx = ctxForChain(ctx, ARBITRUM);
  const [params, state] = await Promise.all([
    morphoMarketParamsOf(actx, cfg.marketId).catch(() => null),
    morphoMarketStateOf(actx, cfg.marketId).catch(() => null),
  ]);
  const paramsMatch = params !== null
    && params[0].toLowerCase() === cfg.loanToken.toLowerCase()
    && params[1].toLowerCase() === cfg.collateralToken.toLowerCase()
    && params[2].toLowerCase() === cfg.oracle.toLowerCase()
    && params[3].toLowerCase() === cfg.irm.toLowerCase()
    && params[4] === cfg.lltv;
  const [collateralPrice, loanPrice] = await Promise.all([tokenPrice(ctx, cfg.collateralToken), tokenPrice(ctx, cfg.loanToken)]);
  const chainlink = await isChainlinkOracle(actx, cfg.oracle);
  const screen = screenMorphoMarket(cfg, chainlink);
  const totalSupplyUsd = state !== null && loanPrice !== null ? (Number(state.totalSupplyAssets) / 10 ** cfg.loanDecimals) * loanPrice : null;
  const totalBorrowUsd = state !== null && loanPrice !== null ? (Number(state.totalBorrowAssets) / 10 ** cfg.loanDecimals) * loanPrice : null;
  return {
    ok: true,
    chain: 'arbitrum',
    chainId: ARBITRUM_CHAIN_ID,
    market: marketView(cfg),
    onchain: state
      ? {
          paramsMatch,
          totalSupplyAssets: state.totalSupplyAssets.toString(),
          totalSupplyShares: state.totalSupplyShares.toString(),
          totalBorrowAssets: state.totalBorrowAssets.toString(),
          totalBorrowShares: state.totalBorrowShares.toString(),
          lastUpdate: Number(state.lastUpdate),
          fee: state.fee.toString(),
          totalSupplyUsd,
          totalBorrowUsd,
          utilization: state.totalSupplyAssets > 0n ? Number(state.totalBorrowAssets) / Number(state.totalSupplyAssets) : 0,
          note: 'Totals are as of the market\u2019s last interaction; interest accrues lazily.',
        }
      : null,
    prices: { collateralUsd: collateralPrice, loanUsd: loanPrice, source: 'Morpho token-price endpoint (DefiLlama provider), cached 60s' },
    oracleChainlink: chainlink,
    prepareScreen: screen.ok
      ? { approved: true, note: 'This market passes the prepare screen (Chainlink-priced, LLTV within the limit).' }
      : { approved: false, reason: screen.reason },
    reading: 'A reading, not a promise. Borrowing against a position can lose the collateral if the price falls. Morpho Blue on Arbitrum is plain Morpho — not Longbow, which does not exist on Arbitrum.',
  };
}

export async function getMorphoPosition(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const cfg = await resolveMorphoMarket(ctx, input.market ?? input.marketId);
  const user = reqAddress(input, 'address');
  const actx = ctxForChain(ctx, ARBITRUM);
  const [pos, state] = await Promise.all([morphoPositionOf(actx, cfg.marketId, user), morphoMarketStateOf(actx, cfg.marketId)]);
  const [collateralPrice, loanPrice] = await Promise.all([tokenPrice(ctx, cfg.collateralToken), tokenPrice(ctx, cfg.loanToken)]);
  const suppliedAssets = toAssetsDown(pos.supplyShares, state.totalSupplyAssets, state.totalSupplyShares);
  const borrowedAssets = toAssetsDown(pos.borrowShares, state.totalBorrowAssets, state.totalBorrowShares);
  const hf = collateralPrice !== null && loanPrice !== null
    ? healthFactorUsd(pos.collateral, cfg.collateralDecimals, collateralPrice, Number(cfg.lltv) / 1e18, borrowedAssets, cfg.loanDecimals, loanPrice)
    : null;
  const liq = collateralPrice !== null && loanPrice !== null
    ? liquidationPriceUsd(pos.collateral, cfg.collateralDecimals, Number(cfg.lltv) / 1e18, borrowedAssets, cfg.loanDecimals, loanPrice)
    : null;
  const collateralValue = collateralPrice !== null ? (Number(pos.collateral) / 10 ** cfg.collateralDecimals) * collateralPrice : null;
  const debtValue = loanPrice !== null ? (Number(borrowedAssets) / 10 ** cfg.loanDecimals) * loanPrice : null;
  return {
    ok: true,
    chain: 'arbitrum',
    chainId: ARBITRUM_CHAIN_ID,
    market: marketView(cfg),
    address: user,
    position: {
      collateral: pos.collateral.toString(),
      collateralDisplay: `${unitsDisplay(pos.collateral, cfg.collateralDecimals)} ${cfg.collateralSymbol}`,
      collateralValueUsd: collateralValue,
      supplyShares: pos.supplyShares.toString(),
      suppliedAssets: suppliedAssets.toString(),
      suppliedAssetsDisplay: `${unitsDisplay(suppliedAssets, cfg.loanDecimals)} ${cfg.loanSymbol}`,
      borrowShares: pos.borrowShares.toString(),
      borrowedAssets: borrowedAssets.toString(),
      borrowedAssetsDisplay: `${unitsDisplay(borrowedAssets, cfg.loanDecimals)} ${cfg.loanSymbol}`,
      debtValueUsd: debtValue,
      healthFactor: hf !== null && Number.isFinite(hf) ? Number(hf.toFixed(4)) : null,
      healthFactorDisplay: hf === null ? 'no price' : fmtHf(hf),
      liquidationPrice: liq,
      liquidationPriceDisplay: liq === null ? null : `$${liq.toLocaleString('en-US', { maximumFractionDigits: 2 })} per ${cfg.collateralSymbol}`,
      atRisk: hf !== null && Number.isFinite(hf) && hf < MORPHO_HF_FLOOR,
    },
    prices: { collateralUsd: collateralPrice, loanUsd: loanPrice, source: 'Morpho token-price endpoint (DefiLlama provider), cached 60s' },
    note: 'Health factor and liquidation price use Morpho\u2019s token prices and Morpho\u2019s stored totals, which are stale since the market\u2019s last interaction. Below 1.15 the position is close to liquidation; at 1.0 it can be liquidated.',
  };
}

// ---------------------------------------------------------------- Phase 2: prepare tools (flag-gated)

const MORPHO_RISKS = [
  'Morpho Blue is formally verified and heavily audited — but there is no curator on Arbitrum: nobody vets these markets, and a market can be mispriced, thin, or abandoned.',
  'Borrowing can lose the collateral: if the collateral price falls far enough, the position can be liquidated.',
  'Prices and health factors here are readings, not promises. They can move between this reading and signing.',
];

async function tokenBalance(actx: Ctx, token: Addr, user: Addr): Promise<bigint> {
  return (await actx.client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [user] })) as bigint;
}

function approveStep(token: Addr, spender: Addr, amount: bigint, description: string, simulate: boolean): StepInput {
  return {
    kind: 'approve',
    description,
    to: token,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] }),
    value: 0n,
    simulate,
  };
}

async function prepareCtx(ctx: Ctx, cfg: MorphoMarketConfig): Promise<{ actx: Ctx; params: MorphoMarketParams }> {
  const actx = ctxForChain(ctx, ARBITRUM);
  const params = await morphoMarketParamsOf(actx, cfg.marketId);
  return { actx, params };
}

async function marketPrices(actx: Ctx, cfg: MorphoMarketConfig): Promise<{ collateralPrice: number; loanPrice: number }> {
  const [collateralPrice, loanPrice] = await Promise.all([tokenPrice(actx, cfg.collateralToken), tokenPrice(actx, cfg.loanToken)]);
  if (collateralPrice === null || loanPrice === null) {
    throw new ApiError(409, 'morpho_price_unavailable', `No USD price is available for ${collateralPrice === null ? cfg.collateralSymbol : cfg.loanSymbol} right now, so the health factor cannot be checked. Try again shortly.`);
  }
  return { collateralPrice, loanPrice };
}

export async function prepareMorphoSupply(ctx: Ctx, rawInput: unknown, meta: Meta): Promise<Record<string, unknown>> {
  const input = bodyGuard(rawInput, { allowHex64Fields: ['market', 'marketId'] });
  const from = reqAddress(input, 'from');
  assertNotFeeWallet(from);
  const cfg = await resolveMorphoMarket(ctx, input.market ?? input.marketId);
  await requireScreen(ctxForChain(ctx, ARBITRUM), cfg);
  const { actx, params } = await prepareCtx(ctx, cfg);
  const amount = parseTokenAmount(input, cfg.loanDecimals, 'amount', 'amountBase', 'amount');
  await guardUsdAmount(actx, cfg.loanToken, amount, cfg.loanDecimals, input, 'amount');
  const bal = await tokenBalance(actx, cfg.loanToken, from);
  if (bal < amount) {
    throw new ApiError(409, 'insufficient_balance', `The wallet holds ${unitsDisplay(bal, cfg.loanDecimals)} ${cfg.loanSymbol}, less than the ${unitsDisplay(amount, cfg.loanDecimals)} ${cfg.loanSymbol} requested.`, { balance: bal.toString() });
  }
  const steps: StepInput[] = [
    approveStep(cfg.loanToken, MORPHO_ARB, amount, `Approve Morpho to take exactly this much ${cfg.loanSymbol}.`, true),
    {
      kind: 'supply',
      description: `Supply ${unitsDisplay(amount, cfg.loanDecimals)} ${cfg.loanSymbol} to the ${cfg.collateralSymbol}/${cfg.loanSymbol} market. Send after the approval is confirmed.`,
      to: MORPHO_ARB,
      data: encodeFunctionData({ abi: morphoAbi, functionName: 'supply', args: [params, amount, 0n, from, '0x'] }),
      value: 0n,
      simulate: false,
    },
  ];
  const headline = `Supply ${unitsDisplay(amount, cfg.loanDecimals)} ${cfg.loanSymbol} to the Morpho ${cfg.collateralSymbol}/${cfg.loanSymbol} market on Arbitrum`;
  const lines = [
    `Market: ${cfg.collateralSymbol}/${cfg.loanSymbol} on Arbitrum One — LLTV ${(Number(cfg.lltv) / 1e16).toFixed(1)}%, oracle ${cfg.oracle.slice(0, 10)}…`,
    `You supply: ${unitsDisplay(amount, cfg.loanDecimals)} ${cfg.loanSymbol} (lending it out; you get Morpho supply shares)`,
    'This takes 2 wallet confirmations: approve, then supply.',
    'There is no curator on Arbitrum: nobody vets this market. Supply is a reading of the market as it stands now.',
  ];
  return finishPrepared(actx, {
    action: 'morpho-supply',
    signParams: { mid: cfg.marketId, amt: amount.toString(), ch: 'arbitrum' },
    from,
    steps,
    meta,
    chainId: ARBITRUM_CHAIN_ID,
    allowTargets: [MORPHO_ARB, cfg.loanToken],
    returnUrl: validReturnUrl(input.returnUrl),
    summary: { headline, lines, youPay: `${unitsDisplay(amount, cfg.loanDecimals)} ${cfg.loanSymbol}`, risks: MORPHO_RISKS },
    attribute: false,
    extra: {
      ...contractsExtra({ morpho: MORPHO_ARB, loanToken: cfg.loanToken }),
      market: marketView(cfg),
      amount: amount.toString(),
    },
  });
}

export async function prepareMorphoBorrow(ctx: Ctx, rawInput: unknown, meta: Meta): Promise<Record<string, unknown>> {
  const input = bodyGuard(rawInput, { allowHex64Fields: ['market', 'marketId'] });
  const from = reqAddress(input, 'from');
  assertNotFeeWallet(from);
  const cfg = await resolveMorphoMarket(ctx, input.market ?? input.marketId);
  await requireScreen(ctxForChain(ctx, ARBITRUM), cfg);
  const { actx, params } = await prepareCtx(ctx, cfg);
  const borrowAmount = parseTokenAmount(input, cfg.loanDecimals, 'amount', 'amountBase', 'borrow amount');
  await guardUsdAmount(actx, cfg.loanToken, borrowAmount, cfg.loanDecimals, input, 'borrow amount');
  const [pos, state] = await Promise.all([morphoPositionOf(actx, cfg.marketId, from), morphoMarketStateOf(actx, cfg.marketId)]);
  const existingDebt = toAssetsDown(pos.borrowShares, state.totalBorrowAssets, state.totalBorrowShares);
  let newCollateral = 0n;
  const hasCollateralInput = (input.collateralAmount !== undefined && input.collateralAmount !== '') || (input.collateralAmountBase !== undefined && input.collateralAmountBase !== '');
  if (hasCollateralInput) {
    newCollateral = parseTokenAmount(input, cfg.collateralDecimals, 'collateralAmount', 'collateralAmountBase', 'collateral');
    await guardUsdAmount(actx, cfg.collateralToken, newCollateral, cfg.collateralDecimals, input, 'collateral amount');
    const cbal = await tokenBalance(actx, cfg.collateralToken, from);
    if (cbal < newCollateral) {
      throw new ApiError(409, 'insufficient_balance', `The wallet holds ${unitsDisplay(cbal, cfg.collateralDecimals)} ${cfg.collateralSymbol}, less than the ${unitsDisplay(newCollateral, cfg.collateralDecimals)} ${cfg.collateralSymbol} requested.`, { balance: cbal.toString() });
    }
  }
  const totalCollateral = pos.collateral + newCollateral;
  if (totalCollateral <= 0n) {
    throw new ApiError(409, 'no_collateral', `The wallet has no ${cfg.collateralSymbol} collateral in the ${cfg.collateralSymbol}/${cfg.loanSymbol} market. Supply collateral first (polypad_prepare_morpho_add_collateral), or pass collateralAmount to supply it in this same action.`);
  }
  const available = state.totalSupplyAssets - state.totalBorrowAssets;
  if (available > 0n && borrowAmount > available) {
    throw new ApiError(409, 'market_illiquid', `The ${cfg.collateralSymbol}/${cfg.loanSymbol} market only has about ${unitsDisplay(available, cfg.loanDecimals)} ${cfg.loanSymbol} available to borrow right now.`);
  }
  const { collateralPrice, loanPrice } = await marketPrices(actx, cfg);
  const lltv = Number(cfg.lltv) / 1e18;
  const newDebt = existingDebt + borrowAmount;
  const hf = healthFactorUsd(totalCollateral, cfg.collateralDecimals, collateralPrice, lltv, newDebt, cfg.loanDecimals, loanPrice);
  if (hf < MORPHO_HF_FLOOR) {
    throw new ApiError(409, 'health_factor_too_low', `Borrowing ${unitsDisplay(borrowAmount, cfg.loanDecimals)} ${cfg.loanSymbol} would leave the health factor at ${hf.toFixed(2)}, below the ${MORPHO_HF_FLOOR} floor. Add more collateral or borrow less.`, { healthFactor: Number(hf.toFixed(4)) });
  }
  const liq = liquidationPriceUsd(totalCollateral, cfg.collateralDecimals, lltv, newDebt, cfg.loanDecimals, loanPrice);
  const steps: StepInput[] = [];
  if (newCollateral > 0n) {
    steps.push(approveStep(cfg.collateralToken, MORPHO_ARB, newCollateral, `Approve Morpho to take exactly this much ${cfg.collateralSymbol} as collateral.`, true));
    steps.push({
      kind: 'supply_collateral',
      description: `Post ${unitsDisplay(newCollateral, cfg.collateralDecimals)} ${cfg.collateralSymbol} as collateral. Send after the approval is confirmed.`,
      to: MORPHO_ARB,
      data: encodeFunctionData({ abi: morphoAbi, functionName: 'supplyCollateral', args: [params, newCollateral, from, '0x'] }),
      value: 0n,
      simulate: false,
    });
  }
  steps.push({
    kind: 'borrow',
    description: `Borrow ${unitsDisplay(borrowAmount, cfg.loanDecimals)} ${cfg.loanSymbol} against the ${cfg.collateralSymbol} collateral.`,
    to: MORPHO_ARB,
    data: encodeFunctionData({ abi: morphoAbi, functionName: 'borrow', args: [params, borrowAmount, 0n, from, from] }),
    value: 0n,
    simulate: steps.length === 0,
  });
  const headline = `Borrow ${unitsDisplay(borrowAmount, cfg.loanDecimals)} ${cfg.loanSymbol} against ${cfg.collateralSymbol} on Arbitrum`;
  const lines = [
    `Market: ${cfg.collateralSymbol}/${cfg.loanSymbol} on Arbitrum One — LLTV ${(Number(cfg.lltv) / 1e16).toFixed(1)}%`,
    newCollateral > 0n ? `Collateral posted: ${unitsDisplay(newCollateral, cfg.collateralDecimals)} ${cfg.collateralSymbol} (total ${unitsDisplay(totalCollateral, cfg.collateralDecimals)} ${cfg.collateralSymbol})` : `Collateral: ${unitsDisplay(totalCollateral, cfg.collateralDecimals)} ${cfg.collateralSymbol} already posted`,
    `You borrow: ${unitsDisplay(borrowAmount, cfg.loanDecimals)} ${cfg.loanSymbol}, sent to your wallet`,
    `Health factor after: ${fmtHf(hf)} (floor ${MORPHO_HF_FLOOR})`,
    liq !== null ? `Liquidation price: $${liq.toLocaleString('en-US', { maximumFractionDigits: 2 })} per ${cfg.collateralSymbol} — below that, the position can be liquidated` : 'No liquidation price: no debt after this action.',
    steps.length > 1 ? `This takes ${steps.length} wallet confirmations: ${steps.map((s) => s.kind).join(', then ')}.` : 'This takes 1 wallet confirmation.',
  ];
  return finishPrepared(actx, {
    action: 'morpho-borrow',
    signParams: { mid: cfg.marketId, amt: borrowAmount.toString(), col: newCollateral > 0n ? newCollateral.toString() : undefined, ch: 'arbitrum' },
    from,
    steps,
    meta,
    chainId: ARBITRUM_CHAIN_ID,
    allowTargets: [MORPHO_ARB, cfg.collateralToken, cfg.loanToken],
    returnUrl: validReturnUrl(input.returnUrl),
    summary: { headline, lines, youReceiveAtLeast: `${unitsDisplay(borrowAmount, cfg.loanDecimals)} ${cfg.loanSymbol}`, risks: MORPHO_RISKS },
    attribute: false,
    extra: {
      ...contractsExtra({ morpho: MORPHO_ARB, collateralToken: cfg.collateralToken, loanToken: cfg.loanToken }),
      market: marketView(cfg),
      borrowAmount: borrowAmount.toString(),
      newCollateral: newCollateral.toString(),
      healthFactor: Number(hf.toFixed(4)),
      liquidationPrice: liq,
    },
  });
}

export async function prepareMorphoRepay(ctx: Ctx, rawInput: unknown, meta: Meta): Promise<Record<string, unknown>> {
  const input = bodyGuard(rawInput, { allowHex64Fields: ['market', 'marketId'] });
  const from = reqAddress(input, 'from');
  assertNotFeeWallet(from);
  const cfg = await resolveMorphoMarket(ctx, input.market ?? input.marketId);
  await requireScreen(ctxForChain(ctx, ARBITRUM), cfg);
  const { actx, params } = await prepareCtx(ctx, cfg);
  const [pos, state] = await Promise.all([morphoPositionOf(actx, cfg.marketId, from), morphoMarketStateOf(actx, cfg.marketId)]);
  if (pos.borrowShares <= 0n) throw new ApiError(409, 'no_debt', `The wallet has no debt in the ${cfg.collateralSymbol}/${cfg.loanSymbol} market. Nothing to repay.`);
  const borrowedAssets = toAssetsDown(pos.borrowShares, state.totalBorrowAssets, state.totalBorrowShares);
  const all = boolFlag(input, 'all');
  let repayAssets: bigint;
  let repayShares: bigint;
  if (all) {
    repayShares = pos.borrowShares;
    repayAssets = borrowedAssets;
  } else {
    repayAssets = parseTokenAmount(input, cfg.loanDecimals, 'amount', 'amountBase', 'repay amount');
    await guardUsdAmount(actx, cfg.loanToken, repayAssets, cfg.loanDecimals, input, 'repay amount');
    if (repayAssets > borrowedAssets) {
      throw new ApiError(409, 'repay_exceeds_debt', `The wallet owes ${unitsDisplay(borrowedAssets, cfg.loanDecimals)} ${cfg.loanSymbol} in the ${cfg.collateralSymbol}/${cfg.loanSymbol} market, less than the ${unitsDisplay(repayAssets, cfg.loanDecimals)} ${cfg.loanSymbol} requested. Pass all: true to repay everything.`, { debt: borrowedAssets.toString() });
    }
    repayShares = 0n;
  }
  const approvalAmount = all ? repayAssets + repayAssets / 200n + 1n : repayAssets;
  const bal = await tokenBalance(actx, cfg.loanToken, from);
  if (bal < approvalAmount) {
    throw new ApiError(409, 'insufficient_balance', `The wallet holds ${unitsDisplay(bal, cfg.loanDecimals)} ${cfg.loanSymbol}, less than the ${unitsDisplay(approvalAmount, cfg.loanDecimals)} ${cfg.loanSymbol} needed to repay.`, { balance: bal.toString() });
  }
  const { collateralPrice, loanPrice } = await marketPrices(actx, cfg);
  const remainingDebt = all ? 0n : borrowedAssets - repayAssets;
  const hfAfter = healthFactorUsd(pos.collateral, cfg.collateralDecimals, collateralPrice, Number(cfg.lltv) / 1e18, remainingDebt, cfg.loanDecimals, loanPrice);
  const liqAfter = liquidationPriceUsd(pos.collateral, cfg.collateralDecimals, Number(cfg.lltv) / 1e18, remainingDebt, cfg.loanDecimals, loanPrice);
  const steps: StepInput[] = [
    approveStep(cfg.loanToken, MORPHO_ARB, approvalAmount, `Approve Morpho to take ${unitsDisplay(approvalAmount, cfg.loanDecimals)} ${cfg.loanSymbol} for the repayment.`, true),
    {
      kind: 'repay',
      description: all ? 'Repay the whole debt. Send after the approval is confirmed.' : `Repay ${unitsDisplay(repayAssets, cfg.loanDecimals)} ${cfg.loanSymbol}. Send after the approval is confirmed.`,
      to: MORPHO_ARB,
      data: encodeFunctionData({ abi: morphoAbi, functionName: 'repay', args: [params, all ? 0n : repayAssets, repayShares, from, '0x'] }),
      value: 0n,
      simulate: false,
    },
  ];
  const headline = all ? `Repay all ${unitsDisplay(borrowedAssets, cfg.loanDecimals)} ${cfg.loanSymbol} of debt in the ${cfg.collateralSymbol}/${cfg.loanSymbol} market` : `Repay ${unitsDisplay(repayAssets, cfg.loanDecimals)} ${cfg.loanSymbol} in the ${cfg.collateralSymbol}/${cfg.loanSymbol} market`;
  const lines = [
    `Market: ${cfg.collateralSymbol}/${cfg.loanSymbol} on Arbitrum One`,
    all ? 'You repay the whole debt (by burning the borrow shares, so interest since this reading is covered).' : `You repay: ${unitsDisplay(repayAssets, cfg.loanDecimals)} ${cfg.loanSymbol}`,
    `Debt left after: ${unitsDisplay(remainingDebt, cfg.loanDecimals)} ${cfg.loanSymbol}`,
    `Health factor after: ${fmtHf(hfAfter)}`,
    liqAfter !== null ? `Liquidation price after: $${liqAfter.toLocaleString('en-US', { maximumFractionDigits: 2 })} per ${cfg.collateralSymbol}` : 'No liquidation price: no debt left.',
    'This takes 2 wallet confirmations: approve, then repay.',
  ];
  return finishPrepared(actx, {
    action: 'morpho-repay',
    signParams: { mid: cfg.marketId, amt: all ? undefined : repayAssets.toString(), all: all ? '1' : undefined, ch: 'arbitrum' },
    from,
    steps,
    meta,
    chainId: ARBITRUM_CHAIN_ID,
    allowTargets: [MORPHO_ARB, cfg.loanToken],
    returnUrl: validReturnUrl(input.returnUrl),
    summary: { headline, lines, youPay: `${unitsDisplay(approvalAmount, cfg.loanDecimals)} ${cfg.loanSymbol}`, risks: MORPHO_RISKS },
    attribute: false,
    extra: {
      ...contractsExtra({ morpho: MORPHO_ARB, loanToken: cfg.loanToken }),
      market: marketView(cfg),
      repayAmount: repayAssets.toString(),
      repayAll: all,
      remainingDebt: remainingDebt.toString(),
      healthFactor: Number(hfAfter.toFixed(4)),
    },
  });
}

export async function prepareMorphoAddCollateral(ctx: Ctx, rawInput: unknown, meta: Meta): Promise<Record<string, unknown>> {
  const input = bodyGuard(rawInput, { allowHex64Fields: ['market', 'marketId'] });
  const from = reqAddress(input, 'from');
  assertNotFeeWallet(from);
  const cfg = await resolveMorphoMarket(ctx, input.market ?? input.marketId);
  await requireScreen(ctxForChain(ctx, ARBITRUM), cfg);
  const { actx, params } = await prepareCtx(ctx, cfg);
  const amount = parseTokenAmount(input, cfg.collateralDecimals, 'amount', 'amountBase', 'collateral');
  await guardUsdAmount(actx, cfg.collateralToken, amount, cfg.collateralDecimals, input, 'amount');
  const bal = await tokenBalance(actx, cfg.collateralToken, from);
  if (bal < amount) {
    throw new ApiError(409, 'insufficient_balance', `The wallet holds ${unitsDisplay(bal, cfg.collateralDecimals)} ${cfg.collateralSymbol}, less than the ${unitsDisplay(amount, cfg.collateralDecimals)} ${cfg.collateralSymbol} requested.`, { balance: bal.toString() });
  }
  const [pos, state] = await Promise.all([morphoPositionOf(actx, cfg.marketId, from), morphoMarketStateOf(actx, cfg.marketId)]);
  const debt = toAssetsDown(pos.borrowShares, state.totalBorrowAssets, state.totalBorrowShares);
  const totalCollateral = pos.collateral + amount;
  const { collateralPrice, loanPrice } = await marketPrices(actx, cfg);
  const hf = healthFactorUsd(totalCollateral, cfg.collateralDecimals, collateralPrice, Number(cfg.lltv) / 1e18, debt, cfg.loanDecimals, loanPrice);
  const liq = liquidationPriceUsd(totalCollateral, cfg.collateralDecimals, Number(cfg.lltv) / 1e18, debt, cfg.loanDecimals, loanPrice);
  const steps: StepInput[] = [
    approveStep(cfg.collateralToken, MORPHO_ARB, amount, `Approve Morpho to take exactly this much ${cfg.collateralSymbol} as collateral.`, true),
    {
      kind: 'supply_collateral',
      description: `Post ${unitsDisplay(amount, cfg.collateralDecimals)} ${cfg.collateralSymbol} as collateral. Send after the approval is confirmed.`,
      to: MORPHO_ARB,
      data: encodeFunctionData({ abi: morphoAbi, functionName: 'supplyCollateral', args: [params, amount, from, '0x'] }),
      value: 0n,
      simulate: false,
    },
  ];
  const headline = `Add ${unitsDisplay(amount, cfg.collateralDecimals)} ${cfg.collateralSymbol} as collateral in the ${cfg.collateralSymbol}/${cfg.loanSymbol} market`;
  const lines = [
    `Market: ${cfg.collateralSymbol}/${cfg.loanSymbol} on Arbitrum One`,
    `Collateral after: ${unitsDisplay(totalCollateral, cfg.collateralDecimals)} ${cfg.collateralSymbol}`,
    `Debt: ${unitsDisplay(debt, cfg.loanDecimals)} ${cfg.loanSymbol}`,
    `Health factor after: ${fmtHf(hf)}`,
    liq !== null ? `Liquidation price after: $${liq.toLocaleString('en-US', { maximumFractionDigits: 2 })} per ${cfg.collateralSymbol}` : 'No liquidation price: no debt.',
    'This takes 2 wallet confirmations: approve, then post collateral.',
  ];
  return finishPrepared(actx, {
    action: 'morpho-add-collateral',
    signParams: { mid: cfg.marketId, amt: amount.toString(), ch: 'arbitrum' },
    from,
    steps,
    meta,
    chainId: ARBITRUM_CHAIN_ID,
    allowTargets: [MORPHO_ARB, cfg.collateralToken],
    returnUrl: validReturnUrl(input.returnUrl),
    summary: { headline, lines, youPay: `${unitsDisplay(amount, cfg.collateralDecimals)} ${cfg.collateralSymbol}`, risks: MORPHO_RISKS },
    attribute: false,
    extra: {
      ...contractsExtra({ morpho: MORPHO_ARB, collateralToken: cfg.collateralToken }),
      market: marketView(cfg),
      amount: amount.toString(),
      healthFactor: Number(hf.toFixed(4)),
    },
  });
}

export async function prepareMorphoWithdrawCollateral(ctx: Ctx, rawInput: unknown, meta: Meta): Promise<Record<string, unknown>> {
  const input = bodyGuard(rawInput, { allowHex64Fields: ['market', 'marketId'] });
  const from = reqAddress(input, 'from');
  assertNotFeeWallet(from);
  const cfg = await resolveMorphoMarket(ctx, input.market ?? input.marketId);
  await requireScreen(ctxForChain(ctx, ARBITRUM), cfg);
  const { actx, params } = await prepareCtx(ctx, cfg);
  const [pos, state] = await Promise.all([morphoPositionOf(actx, cfg.marketId, from), morphoMarketStateOf(actx, cfg.marketId)]);
  if (pos.collateral <= 0n) throw new ApiError(409, 'no_collateral', `The wallet has no ${cfg.collateralSymbol} collateral in the ${cfg.collateralSymbol}/${cfg.loanSymbol} market. Nothing to withdraw.`);
  const all = boolFlag(input, 'all');
  const amount = all ? pos.collateral : parseTokenAmount(input, cfg.collateralDecimals, 'amount', 'amountBase', 'collateral');
  if (amount <= 0n) throw new ApiError(400, 'invalid_params', 'amount must be above zero.', { field: 'amount' });
  if (amount > pos.collateral) {
    throw new ApiError(409, 'withdraw_exceeds_collateral', `The wallet has ${unitsDisplay(pos.collateral, cfg.collateralDecimals)} ${cfg.collateralSymbol} posted, less than the ${unitsDisplay(amount, cfg.collateralDecimals)} ${cfg.collateralSymbol} requested. Pass all: true to withdraw everything.`, { collateral: pos.collateral.toString() });
  }
  const debt = toAssetsDown(pos.borrowShares, state.totalBorrowAssets, state.totalBorrowShares);
  const remainingCollateral = pos.collateral - amount;
  const { collateralPrice, loanPrice } = await marketPrices(actx, cfg);
  const hf = healthFactorUsd(remainingCollateral, cfg.collateralDecimals, collateralPrice, Number(cfg.lltv) / 1e18, debt, cfg.loanDecimals, loanPrice);
  if (debt > 0n && hf < MORPHO_HF_FLOOR) {
    throw new ApiError(409, 'health_factor_too_low', `Withdrawing ${unitsDisplay(amount, cfg.collateralDecimals)} ${cfg.collateralSymbol} would leave the health factor at ${hf.toFixed(2)}, below the ${MORPHO_HF_FLOOR} floor. Withdraw less, or repay some debt first.`, { healthFactor: Number(hf.toFixed(4)) });
  }
  const liq = liquidationPriceUsd(remainingCollateral, cfg.collateralDecimals, Number(cfg.lltv) / 1e18, debt, cfg.loanDecimals, loanPrice);
  const steps: StepInput[] = [
    {
      kind: 'withdraw_collateral',
      description: all ? `Withdraw all ${unitsDisplay(amount, cfg.collateralDecimals)} ${cfg.collateralSymbol} of collateral.` : `Withdraw ${unitsDisplay(amount, cfg.collateralDecimals)} ${cfg.collateralSymbol} of collateral.`,
      to: MORPHO_ARB,
      data: encodeFunctionData({ abi: morphoAbi, functionName: 'withdrawCollateral', args: [params, amount, from, from] }),
      value: 0n,
      simulate: true,
    },
  ];
  const headline = all ? `Withdraw all ${unitsDisplay(amount, cfg.collateralDecimals)} ${cfg.collateralSymbol} of collateral from the ${cfg.collateralSymbol}/${cfg.loanSymbol} market` : `Withdraw ${unitsDisplay(amount, cfg.collateralDecimals)} ${cfg.collateralSymbol} of collateral from the ${cfg.collateralSymbol}/${cfg.loanSymbol} market`;
  const lines = [
    `Market: ${cfg.collateralSymbol}/${cfg.loanSymbol} on Arbitrum One`,
    `Collateral left after: ${unitsDisplay(remainingCollateral, cfg.collateralDecimals)} ${cfg.collateralSymbol}`,
    `Debt: ${unitsDisplay(debt, cfg.loanDecimals)} ${cfg.loanSymbol}`,
    `Health factor after: ${fmtHf(hf)}`,
    liq !== null ? `Liquidation price after: $${liq.toLocaleString('en-US', { maximumFractionDigits: 2 })} per ${cfg.collateralSymbol}` : 'No liquidation price: no debt left.',
    'This takes 1 wallet confirmation.',
  ];
  return finishPrepared(actx, {
    action: 'morpho-withdraw-collateral',
    signParams: { mid: cfg.marketId, amt: all ? undefined : amount.toString(), all: all ? '1' : undefined, ch: 'arbitrum' },
    from,
    steps,
    meta,
    chainId: ARBITRUM_CHAIN_ID,
    allowTargets: [MORPHO_ARB, cfg.collateralToken],
    returnUrl: validReturnUrl(input.returnUrl),
    summary: { headline, lines, youReceiveAtLeast: `${unitsDisplay(amount, cfg.collateralDecimals)} ${cfg.collateralSymbol}`, risks: MORPHO_RISKS },
    attribute: false,
    extra: {
      ...contractsExtra({ morpho: MORPHO_ARB, collateralToken: cfg.collateralToken }),
      market: marketView(cfg),
      amount: amount.toString(),
      healthFactor: Number(hf.toFixed(4)),
    },
  });
}

export async function prepareMorphoClose(ctx: Ctx, rawInput: unknown, meta: Meta): Promise<Record<string, unknown>> {
  const input = bodyGuard(rawInput, { allowHex64Fields: ['market', 'marketId'] });
  const from = reqAddress(input, 'from');
  assertNotFeeWallet(from);
  const cfg = await resolveMorphoMarket(ctx, input.market ?? input.marketId);
  await requireScreen(ctxForChain(ctx, ARBITRUM), cfg);
  const { actx, params } = await prepareCtx(ctx, cfg);
  const [pos, state] = await Promise.all([morphoPositionOf(actx, cfg.marketId, from), morphoMarketStateOf(actx, cfg.marketId)]);
  if (pos.borrowShares <= 0n && pos.collateral <= 0n) {
    throw new ApiError(409, 'no_position', `The wallet has no position in the ${cfg.collateralSymbol}/${cfg.loanSymbol} market. Nothing to close.`);
  }
  const borrowedAssets = toAssetsDown(pos.borrowShares, state.totalBorrowAssets, state.totalBorrowShares);
  const steps: StepInput[] = [];
  if (pos.borrowShares > 0n) {
    // Repay-all burns the borrow shares; the approval is the current amount
    // plus a 0.5% buffer for interest between now and signing.
    const approvalAmount = borrowedAssets + borrowedAssets / 200n + 1n;
    const bal = await tokenBalance(actx, cfg.loanToken, from);
    if (bal < approvalAmount) {
      throw new ApiError(409, 'insufficient_balance', `Closing needs ${unitsDisplay(approvalAmount, cfg.loanDecimals)} ${cfg.loanSymbol} to repay the debt, but the wallet holds ${unitsDisplay(bal, cfg.loanDecimals)} ${cfg.loanSymbol}.`, { balance: bal.toString() });
    }
    steps.push(approveStep(cfg.loanToken, MORPHO_ARB, approvalAmount, `Approve Morpho to take ${unitsDisplay(approvalAmount, cfg.loanDecimals)} ${cfg.loanSymbol} to repay the debt.`, true));
    steps.push({
      kind: 'repay',
      description: 'Repay the whole debt. Send after the approval is confirmed.',
      to: MORPHO_ARB,
      data: encodeFunctionData({ abi: morphoAbi, functionName: 'repay', args: [params, 0n, pos.borrowShares, from, '0x'] }),
      value: 0n,
      simulate: false,
    });
  }
  steps.push({
    kind: 'withdraw_collateral',
    description: `Withdraw all ${unitsDisplay(pos.collateral, cfg.collateralDecimals)} ${cfg.collateralSymbol} of collateral.`,
    to: MORPHO_ARB,
    data: encodeFunctionData({ abi: morphoAbi, functionName: 'withdrawCollateral', args: [params, pos.collateral, from, from] }),
    value: 0n,
    simulate: steps.length === 0,
  });
  const headline = `Close the ${cfg.collateralSymbol}/${cfg.loanSymbol} position: repay ${unitsDisplay(borrowedAssets, cfg.loanDecimals)} ${cfg.loanSymbol} and withdraw ${unitsDisplay(pos.collateral, cfg.collateralDecimals)} ${cfg.collateralSymbol}`;
  const lines = [
    `Market: ${cfg.collateralSymbol}/${cfg.loanSymbol} on Arbitrum One`,
    pos.borrowShares > 0n ? `Debt repaid: ${unitsDisplay(borrowedAssets, cfg.loanDecimals)} ${cfg.loanSymbol}` : 'No debt to repay.',
    `Collateral returned: ${unitsDisplay(pos.collateral, cfg.collateralDecimals)} ${cfg.collateralSymbol}`,
    `This takes ${steps.length} wallet confirmation${steps.length > 1 ? 's' : ''}: ${steps.map((s) => s.kind).join(', then ')}.`,
    'After this the position is empty: no debt, no collateral.',
  ];
  return finishPrepared(actx, {
    action: 'morpho-close',
    signParams: { mid: cfg.marketId, ch: 'arbitrum' },
    from,
    steps,
    meta,
    chainId: ARBITRUM_CHAIN_ID,
    allowTargets: [MORPHO_ARB, cfg.loanToken, cfg.collateralToken],
    returnUrl: validReturnUrl(input.returnUrl),
    summary: { headline, lines, youReceiveAtLeast: `${unitsDisplay(pos.collateral, cfg.collateralDecimals)} ${cfg.collateralSymbol}`, risks: MORPHO_RISKS },
    attribute: false,
    extra: {
      ...contractsExtra({ morpho: MORPHO_ARB, loanToken: cfg.loanToken, collateralToken: cfg.collateralToken }),
      market: marketView(cfg),
      repaid: borrowedAssets.toString(),
      collateralReturned: pos.collateral.toString(),
    },
  });
}
