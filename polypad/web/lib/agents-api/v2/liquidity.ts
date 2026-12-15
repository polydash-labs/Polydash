/**
 * Polypad DLMM (Dynamic Liquidity Market Maker) — native liquidity tools.
 *
 * Polypad's own DLMM: liquidity sits in discrete price bins (like shelves
 * at set prices). A liquidity provider picks a range of bins and a shape —
 * Spot (even), Curve (concentrated near the current price), or Bid-Ask
 * (weighted to the edges) — and earns a share of swap fees while the price
 * trades through their bins. Fees compound into the position; they are
 * paid out when liquidity is removed. No yield is ever promised: fee
 * income depends on trading volume and where the price goes, and providing
 * liquidity can lose value versus simply holding the tokens.
 *
 * Deployment state is config, never guessed:
 *   POLYPAD_LIQUIDITY_FACTORY / _ROUTER / _QUOTER / _LENS / _FEE_CLAIMER
 *   POLYPAD_LIQUIDITY_CHAIN_ID (default 46630, Robinhood Chain testnet)
 *   POLYPAD_LIQUIDITY_RPC_URL  (default the chain's public RPC)
 *   POLYPAD_LIQUIDITY_WNATIVE  (wrapped native token, for native adds)
 * Until FACTORY and ROUTER are set, the DLMM is "not deployed yet": reads
 * return that status honestly (the quote tool still previews bin math,
 * clearly labeled), and every prepare fails closed — no transaction is
 * ever built toward an address that does not exist. Mainnet addresses are
 * only ever set deliberately, after review; nothing here defaults to a
 * mainnet contract.
 *
 * Every number in a response is authored here on the server (bin
 * distributions, minimums, deadlines) — a caller picks intent (pair,
 * shape, range, amounts), never raw distribution arrays. Prepares return
 * unsigned transactions only; nothing signs, nothing moves funds.
 * Agent-wallet daily caps apply at the wallet layer: a prepared add still
 * has to fit the signing wallet's daily cap and session-key rules, and
 * the summary says so on every card.
 */
import {
  createPublicClient, encodeFunctionData, formatUnits, getAddress, http, isAddress,
  parseAbi, parseUnits, type Hex, type PublicClient,
} from 'viem';
import { ADDR, CHAIN_ID, LIMITS, rpcUrl } from './config';
import {
  ApiError, assertNotFeeWallet, optAddress, optUint, reqAddress,
  type Addr, type Ctx, type Meta,
} from './core';
import { finishPrepared } from './prepared';

// ------------------------------------------------------------------ config

export const DLMM_TESTNET_CHAIN_ID = 46630;
const TESTNET_RPC = 'https://rpc.testnet.chain.robinhood.com';

export type LiquidityConfig = {
  deployed: boolean;
  chainId: number;
  chainName: string;
  factory: Addr | null;
  router: Addr | null;
  quoter: Addr | null;
  lens: Addr | null;
  feeClaimer: Addr | null;
  wnative: Addr | null;
  rpc: string;
};

function envAddr(name: string): Addr | null {
  const v = process.env[name]?.trim();
  if (!v || !isAddress(v, { strict: false })) return null;
  const out = getAddress(v);
  return out === '0x0000000000000000000000000000000000000000' ? null : out;
}

export function liquidityConfig(): LiquidityConfig {
  const chainIdRaw = Number(process.env.POLYPAD_LIQUIDITY_CHAIN_ID ?? DLMM_TESTNET_CHAIN_ID);
  const chainId = Number.isInteger(chainIdRaw) && chainIdRaw > 0 ? chainIdRaw : DLMM_TESTNET_CHAIN_ID;
  const factory = envAddr('POLYPAD_LIQUIDITY_FACTORY');
  const router = envAddr('POLYPAD_LIQUIDITY_ROUTER');
  return {
    deployed: factory !== null && router !== null,
    chainId,
    chainName: chainId === CHAIN_ID ? 'Robinhood Chain' : chainId === DLMM_TESTNET_CHAIN_ID ? 'Robinhood Chain testnet' : `chain ${chainId}`,
    factory,
    router,
    quoter: envAddr('POLYPAD_LIQUIDITY_QUOTER'),
    lens: envAddr('POLYPAD_LIQUIDITY_LENS'),
    feeClaimer: envAddr('POLYPAD_LIQUIDITY_FEE_CLAIMER'),
    wnative: envAddr('POLYPAD_LIQUIDITY_WNATIVE') ?? (chainId === CHAIN_ID ? ADDR.weth : null),
    rpc: process.env.POLYPAD_LIQUIDITY_RPC_URL?.trim()
      || (chainId === DLMM_TESTNET_CHAIN_ID ? TESTNET_RPC : rpcUrl()),
  };
}

const clientCache = new Map<string, PublicClient>();
function liquidityClient(ctx: Ctx, cfg: LiquidityConfig): PublicClient {
  if (cfg.chainId === CHAIN_ID && !process.env.POLYPAD_LIQUIDITY_RPC_URL) return ctx.client;
  const hit = clientCache.get(cfg.rpc);
  if (hit) return hit;
  const client = createPublicClient({
    transport: http(cfg.rpc, { timeout: 12_000, retryCount: 1 }),
  }) as PublicClient;
  clientCache.set(cfg.rpc, client);
  return client;
}

export function liquidityStatus(cfg: LiquidityConfig = liquidityConfig()): Record<string, unknown> {
  return {
    product: 'Polypad DLMM',
    expansion: 'Dynamic Liquidity Market Maker',
    deployed: cfg.deployed,
    status: cfg.deployed ? 'live' : 'not deployed yet',
    chainId: cfg.chainId,
    chain: cfg.chainName,
    testnet: cfg.chainId === DLMM_TESTNET_CHAIN_ID,
    factory: cfg.factory,
    router: cfg.router,
    quoter: cfg.quoter,
    page: 'https://polypad.family/dlmm',
    note: cfg.deployed
      ? 'DLMM contracts are configured for this chain. Prepares return unsigned transactions only.'
      : 'Polypad DLMM is not deployed yet. Reads report this status, quote previews bin math only, and prepares fail closed until the contracts are deployed and configured. No mainnet contract is implied.',
  };
}

function requireDeployed(cfg: LiquidityConfig): { factory: Addr; router: Addr } {
  if (!cfg.deployed || !cfg.factory || !cfg.router) {
    throw new ApiError(409, 'liquidity_not_deployed',
      'Polypad DLMM is not deployed yet, so this cannot be prepared. Nothing was sent. Watch polypad.family/dlmm for the testnet launch.',
      { status: liquidityStatus(cfg) });
  }
  return { factory: cfg.factory, router: cfg.router };
}

// ------------------------------------------------------------------ shapes

export type LiquidityShape = 'spot' | 'curve' | 'bid-ask';
export const LIQUIDITY_SHAPES: LiquidityShape[] = ['spot', 'curve', 'bid-ask'];
export const SHAPE_BLURB: Record<LiquidityShape, string> = {
  spot: 'Spot — the same amount in every bin. Simple and even across the range.',
  curve: 'Curve — most liquidity near the current price, tapering out. Earns more while price stays near the middle; falls out of range sooner.',
  'bid-ask': 'Bid-Ask — most liquidity at the edges of the range, least in the middle. Built for buying dips and selling rallies as price crosses the range.',
};

export function parseShape(v: unknown): LiquidityShape {
  const s = typeof v === 'string' ? v.trim().toLowerCase().replace(/[\s_]+/g, '-') : '';
  if (s === 'spot' || s === 'curve') return s;
  if (s === 'bid-ask' || s === 'bidask') return 'bid-ask';
  throw new ApiError(400, 'invalid_params', 'shape must be "spot", "curve", or "bid-ask".', { field: 'shape' });
}

/** Relative weight of a bin `delta` bins from the active bin, in a range of `halfWidth` each side. */
export function shapeWeight(shape: LiquidityShape, delta: number, halfWidth: number): number {
  const t = halfWidth === 0 ? 0 : Math.abs(delta) / halfWidth; // 0 at center, 1 at edge
  if (shape === 'spot') return 1;
  if (shape === 'curve') return Math.max(0.05, 1 - 0.9 * t * t);
  return 0.1 + 0.9 * t * t; // bid-ask: edges heavy
}

const PRECISION = 10n ** 18n;

/**
 * Server-authored bin distribution for a range around the active bin.
 * Bins above the active bin hold token X, bins below hold token Y, the
 * active bin holds both — so distributionX covers delta >= 0 and
 * distributionY covers delta <= 0, each normalized to sum to 1e18
 * (all-zero when that side has no bins). Rounding dust goes to the
 * heaviest bin so the sums are exact.
 */
export function buildDistribution(shape: LiquidityShape, rangeBins: number): {
  deltaIds: number[];
  distributionX: bigint[];
  distributionY: bigint[];
  weights: number[];
} {
  if (!Number.isInteger(rangeBins) || rangeBins < 1 || rangeBins > 201 || rangeBins % 2 === 0) {
    throw new ApiError(400, 'invalid_params', 'rangeBins must be an odd number from 1 to 201 (bins centered on the current price).', { field: 'rangeBins' });
  }
  const half = (rangeBins - 1) / 2;
  const deltaIds: number[] = [];
  const weights: number[] = [];
  for (let d = -half; d <= half; d += 1) {
    deltaIds.push(d);
    weights.push(shapeWeight(shape, d, half));
  }
  const normalize = (side: (d: number) => boolean): bigint[] => {
    const total = weights.reduce((acc, w, i) => (side(deltaIds[i]) ? acc + w : acc), 0);
    if (total <= 0) return deltaIds.map(() => 0n);
    const out = weights.map((w, i) => (side(deltaIds[i]) ? BigInt(Math.floor((w / total) * 1e18)) : 0n));
    const dust = PRECISION - out.reduce((a, b) => a + b, 0n);
    let heaviest = 0;
    out.forEach((v, i) => { if (v > out[heaviest]) heaviest = i; });
    out[heaviest] += dust;
    return out;
  };
  return {
    deltaIds,
    distributionX: normalize((d) => d >= 0),
    distributionY: normalize((d) => d <= 0),
    weights,
  };
}

/** Price of token X in token Y at a bin, relative to the active bin (1 = current). */
export function relativePrice(binStep: number, delta: number): number {
  return Math.pow(1 + binStep / 10_000, delta);
}

const CAPS_NOTE = 'Agent-wallet caps still apply: a prepared DLMM action must fit the signing wallet\'s daily cap and session-key rules, and the wallet can refuse it. Polypad never signs and never holds the funds.';
const RISK_LINES = [
  'Providing liquidity can lose value versus holding the tokens (impermanent loss), especially if the price moves out of your range.',
  'Swap fees are not promised. They depend on trading volume through your bins and stop while the price is outside your range.',
  'Verify both token addresses before signing — lookalike tickers are a common scam. Polypad checks addresses, never tickers.',
  CAPS_NOTE,
];

/** Safety verdict for a DLMM action. Unchecked can never approve. */
export function liquidityVerdict(cfg: LiquidityConfig, checks: {
  tokenXKnown?: boolean;
  tokenYKnown?: boolean;
  poolExists?: boolean | null;
}): { verdict: 'pass' | 'caution' | 'block'; reasons: string[] } {
  const reasons: string[] = [];
  if (!cfg.deployed) {
    return { verdict: 'block', reasons: ['Polypad DLMM is not deployed yet — nothing can be prepared or approved.'] };
  }
  if (checks.poolExists === false) reasons.push('No DLMM pool exists for this pair and bin step yet; creating one sets the starting price — check it carefully.');
  if (checks.tokenXKnown === false) reasons.push('Token X is not a known Polypad token. Verify the contract address yourself before signing.');
  if (checks.tokenYKnown === false) reasons.push('Token Y is not a known Polypad token. Verify the contract address yourself before signing.');
  if (checks.poolExists === null || checks.tokenXKnown === undefined || checks.tokenYKnown === undefined) {
    reasons.push('Some checks could not be completed, so this cannot be cleared automatically. Review the card yourself.');
    return { verdict: 'caution', reasons };
  }
  return reasons.length ? { verdict: 'caution', reasons } : { verdict: 'pass', reasons: ['Pool and both tokens checked against the DLMM factory and known Polypad tokens.'] };
}

function isKnownToken(cfg: LiquidityConfig, token: Addr): boolean {
  if (cfg.chainId !== CHAIN_ID) return false; // testnet tokens are never "known" mainnet tokens
  const known = [ADDR.weth, ADDR.polydashToken, ADDR.usdg];
  return known.some((k) => k.toLowerCase() === token.toLowerCase());
}

// ------------------------------------------------------------------ ABIs

const factoryAbi = parseAbi([
  'function getNumberOfLBPairs() view returns (uint256)',
  'function getLBPairAtIndex(uint256 id) view returns (address)',
  'function getAllLBPairs(address tokenX, address tokenY) view returns ((uint16 binStep, address LBPair, bool createdByOwner, bool ignoredForRouting)[])',
  'function getLBPairInformation(address tokenX, address tokenY, uint256 binStep) view returns ((uint16 binStep, address LBPair, bool createdByOwner, bool ignoredForRouting))',
  'function getPreset(uint256 binStep) view returns (uint256 baseFactor, uint256 filterPeriod, uint256 decayPeriod, uint256 reductionFactor, uint256 variableFeeControl, uint256 protocolShare, uint256 maxAccumulator, bool isOpen)',
  'function getAllBinSteps() view returns (uint256[])',
  'function createLBPair(address tokenX, address tokenY, uint24 activeId, uint16 binStep) returns (address pair)',
]);
const pairAbi = parseAbi([
  'function getTokenX() view returns (address)',
  'function getTokenY() view returns (address)',
  'function getBinStep() view returns (uint16)',
  'function getActiveId() view returns (uint24)',
  'function getReserves() view returns (uint128 reserveX, uint128 reserveY)',
  'function getBin(uint24 id) view returns (uint128 binReserveX, uint128 binReserveY)',
  'function getStaticFeeParameters() view returns (uint16 baseFactor, uint16 filterPeriod, uint16 decayPeriod, uint16 reductionFactor, uint24 variableFeeControl, uint16 protocolShare, uint24 maxVolatilityAccumulator)',
  'function balanceOf(address account, uint256 id) view returns (uint256)',
  'function balanceOfBatch(address[] accounts, uint256[] ids) view returns (uint256[])',
  'function totalSupply(uint256 id) view returns (uint256)',
]);
const routerAbi = parseAbi([
  'function createLBPair(address tokenX, address tokenY, uint24 activeId, uint16 binStep) returns (address pair)',
  'function addLiquidity((address tokenX, address tokenY, uint256 binStep, uint256 amountX, uint256 amountY, uint256 amountXMin, uint256 amountYMin, uint256 activeIdDesired, uint256 idSlippage, int256[] deltaIds, uint256[] distributionX, uint256[] distributionY, address to, address refundTo, uint256 deadline) liquidityParameters) returns (uint256 amountXAdded, uint256 amountYAdded, uint256 amountXLeft, uint256 amountYLeft, uint256[] depositIds, uint256[] liquidityMinted)',
  'function addLiquidityNATIVE((address tokenX, address tokenY, uint256 binStep, uint256 amountX, uint256 amountY, uint256 amountXMin, uint256 amountYMin, uint256 activeIdDesired, uint256 idSlippage, int256[] deltaIds, uint256[] distributionX, uint256[] distributionY, address to, address refundTo, uint256 deadline) liquidityParameters) payable returns (uint256 amountXAdded, uint256 amountYAdded, uint256 amountXLeft, uint256 amountYLeft, uint256[] depositIds, uint256[] liquidityMinted)',
  'function removeLiquidity(address tokenX, address tokenY, uint16 binStep, uint256 amountXMin, uint256 amountYMin, uint256[] ids, uint256[] amounts, address to, uint256 deadline) returns (uint256 amountX, uint256 amountY)',
]);
const erc20Abi = parseAbi([
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address account) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
]);

async function tokenMeta(client: PublicClient, token: Addr): Promise<{ symbol: string; decimals: number }> {
  // Canonical Polypad tokens by address (never ticker): symbol reads can
  // fail or return lookalike casing, the address is the identity.
  const canonical: Array<[Addr, string, number]> = [
    [ADDR.polydashToken, 'POLYDASH', 18],
    [ADDR.weth, 'WETH', 18],
    [ADDR.usdg, 'USDG', 6],
  ];
  const hit = canonical.find(([addr]) => addr.toLowerCase() === token.toLowerCase());
  if (hit) return { symbol: hit[1], decimals: hit[2] };
  const [symbol, decimals] = await Promise.all([
    client.readContract({ address: token, abi: erc20Abi, functionName: 'symbol' }).catch(() => 'TOKEN'),
    client.readContract({ address: token, abi: erc20Abi, functionName: 'decimals' }).catch(() => 18),
  ]);
  return { symbol: String(symbol).slice(0, 32) || 'TOKEN', decimals: Number(decimals) };
}

function parseAmount(v: unknown, field: string, decimals: number): bigint {
  if (typeof v !== 'string' || !/^\d+(\.\d+)?$/.test(v.trim())) {
    throw new ApiError(400, 'invalid_params', `${field} must be a plain decimal amount in token units, e.g. "0.5".`, { field });
  }
  try {
    return parseUnits(v.trim(), decimals);
  } catch {
    throw new ApiError(400, 'invalid_params', `${field} has too many decimal places for this token.`, { field });
  }
}

export function feeLine(binStep: number, baseFactor: number | null, protocolShareBps: number | null): string {
  // LB base fee fraction = baseFactor * binStep * 1e10 / 1e18
  // (PairParameterHelper.getBaseFee), so as a percent it is
  // baseFactor * binStep / 1e6 — e.g. baseFactor 10000 at bin step 25
  // (0.25% bins) is a 0.25% base swap fee, not 25%.
  if (baseFactor === null) {
    return `Swap fee is set by the pool's bin-step preset (${binStep} bps bins) and read live from the pool when deployed. A protocol share of fees goes to Polypad; the rest stays with liquidity providers. Fees are never promised.`;
  }
  const baseFeePct = Number(((baseFactor * binStep) / 1_000_000).toFixed(6));
  const share = protocolShareBps === null ? '' : ` ${protocolShareBps / 100}% of fees go to the protocol, the rest to liquidity providers.`;
  return `Base swap fee about ${baseFeePct}% per trade through your bins (it can rise with volatility).${share} Fees compound into your position and are paid out when you remove liquidity. Fees are never promised.`;
}

async function readPool(ctx: Ctx | null, cfg: LiquidityConfig, pool: Addr): Promise<Record<string, unknown>> {
  const client = ctx ? liquidityClient(ctx, cfg)
    : createPublicClient({ transport: http(cfg.rpc, { timeout: 12_000, retryCount: 1 }) }) as PublicClient;
  const [tokenX, tokenY, binStep, activeId, reserves, feeParams] = await Promise.all([
    client.readContract({ address: pool, abi: pairAbi, functionName: 'getTokenX' }),
    client.readContract({ address: pool, abi: pairAbi, functionName: 'getTokenY' }),
    client.readContract({ address: pool, abi: pairAbi, functionName: 'getBinStep' }),
    client.readContract({ address: pool, abi: pairAbi, functionName: 'getActiveId' }),
    client.readContract({ address: pool, abi: pairAbi, functionName: 'getReserves' }),
    client.readContract({ address: pool, abi: pairAbi, functionName: 'getStaticFeeParameters' }).catch(() => null),
  ]);
  const [metaX, metaY] = await Promise.all([tokenMeta(client, tokenX as Addr), tokenMeta(client, tokenY as Addr)]);
  const baseFactor = feeParams ? Number((feeParams as unknown as bigint[])[0]) : null;
  const protocolShare = feeParams ? Number((feeParams as unknown as bigint[])[5]) : null;
  return {
    pool,
    tokenX, tokenY,
    symbolX: metaX.symbol, symbolY: metaY.symbol,
    decimalsX: metaX.decimals, decimalsY: metaY.decimals,
    binStep: Number(binStep),
    binStepMeaning: `Each bin is a price shelf ${Number(binStep) / 100}% apart from the next.`,
    activeId: Number(activeId),
    reserveX: String(reserves[0]), reserveY: String(reserves[1]),
    reserveXDisplay: `${formatUnits(reserves[0], metaX.decimals)} ${metaX.symbol}`,
    reserveYDisplay: `${formatUnits(reserves[1], metaY.decimals)} ${metaY.symbol}`,
    fee: feeLine(Number(binStep), baseFactor, protocolShare),
    protocolShareBps: protocolShare,
  };
}

// ------------------------------------------------------------------ reads

export async function listLiquidityPools(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const cfg = liquidityConfig();
  const status = liquidityStatus(cfg);
  if (!cfg.deployed || !cfg.factory) return { ok: true, ...status, pools: [], count: 0 };
  const client = liquidityClient(ctx, cfg);
  const tokenX = optAddress(input, 'tokenX');
  const tokenY = optAddress(input, 'tokenY');
  const limit = optUint(input.limit, 'limit', 20, 1, 50);
  let poolAddresses: Addr[] = [];
  if (tokenX && tokenY) {
    const infos = await client.readContract({
      address: cfg.factory, abi: factoryAbi, functionName: 'getAllLBPairs', args: [tokenX, tokenY],
    }) as Array<{ LBPair: Addr; ignoredForRouting: boolean }>;
    poolAddresses = infos.filter((i) => !i.ignoredForRouting).map((i) => getAddress(i.LBPair));
  } else {
    const total = Number(await client.readContract({
      address: cfg.factory, abi: factoryAbi, functionName: 'getNumberOfLBPairs',
    }));
    const indexes = Array.from({ length: Math.min(total, limit) }, (_, i) => total - 1 - i);
    poolAddresses = await Promise.all(indexes.map(async (i) => getAddress(await client.readContract({
      address: cfg.factory!, abi: factoryAbi, functionName: 'getLBPairAtIndex', args: [BigInt(i)],
    }) as Addr)));
  }
  const pools = await Promise.all(poolAddresses.slice(0, limit).map((p) => readPool(ctx, cfg, p).catch(() => ({ pool: p, error: 'pool read failed' }))));
  return { ok: true, ...status, pools, count: pools.length, shapes: LIQUIDITY_SHAPES.map((s) => ({ shape: s, meaning: SHAPE_BLURB[s] })) };
}

let pagePoolsCache: { at: number; pools: Array<Record<string, unknown>> } | null = null;

/** Live pools for the /dlmm page: reads the factory on-chain, newest first.
 *  Cached 60s per instance; a failed read serves the last good list. */
export async function livePoolsForPage(limit = 12): Promise<Array<Record<string, unknown>>> {
  const cfg = liquidityConfig();
  if (!cfg.deployed || !cfg.factory) return [];
  if (pagePoolsCache && Date.now() - pagePoolsCache.at < 60_000) return pagePoolsCache.pools;
  for (let attempt = 0; attempt < 3; attempt += 1) {
   try {
    const client = createPublicClient({ transport: http(cfg.rpc, { timeout: 12_000, retryCount: 1 }) }) as PublicClient;
    const total = Number(await client.readContract({
      address: cfg.factory, abi: factoryAbi, functionName: 'getNumberOfLBPairs',
    }));
    const indexes = Array.from({ length: Math.min(total, limit) }, (_, i) => total - 1 - i);
    const addrs = await Promise.all(indexes.map(async (i) => getAddress(await client.readContract({
      address: cfg.factory!, abi: factoryAbi, functionName: 'getLBPairAtIndex', args: [BigInt(i)],
    }) as Addr)));
    const pools = await Promise.all(addrs.map((p) => readPool(null, cfg, p).catch(() => null)));
    const live = pools.filter((p): p is Record<string, unknown> => p !== null);
    if (live.length > 0 || total === 0) {
      pagePoolsCache = { at: Date.now(), pools: live };
      return live;
    }
   } catch { /* RPC hiccup — retry */ }
  }
  return pagePoolsCache?.pools ?? [];
}

export async function getLiquidityPool(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const cfg = liquidityConfig();
  if (!cfg.deployed) return { ok: true, ...liquidityStatus(cfg), pool: null };
  const pool = reqAddress(input, 'pool');
  return { ok: true, ...liquidityStatus(cfg), ...(await readPool(ctx, cfg, pool)) };
}

export async function getLiquidityPosition(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const cfg = liquidityConfig();
  if (!cfg.deployed) return { ok: true, ...liquidityStatus(cfg), position: null, bins: [] };
  const pool = reqAddress(input, 'pool');
  const wallet = reqAddress(input, 'wallet');
  const client = liquidityClient(ctx, cfg);
  const poolView = await readPool(ctx, cfg, pool);
  const activeId = Number(poolView.activeId);
  const span = optUint(input.span, 'span', 50, 1, 200);
  const ids = Array.from({ length: span * 2 + 1 }, (_, i) => BigInt(activeId - span + i));
  const balances = await client.readContract({
    address: pool, abi: pairAbi, functionName: 'balanceOfBatch',
    args: [ids.map(() => wallet), ids],
  }) as bigint[];
  const bins = ids
    .map((id, i) => ({ id: Number(id), deltaFromActive: Number(id) - activeId, shares: String(balances[i]) }))
    .filter((b) => b.shares !== '0');
  const inRange = bins.some((b) => b.deltaFromActive === 0)
    || (bins.length > 0 && bins[0].deltaFromActive < 0 && bins[bins.length - 1].deltaFromActive > 0);
  return {
    ok: true, ...liquidityStatus(cfg), pool: poolView, wallet, bins,
    binCount: bins.length,
    inRange,
    health: bins.length === 0
      ? 'No liquidity in this pool for this wallet.'
      : inRange
        ? 'Price is inside your range — your bins can earn swap fees while trades pass through them. Fees are not promised.'
        : 'Price is outside your range — your liquidity sits in one token and earns no fees until price returns or you move the range.',
    fees: 'DLMM fees compound into your bins and are paid out when you remove liquidity. There is no separate claim step.',
  };
}

/**
 * Quote / preview. Pure bin math, server-authored: works before deployment
 * as a clearly-labeled preview, and against the live pool once deployed.
 */
export async function quoteLiquidity(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const cfg = liquidityConfig();
  const shape = parseShape(input.shape ?? 'spot');
  const rangeBins = optUint(input.rangeBins, 'rangeBins', 21, 1, 201);
  const binStep = optUint(input.binStep, 'binStep', 25, 1, 400);
  const amountX = typeof input.amountX === 'string' ? input.amountX : '0';
  const amountY = typeof input.amountY === 'string' ? input.amountY : '0';
  const dist = buildDistribution(shape, rangeBins);
  const half = (rangeBins - 1) / 2;
  const bins = dist.deltaIds.map((d, i) => ({
    delta: d,
    relativePrice: Number(relativePrice(binStep, d).toFixed(6)),
    weightPct: Number((dist.weights[i] / dist.weights.reduce((a, b) => a + b, 0) * 100).toFixed(2)),
    holds: d > 0 ? 'token X' : d < 0 ? 'token Y' : 'both',
    distributionX: dist.distributionX[i].toString(),
    distributionY: dist.distributionY[i].toString(),
  }));
  let poolView: Record<string, unknown> | null = null;
  if (cfg.deployed && input.pool) {
    poolView = await readPool(ctx, cfg, reqAddress(input, 'pool')).catch(() => null);
  }
  const verdict = liquidityVerdict(cfg, {
    tokenXKnown: input.tokenX ? isKnownToken(cfg, reqAddress(input, 'tokenX')) : undefined,
    tokenYKnown: input.tokenY ? isKnownToken(cfg, reqAddress(input, 'tokenY')) : undefined,
    poolExists: poolView ? true : cfg.deployed ? null : false,
  });
  return {
    ok: true,
    ...liquidityStatus(cfg),
    preview: !cfg.deployed,
    shape,
    shapeMeaning: SHAPE_BLURB[shape],
    rangeBins,
    binStep,
    rangeMeaning: `${rangeBins} price bins, from ${((relativePrice(binStep, -half) - 1) * 100).toFixed(2)}% to +${((relativePrice(binStep, half) - 1) * 100).toFixed(2)}% around the current price. Bins above the current price hold token X, bins below hold token Y.`,
    amountX, amountY,
    bins,
    pool: poolView,
    fee: feeLine(binStep, null, null),
    safety: verdict,
    caps: CAPS_NOTE,
    risks: RISK_LINES,
  };
}

// ------------------------------------------------------------------ prepares

function deadline(ctx: Ctx): bigint {
  return BigInt(ctx.nowSec() + LIMITS.deadlineSeconds);
}

async function approveStepIfNeeded(
  client: PublicClient, from: Addr, token: Addr, spender: Addr, amount: bigint, symbol: string, decimals: number,
): Promise<{ kind: string; description: string; to: Addr; data: Hex; value: bigint; simulate: boolean } | null> {
  if (amount === 0n) return null;
  const allowance = await client.readContract({
    address: token, abi: erc20Abi, functionName: 'allowance', args: [from, spender],
  }) as bigint;
  if (allowance >= amount) return null;
  return {
    kind: 'approve',
    description: `Approve the DLMM router to use ${formatUnits(amount, decimals)} ${symbol} (exact amount, no unlimited approval).`,
    to: token,
    data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, amount] }),
    value: 0n,
    simulate: false,
  };
}

export async function prepareCreatePool(ctx: Ctx, input: Record<string, unknown>, meta: Meta): Promise<Record<string, unknown>> {
  const cfg = liquidityConfig();
  const { router } = requireDeployed(cfg);
  const from = reqAddress(input, 'from');
  assertNotFeeWallet(from);
  const tokenX = reqAddress(input, 'tokenX');
  const tokenY = reqAddress(input, 'tokenY');
  if (tokenX === tokenY) throw new ApiError(400, 'invalid_params', 'tokenX and tokenY must be different tokens.');
  const binStep = optUint(input.binStep, 'binStep', 25, 1, 400);
  const activeId = optUint(input.activeId, 'activeId', 8_388_608, 1, 16_777_215);
  const verdict = liquidityVerdict(cfg, {
    tokenXKnown: isKnownToken(cfg, tokenX), tokenYKnown: isKnownToken(cfg, tokenY), poolExists: false,
  });
  return finishPrepared(ctx, {
    action: 'liquidity-create-pool',
    signParams: { tx: tokenX, ty: tokenY, bs: binStep, ai: activeId },
    from,
    steps: [{
      kind: 'liquidity-create-pool',
      description: `Create a Polypad DLMM pool (${binStep} bps bins).`,
      to: router,
      data: encodeFunctionData({ abi: routerAbi, functionName: 'createLBPair', args: [tokenX, tokenY, activeId, binStep] }),
      value: 0n,
      simulate: cfg.chainId === CHAIN_ID,
    }],
    summary: {
      headline: `Create a DLMM pool with ${binStep} bps bins`,
      lines: [
        'DLMM = Dynamic Liquidity Market Maker: liquidity in discrete price bins.',
        `Bin step ${binStep} bps — each bin is a price shelf ${binStep / 100}% apart.`,
        `Starting active bin ${activeId} sets the pool's first price. Check it against the market before signing.`,
        feeLine(binStep, null, null),
      ],
      fees: { note: feeLine(binStep, null, null) },
      risks: RISK_LINES,
    },
    warnings: verdict.reasons,
    allowTargets: [router],
    chainId: cfg.chainId,
    meta,
    returnUrl: typeof input.returnUrl === 'string' ? input.returnUrl : null,
    extra: { liquidity: { ...liquidityStatus(cfg), safety: verdict, caps: CAPS_NOTE } },
  });
}

export async function prepareAddLiquidity(ctx: Ctx, input: Record<string, unknown>, meta: Meta): Promise<Record<string, unknown>> {
  const cfg = liquidityConfig();
  const { factory, router } = requireDeployed(cfg);
  const from = reqAddress(input, 'from');
  assertNotFeeWallet(from);
  const tokenX = reqAddress(input, 'tokenX');
  const tokenY = reqAddress(input, 'tokenY');
  const binStep = optUint(input.binStep, 'binStep', 25, 1, 400);
  const shape = parseShape(input.shape ?? 'spot');
  const rangeBins = optUint(input.rangeBins, 'rangeBins', 21, 1, 201);
  const slippageBps = optUint(input.slippageBps, 'slippageBps', LIMITS.defaultSlippageBps, 0, LIMITS.maxSlippageBps);
  const client = liquidityClient(ctx, cfg);
  const [metaX, metaY] = await Promise.all([tokenMeta(client, tokenX), tokenMeta(client, tokenY)]);
  const amountX = parseAmount(input.amountX ?? '0', 'amountX', metaX.decimals);
  const amountY = parseAmount(input.amountY ?? '0', 'amountY', metaY.decimals);
  if (amountX === 0n && amountY === 0n) {
    throw new ApiError(400, 'invalid_params', 'Give amountX, amountY, or both — at least one must be above zero.');
  }
  // Resolve the pool and its live active bin; the distribution is centered on it.
  const info = await client.readContract({
    address: factory, abi: factoryAbi, functionName: 'getLBPairInformation', args: [tokenX, tokenY, BigInt(binStep)],
  }) as { LBPair: Addr };
  const pool = getAddress(info.LBPair);
  if (pool === '0x0000000000000000000000000000000000000000') {
    throw new ApiError(404, 'pool_not_found',
      'No DLMM pool exists for this pair and bin step yet. Create it first with polypad_prepare_create_pool.',
      { tokenX, tokenY, binStep });
  }
  const activeId = Number(await client.readContract({ address: pool, abi: pairAbi, functionName: 'getActiveId' }));
  const dist = buildDistribution(shape, rangeBins);
  const minOf = (amt: bigint) => (amt * BigInt(10_000 - slippageBps)) / 10_000n;
  const params = {
    tokenX, tokenY, binStep: BigInt(binStep),
    amountX, amountY, amountXMin: minOf(amountX), amountYMin: minOf(amountY),
    activeIdDesired: BigInt(activeId), idSlippage: 5n,
    deltaIds: dist.deltaIds.map(BigInt),
    distributionX: dist.distributionX, distributionY: dist.distributionY,
    to: from, refundTo: from, deadline: deadline(ctx),
  };
  const steps = [];
  for (const [token, amount, meta] of [[tokenX, amountX, metaX], [tokenY, amountY, metaY]] as const) {
    const step = await approveStepIfNeeded(client, from, token, router, amount, meta.symbol, meta.decimals);
    if (step) steps.push(step);
  }
  steps.push({
    kind: 'liquidity-add',
    description: `Add DLMM liquidity (${shape}, ${rangeBins} bins) to the ${metaX.symbol}/${metaY.symbol} pool.`,
    to: router,
    data: encodeFunctionData({ abi: routerAbi, functionName: 'addLiquidity', args: [params] }),
    value: 0n,
    simulate: cfg.chainId === CHAIN_ID && steps.length === 0,
  });
  const verdict = liquidityVerdict(cfg, {
    tokenXKnown: isKnownToken(cfg, tokenX), tokenYKnown: isKnownToken(cfg, tokenY), poolExists: true,
  });
  const fee = feeLine(binStep, null, null);
  return finishPrepared(ctx, {
    action: 'liquidity-add',
    signParams: {
      tx: tokenX, ty: tokenY, bs: binStep, sh: shape, rb: rangeBins,
      ax: String(input.amountX ?? '0'), ay: String(input.amountY ?? '0'), sl: slippageBps,
    },
    from,
    steps,
    summary: {
      headline: `Add DLMM liquidity — ${shape}, ${rangeBins} bins (${metaX.symbol}/${metaY.symbol})`,
      lines: [
        SHAPE_BLURB[shape],
        `${rangeBins} bins centered on the current price (active bin ${activeId}), ${binStep} bps apart.`,
        `You deposit ${formatUnits(amountX, metaX.decimals)} ${metaX.symbol} and ${formatUnits(amountY, metaY.decimals)} ${metaY.symbol}. Anything a bin cannot take is refunded to your wallet in the same transaction.`,
        fee,
      ],
      youPay: `${formatUnits(amountX, metaX.decimals)} ${metaX.symbol} + ${formatUnits(amountY, metaY.decimals)} ${metaY.symbol}`,
      fees: { note: fee },
      slippageBps,
      risks: RISK_LINES,
    },
    warnings: verdict.reasons,
    allowTargets: [router, tokenX, tokenY],
    chainId: cfg.chainId,
    meta,
    returnUrl: typeof input.returnUrl === 'string' ? input.returnUrl : null,
    extra: {
      liquidity: {
        ...liquidityStatus(cfg), pool, shape, rangeBins, binStep, activeId,
        deltaIds: dist.deltaIds,
        distributionX: dist.distributionX.map(String),
        distributionY: dist.distributionY.map(String),
        safety: verdict, caps: CAPS_NOTE, fee,
      },
    },
  });
}

export async function prepareRemoveLiquidity(ctx: Ctx, input: Record<string, unknown>, meta: Meta): Promise<Record<string, unknown>> {
  const cfg = liquidityConfig();
  const { router } = requireDeployed(cfg);
  const from = reqAddress(input, 'from');
  assertNotFeeWallet(from);
  const pool = reqAddress(input, 'pool');
  const percent = optUint(input.percent, 'percent', 100, 1, 100);
  const client = liquidityClient(ctx, cfg);
  const poolView = await readPool(ctx, cfg, pool);
  const activeId = Number(poolView.activeId);
  const span = optUint(input.span, 'span', 100, 1, 200);
  const ids = Array.from({ length: span * 2 + 1 }, (_, i) => BigInt(activeId - span + i));
  const balances = await client.readContract({
    address: pool, abi: pairAbi, functionName: 'balanceOfBatch', args: [ids.map(() => from), ids],
  }) as bigint[];
  const held = ids.map((id, i) => ({ id, balance: balances[i] })).filter((b) => b.balance > 0n);
  if (held.length === 0) {
    throw new ApiError(404, 'no_position', 'This wallet holds no DLMM liquidity in that pool around the current price. Nothing to remove.');
  }
  const amounts = held.map((b) => (b.balance * BigInt(percent)) / 100n);
  const verdict = liquidityVerdict(cfg, { tokenXKnown: true, tokenYKnown: true, poolExists: true });
  const fee = 'Removing liquidity also pays out the swap fees that compounded into your bins. No separate claim step, and no Polypad fee on removal.';
  return finishPrepared(ctx, {
    action: 'liquidity-remove',
    signParams: { pool, pct: percent },
    from,
    steps: [{
      kind: 'liquidity-remove',
      description: `Remove ${percent}% of DLMM liquidity from ${held.length} bins.`,
      to: router,
      data: encodeFunctionData({
        abi: routerAbi, functionName: 'removeLiquidity',
        args: [
          poolView.tokenX as Addr, poolView.tokenY as Addr, Number(poolView.binStep),
          0n, 0n, held.map((b) => b.id), amounts, from, deadline(ctx),
        ],
      }),
      value: 0n,
      simulate: cfg.chainId === CHAIN_ID,
    }],
    summary: {
      headline: `Remove ${percent}% of your DLMM liquidity (${held.length} bins)`,
      lines: [
        `Pool ${String(poolView.symbolX)}/${String(poolView.symbolY)}, ${String(poolView.binStep)} bps bins.`,
        fee,
        'You receive both tokens back in whatever mix your bins hold at the current price.',
      ],
      fees: { note: fee },
      risks: RISK_LINES,
    },
    warnings: verdict.reasons,
    allowTargets: [router],
    chainId: cfg.chainId,
    meta,
    returnUrl: typeof input.returnUrl === 'string' ? input.returnUrl : null,
    extra: { liquidity: { ...liquidityStatus(cfg), pool, percent, bins: held.map((b) => Number(b.id)), safety: verdict, caps: CAPS_NOTE, fee } },
  });
}

/**
 * DLMM fees compound into bins (Liquidity Book design) — there is no
 * separate claim transaction. This tool says so plainly and points at the
 * removal that pays fees out, unless a fee-claimer contract is configured
 * (POLYPAD_LIQUIDITY_FEE_CLAIMER), in which case it prepares that call.
 */
export async function prepareClaimFees(ctx: Ctx, input: Record<string, unknown>, meta: Meta): Promise<Record<string, unknown>> {
  const cfg = liquidityConfig();
  requireDeployed(cfg);
  const from = reqAddress(input, 'from');
  assertNotFeeWallet(from);
  const pool = reqAddress(input, 'pool');
  if (!cfg.feeClaimer) {
    const position = await getLiquidityPosition(ctx, { pool, wallet: from }).catch(() => null);
    return {
      ok: true,
      action: 'liquidity-claim-fees',
      ...liquidityStatus(cfg),
      claimNeeded: false,
      headline: 'DLMM fees compound into your bins — no claim transaction needed',
      lines: [
        'Swap fees your bins earn are added straight back into your position.',
        'They land in your wallet when you remove liquidity (polypad_prepare_remove_liquidity), together with your tokens.',
        'Nothing was prepared and nothing was sent.',
      ],
      fee: 'No claim fee. Fees already earned stay in your bins until removal.',
      position,
      caps: CAPS_NOTE,
      risks: RISK_LINES,
    };
  }
  const claimerAbi = parseAbi(['function collectFees(address pair, uint256[] ids) returns (uint256 amountX, uint256 amountY)']);
  const span = optUint(input.span, 'span', 100, 1, 200);
  const client = liquidityClient(ctx, cfg);
  const activeId = Number(await client.readContract({ address: pool, abi: pairAbi, functionName: 'getActiveId' }));
  const ids = Array.from({ length: span * 2 + 1 }, (_, i) => BigInt(activeId - span + i));
  const balances = await client.readContract({
    address: pool, abi: pairAbi, functionName: 'balanceOfBatch', args: [ids.map(() => from), ids],
  }) as bigint[];
  const heldIds = ids.filter((_, i) => balances[i] > 0n);
  if (heldIds.length === 0) throw new ApiError(404, 'no_position', 'This wallet holds no DLMM liquidity in that pool. No fees to claim.');
  const fee = 'Claiming pays out fees your bins earned. Your liquidity stays in the pool.';
  return finishPrepared(ctx, {
    action: 'liquidity-claim-fees',
    signParams: { pool },
    from,
    steps: [{
      kind: 'liquidity-claim-fees',
      description: `Claim DLMM fees from ${heldIds.length} bins.`,
      to: cfg.feeClaimer,
      data: encodeFunctionData({ abi: claimerAbi, functionName: 'collectFees', args: [pool, heldIds] }),
      value: 0n,
      simulate: cfg.chainId === CHAIN_ID,
    }],
    summary: {
      headline: 'Claim your DLMM fees',
      lines: [fee],
      fees: { note: fee },
      risks: RISK_LINES,
    },
    allowTargets: [cfg.feeClaimer],
    chainId: cfg.chainId,
    meta,
    returnUrl: typeof input.returnUrl === 'string' ? input.returnUrl : null,
    extra: { liquidity: { ...liquidityStatus(cfg), pool, caps: CAPS_NOTE, fee } },
  });
}
