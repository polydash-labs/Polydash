// Agent staking tools — MCP tools over the live Polydash staking pools.
//
// Five tools over the two V2 staking factories (old 0x904b… + new
// 0x4C87…, Robinhood Chain 4663) and the pools they created:
//   polypad_stake_positions    — current positions across the live pools (read)
//   polypad_stake_stake        — stake into a live pool (prepare)
//   polypad_stake_unstake      — withdraw a stake (prepare)
//   polypad_stake_claim        — claim pending rewards (prepare)
//   polypad_stake_create_pool  — create a new pool through the factory (prepare)
//
// The pool list comes from the factories themselves (poolsLength +
// getPoolAddresses, both factories, merged) — one shared registry, no
// separate allowlist, no per-site list. A pool created anywhere that
// writes through a factory — including the future white-label service —
// appears here and on the /stake page automatically, because the page
// reads the same factories. (The only hardcoded pool list left is the
// KNOWN_POOLS fallback in lib/agents/tools.ts, used only when the
// factory read fails — see the build report.)
//
// Prepare-only: nothing signs, nothing moves funds on its own. Stake /
// unstake / claim / create-pool return unsigned transactions + a signing
// link via finishPrepared, exactly like the agent-earn tools. The pool
// contracts are never modified — the tools only call them.
//
// No lock, no unbonding: a V2 pool lets a staker withdraw principal at
// any time (withdraw takes shares; shares are 1:1 with tokens while the
// pool is solvent). Withdrawing does NOT claim — pending rewards stay
// claimable separately. emergencyWithdraw exists on-chain but is never
// prepared here: it forfeits the rewards, and a tool should never
// silently burn a user's rewards.
// A claim takes the pool's claim fee (claimFeeBps, 1–5% set by the
// creator at pool creation; 30% of that fee goes to the platform). The
// claimable() view is the net amount after the fee; earned() is gross.
// Reward figures are live on-chain readings, never promises: the reward
// rate is a current on-chain value and it moves as stakers join/leave.
//
// Fee-wallet exception (Jon, Dec 5, 2026): the Polydash fee wallet
// (0x9a21c75aC263cC43125E70200636f6397f8776d0) MAY stake, unstake,
// claim, and create pools through these tools — Jon approved it so
// that wallet can use agents for staking. The assertNotFeeWallet
// guard is deliberately NOT called anywhere in this file. Every
// other prepare (trade, swap, pay, funds, launch, Longbow, Morpho,
// NFTs, stock tokens) still refuses the fee wallet.

import {
  decodeErrorResult, encodeFunctionData, formatUnits, getAddress, isAddress,
  parseAbi, parseUnits, type Hex,
} from 'viem';
import {
  ApiError, cached, optUint, reqAddress, scrub,
  unitsDisplay, type Ctx, type Meta,
} from './core';
import { NO_INDEPENDENT_REVIEW_LINE } from './h1-interim';
import { finishPrepared, validReturnUrl } from './prepared';
import { STAKING_FACTORIES, STAKING_FACTORY_NEW } from '../../staking/factories';
import { erc20Abi, stakingPoolAbi } from '../../staking/shared';

const NEW_FACTORY = getAddress(STAKING_FACTORY_NEW);
const STAKE_URL = 'https://polypad.family/stake';

// Factory bounds, verified live Dec 5, 2026 (and in
// PolydashStakingFactoryV2.sol): duration 1 day – 10 years, claim fee
// 1–5%, name 1–64 chars, description ≤280 chars, start at most a year out.
const MIN_DURATION_SEC = 86_400;
const MAX_DURATION_SEC = 315_360_000;
const MIN_CLAIM_FEE_BPS = 100;
const MAX_CLAIM_FEE_BPS = 500;
const MAX_NAME_LEN = 64;
const MAX_DESC_LEN = 280;
const MAX_START_AHEAD_SEC = 365 * 86_400;
const ENDING_SOON_SEC = 3 * 86_400;

const factoryAbi = parseAbi([
  'function poolsLength() view returns (uint256)',
  'function getPoolAddresses(uint256 offset, uint256 limit) view returns (address[])',
  'function verified(address) view returns (bool)',
  'function createPool(address stakeToken, address rewardToken, uint256 rewardAmount, uint256 startTime, uint256 duration, uint256 maxTotalStake, uint256 claimFeeBps, string name, string description) returns (address pool)',
]);

// Pool metadata fields (the write ABI lives in lib/staking/shared.ts).
const poolMetaAbi = parseAbi([
  'function name() view returns (string)',
  'function description() view returns (string)',
  'function creator() view returns (address)',
  'function stakeToken() view returns (address)',
  'function rewardToken() view returns (address)',
  'function totalRewards() view returns (uint256)',
  'function totalRewardsPaid() view returns (uint256)',
  'function stakerCount() view returns (uint256)',
  'function maxTotalStake() view returns (uint256)',
  'function claimFeeBps() view returns (uint256)',
  'function funded() view returns (bool)',
  'function sameToken() view returns (bool)',
  'function startTime() view returns (uint256)',
]);

const tokenMetaAbi = parseAbi([
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
]);

const POOL_ERROR_ABI = parseAbi([
  'error NotFunded()',
  'error ZeroAmount()',
  'error PoolEnded()',
  'error CapExceeded()',
  'error InsufficientBalance()',
  'error PoolInsolvent()',
  'error InvalidParams()',
  'error Error(string)',
  'error Panic(uint256)',
]);

const POOL_REVERT_TEXT: Record<string, string> = {
  NotFunded: 'This pool is not funded yet.',
  ZeroAmount: 'The amount is zero.',
  PoolEnded: 'This pool has ended.',
  CapExceeded: 'That is over the pool limit.',
  InsufficientBalance: 'Not enough balance.',
  PoolInsolvent: 'The pool cannot pay this right now.',
  InvalidParams: 'The contract rejected the parameters.',
};

function revertDataOf(err: unknown): Hex | undefined {
  const e = err as { walk?: (fn: (x: unknown) => boolean) => unknown };
  const found = typeof e?.walk === 'function'
    ? (e.walk((x) => typeof (x as { data?: unknown }).data === 'string' && String((x as { data?: string }).data).startsWith('0x')) as { data?: string } | null)
    : null;
  return found?.data as Hex | undefined;
}

/** The pool revert name for a failed eth_call, or null when the call failed for another reason (RPC). */
function decodePoolRevert(err: unknown): string | null {
  const data = revertDataOf(err);
  if (!data || data === '0x') {
    const msg = (err as { shortMessage?: string })?.shortMessage ?? '';
    return /revert/i.test(msg) ? 'revert' : null;
  }
  try {
    return decodeErrorResult({ abi: POOL_ERROR_ABI, data }).errorName;
  } catch {
    return 'revert';
  }
}

// ---------------------------------------------------------------- types

export type PoolToken = { address: string; symbol: string; decimals: number };
export type PoolStatus = 'active' | 'ending' | 'ended' | 'upcoming' | 'new';
export type AprKind = 'value' | 'new' | 'na' | 'ended';

export type PoolState = {
  address: string;
  factory: string;
  name: string;
  description: string;
  creator: string;
  stakeToken: PoolToken;
  rewardToken: PoolToken;
  totalStaked: bigint;
  rewardRate: bigint;
  startTime: bigint;
  endTime: bigint;
  totalRewards: bigint;
  totalRewardsPaid: bigint;
  stakerCount: bigint;
  maxTotalStake: bigint;
  claimFeeBps: number;
  funded: boolean;
  verified: boolean;
  status: PoolStatus;
  rewardsPerSec: number;
  rewardsPerDay: number;
  apr: number | null;
  aprKind: AprKind;
};

export type WalletPosition = {
  shares: bigint;
  stakedAmount: bigint;
  earnedGross: bigint;
  earnedNet: bigint;
};

export type StakingDeps = {
  listPoolsFn?: () => Promise<PoolState[]>;
  readPositionsFn?: (pools: PoolState[], wallet: string) => Promise<Map<string, WalletPosition>>;
  tokenMetaFn?: (address: string) => Promise<PoolToken>;
};

// Tokens the site itself depends on: their symbol/decimals are known, so a
// flaky RPC read must never render them as "n/a" (same table as
// lib/agents/tools.ts KNOWN_META).
const KNOWN_META: Record<string, { symbol: string; decimals: number }> = {
  '0x319525528f42167ef7fc18b77b889958080568e4': { symbol: 'POLYDASH', decimals: 18 },
  '0x0bd7d308f8e1639fab988df18a8011f41eacad73': { symbol: 'WETH', decimals: 18 },
  '0x5fc5360d0400a0fd4f2af552add042d716f1d168': { symbol: 'USDG', decimals: 6 },
};

// ---------------------------------------------------------------- shared reads

async function readTokenMetaLive(ctx: Ctx, addr: string): Promise<PoolToken> {
  const address = getAddress(addr);
  const known = KNOWN_META[address.toLowerCase()];
  let symbol: string | null = null;
  let decimals: number | null = null;
  try {
    const res = await ctx.client.multicall({
      contracts: [
        { address, abi: tokenMetaAbi, functionName: 'symbol' },
        { address, abi: tokenMetaAbi, functionName: 'decimals' },
      ],
      allowFailure: true,
    });
    if (res[0]?.status === 'success') symbol = res[0].result as string;
    if (res[1]?.status === 'success') decimals = res[1].result as number;
  } catch {
    // fall through to the known table / defaults
  }
  if (symbol == null && known) symbol = known.symbol;
  if (decimals == null && known) decimals = known.decimals;
  return { address, symbol: symbol ?? 'n/a', decimals: decimals ?? 18 };
}

function poolDerived(p: Omit<PoolState, 'status' | 'rewardsPerSec' | 'rewardsPerDay' | 'apr' | 'aprKind'>): Pick<PoolState, 'status' | 'rewardsPerSec' | 'rewardsPerDay' | 'apr' | 'aprKind'> {
  const now = Math.floor(Date.now() / 1000);
  const start = Number(p.startTime);
  const end = Number(p.endTime);
  const totalStaked = Number(formatUnits(p.totalStaked, p.stakeToken.decimals));
  const totalRewards = Number(formatUnits(p.totalRewards, p.rewardToken.decimals));
  // rewardRate is stored x1e18 on V2 pools; detect it from totalRewards so
  // the units are right either way (same detection as lib/staking/server.ts).
  const rr: bigint = p.rewardRate ?? 0n;
  const dur = BigInt(Math.max(end - start, 0));
  const scaled = p.totalRewards != null && dur > 0n && rr * dur > p.totalRewards * 1_000_000_000n;
  const perSecSchedule = (scaled ? Number(rr) / 1e18 : Number(rr)) / 10 ** p.rewardToken.decimals;
  const status: PoolStatus = end > 0 && now >= end ? 'ended' : start > now ? 'upcoming' : totalStaked === 0 ? 'new' : end - now < ENDING_SOON_SEC ? 'ending' : 'active';
  const perSec = status === 'ended' ? 0 : perSecSchedule;
  const same = p.stakeToken.address.toLowerCase() === p.rewardToken.address.toLowerCase();
  let apr: number | null = null;
  let aprKind: AprKind = 'na';
  if (status === 'ended') { apr = 0; aprKind = 'ended'; }
  else if (totalStaked === 0) aprKind = 'new';
  else if (same) { apr = ((perSecSchedule * 31_536_000) / totalStaked) * 100; aprKind = 'value'; }
  return { status, rewardsPerSec: perSec, rewardsPerDay: perSec * 86_400, apr, aprKind };
}

async function loadPoolsLive(ctx: Ctx, tokenMetaFn?: StakingDeps['tokenMetaFn']): Promise<PoolState[]> {
  return cached(ctx, 'stake:pools', 60_000, async () => {
    const found: { address: string; factory: string }[] = [];
    for (const f of STAKING_FACTORIES) {
      try {
        const n = await ctx.client.readContract({ address: f.address, abi: factoryAbi, functionName: 'poolsLength' }) as bigint;
        if (n === 0n) continue;
        const list = await ctx.client.readContract({ address: f.address, abi: factoryAbi, functionName: 'getPoolAddresses', args: [0n, n] }) as readonly string[];
        for (const a of list) found.push({ address: getAddress(a), factory: f.address });
      } catch {
        // One factory unreadable must not hide the other's pools.
      }
    }
    // Dedupe (a pool belongs to exactly one factory, but be safe).
    const seen = new Set<string>();
    const uniq = found.filter((p) => {
      const k = p.address.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    if (!uniq.length) throw new ApiError(503, 'rpc_unavailable', 'Could not read the staking pool list right now. Try again.');
    const meta = tokenMetaFn ?? ((a: string) => readTokenMetaLive(ctx, a));
    const out: PoolState[] = [];
    for (const p of uniq) {
      const addr = p.address as `0x${string}`;
      const res = await ctx.client.multicall({
        contracts: [
          { address: addr, abi: poolMetaAbi, functionName: 'name' },
          { address: addr, abi: poolMetaAbi, functionName: 'description' },
          { address: addr, abi: poolMetaAbi, functionName: 'creator' },
          { address: addr, abi: poolMetaAbi, functionName: 'stakeToken' },
          { address: addr, abi: poolMetaAbi, functionName: 'rewardToken' },
          { address: addr, abi: stakingPoolAbi, functionName: 'totalStaked' },
          { address: addr, abi: stakingPoolAbi, functionName: 'rewardRate' },
          { address: addr, abi: poolMetaAbi, functionName: 'startTime' },
          { address: addr, abi: stakingPoolAbi, functionName: 'endTime' },
          { address: addr, abi: poolMetaAbi, functionName: 'totalRewards' },
          { address: addr, abi: poolMetaAbi, functionName: 'totalRewardsPaid' },
          { address: addr, abi: poolMetaAbi, functionName: 'stakerCount' },
          { address: addr, abi: poolMetaAbi, functionName: 'maxTotalStake' },
          { address: addr, abi: poolMetaAbi, functionName: 'claimFeeBps' },
          { address: addr, abi: poolMetaAbi, functionName: 'funded' },
          { address: p.factory as `0x${string}`, abi: factoryAbi, functionName: 'verified', args: [addr] },
        ] as any,
        allowFailure: true,
      });
      const v = <T,>(i: number): T | null => (res[i]?.status === 'success' ? (res[i].result as T) : null);
      const stakeTokenAddr = v<string>(3);
      const rewardTokenAddr = v<string>(4);
      const totalStaked = v<bigint>(5);
      if (!stakeTokenAddr || totalStaked == null) continue; // unreadable pool: skip, never fake it
      const [stakeToken, rewardToken] = await Promise.all([
        meta(stakeTokenAddr),
        meta(rewardTokenAddr ?? stakeTokenAddr),
      ]);
      const base = {
        address: p.address,
        factory: p.factory,
        name: v<string>(0) ?? 'Staking pool',
        description: v<string>(1) ?? '',
        creator: v<string>(2) ?? '0x0000000000000000000000000000000000000000',
        stakeToken,
        rewardToken,
        totalStaked,
        rewardRate: v<bigint>(6) ?? 0n,
        startTime: v<bigint>(7) ?? 0n,
        endTime: v<bigint>(8) ?? 0n,
        totalRewards: v<bigint>(9) ?? 0n,
        totalRewardsPaid: v<bigint>(10) ?? 0n,
        stakerCount: v<bigint>(11) ?? 0n,
        maxTotalStake: v<bigint>(12) ?? 0n,
        claimFeeBps: v<bigint>(13) == null ? 0 : Number(v<bigint>(13)),
        funded: v<boolean>(14) ?? false,
        verified: v<boolean>(15) ?? false,
      };
      out.push({ ...base, ...poolDerived(base) });
    }
    if (!out.length) throw new ApiError(503, 'rpc_unavailable', 'The staking pools could not be read right now. Try again.');
    return out;
  });
}

async function listPools(ctx: Ctx, deps: StakingDeps = {}): Promise<PoolState[]> {
  if (deps.listPoolsFn) return deps.listPoolsFn();
  return loadPoolsLive(ctx, deps.tokenMetaFn);
}

/** Resolve a pool reference — a 0x address, or a pool name (case-insensitive) — against the live factory list. */
async function resolvePool(ctx: Ctx, ref: unknown, deps: StakingDeps = {}): Promise<PoolState> {
  const raw = typeof ref === 'string' ? ref.trim() : '';
  if (!raw) throw new ApiError(400, 'invalid_params', 'Name the pool — its address, or its name as listed on the staking page.', { field: 'pool' });
  const pools = await listPools(ctx, deps);
  if (isAddress(raw, { strict: false })) {
    const addr = getAddress(raw);
    const hit = pools.find((p) => p.address.toLowerCase() === addr.toLowerCase());
    if (!hit) {
      throw new ApiError(404, 'unknown_pool',
        `No staking pool at ${addr}. The live pools are: ${pools.map((p) => `${p.name} (${p.address})`).join(', ')}.`,
        { field: 'pool', pools: pools.map((p) => ({ address: p.address, name: p.name })) });
    }
    return hit;
  }
  const exact = pools.filter((p) => p.name.toLowerCase() === raw.toLowerCase());
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    throw new ApiError(409, 'ambiguous_pool',
      `More than one pool is named "${scrub(raw)}". Use the pool address: ${exact.map((p) => `${p.name} (${p.address})`).join(', ')}.`,
      { field: 'pool', matches: exact.map((p) => p.address) });
  }
  throw new ApiError(404, 'unknown_pool',
    `No staking pool named "${scrub(raw)}". The live pools are: ${pools.map((p) => `${p.name} (${p.address})`).join(', ')}.`,
    { field: 'pool', pools: pools.map((p) => ({ address: p.address, name: p.name })) });
}

async function readPositionsLive(ctx: Ctx, pools: PoolState[], wallet: string): Promise<Map<string, WalletPosition>> {
  const out = new Map<string, WalletPosition>();
  if (!pools.length) return out;
  const w = wallet as `0x${string}`;
  const res = await ctx.client.multicall({
    contracts: pools.flatMap((p) => [
      { address: p.address as `0x${string}`, abi: stakingPoolAbi, functionName: 'balanceOf', args: [w] },
      { address: p.address as `0x${string}`, abi: stakingPoolAbi, functionName: 'earned', args: [w] },
      { address: p.address as `0x${string}`, abi: stakingPoolAbi, functionName: 'claimable', args: [w] },
    ]),
    allowFailure: true,
  });
  const withShares: { pool: PoolState; shares: bigint; earned: bigint; claimable: bigint }[] = [];
  pools.forEach((p, i) => {
    const v = (j: number): bigint | null => {
      const r = res[i * 3 + j];
      return r?.status === 'success' ? (r.result as bigint) : null;
    };
    const shares = v(0) ?? 0n;
    const earned = v(1) ?? 0n;
    const claimable = v(2) ?? 0n;
    if (shares > 0n) withShares.push({ pool: p, shares, earned, claimable });
    else out.set(p.address.toLowerCase(), { shares: 0n, stakedAmount: 0n, earnedGross: earned, earnedNet: claimable });
  });
  if (withShares.length) {
    const amounts = await ctx.client.multicall({
      contracts: withShares.map(({ pool, shares }) => (
        { address: pool.address as `0x${string}`, abi: stakingPoolAbi, functionName: 'sharesToAmount', args: [shares] }
      )),
      allowFailure: true,
    });
    withShares.forEach(({ pool, shares, earned, claimable }, i) => {
      const r = amounts[i];
      const stakedAmount = r?.status === 'success' ? (r.result as bigint) : shares;
      out.set(pool.address.toLowerCase(), { shares, stakedAmount, earnedGross: earned, earnedNet: claimable });
    });
  }
  return out;
}

async function readPositions(ctx: Ctx, pools: PoolState[], wallet: string, deps: StakingDeps = {}): Promise<Map<string, WalletPosition>> {
  if (deps.readPositionsFn) return deps.readPositionsFn(pools, wallet);
  try {
    return await readPositionsLive(ctx, pools, wallet);
  } catch {
    throw new ApiError(503, 'rpc_unavailable', 'Could not read the staking positions right now. Try again.');
  }
}

async function readTokenBalance(ctx: Ctx, token: string, wallet: string): Promise<bigint> {
  try {
    return await ctx.client.readContract({
      address: getAddress(token), abi: erc20Abi, functionName: 'balanceOf', args: [getAddress(wallet)],
    }) as bigint;
  } catch {
    throw new ApiError(503, 'rpc_unavailable', 'Could not read the token balance right now. Try again.');
  }
}

async function readTokenAllowance(ctx: Ctx, token: string, owner: string, spender: string): Promise<bigint> {
  try {
    return await ctx.client.readContract({
      address: getAddress(token), abi: erc20Abi, functionName: 'allowance', args: [getAddress(owner), getAddress(spender)],
    }) as bigint;
  } catch {
    throw new ApiError(503, 'rpc_unavailable', 'Could not read the token allowance right now. Try again.');
  }
}

/** Parse a plain decimal amount in token units (e.g. "100.5") into base units. */
function parseTokenAmount(raw: unknown, decimals: number, field: string): bigint {
  const s = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d+(\.\d+)?$/.test(s)) {
    throw new ApiError(400, 'invalid_params', `${field} must be a plain decimal amount, e.g. "100.5".`, { field });
  }
  let out: bigint;
  try {
    out = parseUnits(s, decimals);
  } catch {
    throw new ApiError(400, 'invalid_params', `${field} has too many decimals for this token.`, { field });
  }
  if (out <= 0n) throw new ApiError(400, 'invalid_params', `${field} must be above zero.`, { field });
  return out;
}

function fmtApr(p: PoolState): string {
  if (p.aprKind === 'ended') return 'ended';
  if (p.aprKind === 'new') return 'no rewards yet — nothing staked';
  if (p.aprKind === 'na' || p.apr == null) return 'not computable from on-chain data alone (stake and reward are different tokens)';
  return `${p.apr.toLocaleString('en-US', { maximumFractionDigits: 2 })}% (live on-chain reading)`;
}

function serializePool(p: PoolState): Record<string, unknown> {
  return {
    address: p.address,
    name: p.name,
    description: p.description,
    creator: p.creator,
    factory: p.factory,
    verified: p.verified,
    status: p.status,
    stakeToken: p.stakeToken,
    rewardToken: p.rewardToken,
    totalStaked: p.totalStaked.toString(),
    totalStakedFormatted: unitsDisplay(p.totalStaked, p.stakeToken.decimals),
    totalRewards: p.totalRewards.toString(),
    totalRewardsFormatted: unitsDisplay(p.totalRewards, p.rewardToken.decimals),
    totalRewardsPaid: p.totalRewardsPaid.toString(),
    rewardsPerDay: p.rewardsPerDay,
    rewardsPerSec: p.rewardsPerSec,
    apr: p.apr,
    aprKind: p.aprKind,
    aprNote: fmtApr(p),
    stakerCount: Number(p.stakerCount),
    maxTotalStake: p.maxTotalStake.toString(),
    maxTotalStakeFormatted: p.maxTotalStake === 0n ? 'no cap' : unitsDisplay(p.maxTotalStake, p.stakeToken.decimals),
    claimFeeBps: p.claimFeeBps,
    claimFeePercent: p.claimFeeBps / 100,
    funded: p.funded,
    startTime: Number(p.startTime),
    endTime: Number(p.endTime),
    url: `${STAKE_URL}/${p.address}`,
  };
}

// ---------------------------------------------------------------- positions

export async function listStakePositions(
  ctx: Ctx,
  input: Record<string, unknown>,
  deps: StakingDeps = {},
): Promise<Record<string, unknown>> {
  const wallet = reqAddress(input, 'wallet');
  const limit = optUint(input.limit, 'limit', 100, 1, 100);
  const poolRaw = typeof input.pool === 'string' ? input.pool.trim() : '';

  let pools: PoolState[];
  try {
    pools = await listPools(ctx, deps);
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(503, 'rpc_unavailable', 'Could not read the staking pool list right now. Try again.');
  }
  if (poolRaw) {
    const one = await resolvePool(ctx, poolRaw, deps);
    pools = [one];
  }
  const positions = await readPositions(ctx, pools, wallet, deps);
  const rows = pools.slice(0, limit).map((p) => {
    const pos = positions.get(p.address.toLowerCase()) ?? { shares: 0n, stakedAmount: 0n, earnedGross: 0n, earnedNet: 0n };
    return {
      ...serializePool(p),
      shares: pos.shares.toString(),
      staked: pos.stakedAmount.toString(),
      stakedFormatted: unitsDisplay(pos.stakedAmount, p.stakeToken.decimals),
      earnedGross: pos.earnedGross.toString(),
      earnedGrossFormatted: unitsDisplay(pos.earnedGross, p.rewardToken.decimals),
      earnedNet: pos.earnedNet.toString(),
      earnedNetFormatted: unitsDisplay(pos.earnedNet, p.rewardToken.decimals),
      hasPosition: pos.shares > 0n || pos.earnedGross > 0n,
    };
  });
  const stakedPools = rows.filter((r) => r.hasPosition).length;
  return {
    wallet,
    pools: rows,
    count: rows.length,
    stakedPools,
    stakePage: STAKE_URL,
    note: rows.length === 0
      ? 'No staking pools exist right now.'
      : stakedPools === 0
        ? 'This wallet has no stake and no pending rewards in any live pool. Stake with polypad_stake_stake.'
        : 'Staked and reward figures are live on-chain readings. The APR is the pool\u2019s current on-chain rate — it moves as stakers join or leave, and it is not a promise of future rewards.',
  };
}

// ---------------------------------------------------------------- stake

export async function prepareStake(
  ctx: Ctx,
  input: Record<string, unknown>,
  meta: Meta,
  deps: StakingDeps = {},
): Promise<Record<string, unknown>> {
  const from = reqAddress(input, 'from');
  const pool = await resolvePool(ctx, input.pool, deps);
  const amount = parseTokenAmount(input.amount, pool.stakeToken.decimals, 'amount');
  const poolAddr = pool.address as `0x${string}`;
  const stakeTokenAddr = pool.stakeToken.address as `0x${string}`;

  if (!pool.funded) {
    throw new ApiError(409, 'pool_not_funded', `"${pool.name}" is not funded yet — staking is closed until the creator funds it.`, { pool: pool.address });
  }
  if (pool.status === 'ended') {
    throw new ApiError(409, 'pool_ended', `"${pool.name}" has ended. Staking is closed, but an existing stake can still be withdrawn.`, { pool: pool.address });
  }
  if (pool.maxTotalStake > 0n && pool.totalStaked + amount > pool.maxTotalStake) {
    throw new ApiError(409, 'pool_cap_exceeded',
      `That is over the pool limit: ${unitsDisplay(pool.totalStaked, pool.stakeToken.decimals)} ${pool.stakeToken.symbol} staked of a ${unitsDisplay(pool.maxTotalStake, pool.stakeToken.decimals)} cap.`,
      { pool: pool.address, totalStaked: pool.totalStaked.toString(), maxTotalStake: pool.maxTotalStake.toString() });
  }
  const balance = await readTokenBalance(ctx, pool.stakeToken.address, from);
  if (balance < amount) {
    throw new ApiError(409, 'insufficient_balance',
      `The wallet holds ${unitsDisplay(balance, pool.stakeToken.decimals)} ${pool.stakeToken.symbol} but the stake is ${unitsDisplay(amount, pool.stakeToken.decimals)} — fund it first, then stake.`,
      { balance: balance.toString(), needed: amount.toString() });
  }
  const allowance = await readTokenAllowance(ctx, pool.stakeToken.address, from, pool.address);
  const steps: { kind: string; description: string; to: `0x${string}`; data: Hex; value: bigint; simulate: boolean }[] = [];
  if (allowance < amount) {
    steps.push({
      kind: 'approve',
      description: `Approve the pool to pull ${unitsDisplay(amount, pool.stakeToken.decimals)} ${pool.stakeToken.symbol}`,
      to: stakeTokenAddr,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [poolAddr, amount] }),
      value: 0n,
      simulate: true,
    });
  }
  steps.push({
    kind: 'stake',
    description: `Stake ${unitsDisplay(amount, pool.stakeToken.decimals)} ${pool.stakeToken.symbol} in "${pool.name}"`,
    to: poolAddr,
    data: encodeFunctionData({ abi: stakingPoolAbi, functionName: 'stake', args: [amount] }),
    value: 0n,
    // When an approve precedes it the stake cannot be simulated in the
    // same call — the wallet simulates it at signing. With allowance
    // already in place it is simulated now.
    simulate: allowance >= amount,
  });

  return finishPrepared(ctx, {
    action: 'stake-stake',
    // The link carries the decimal amount (not base units): the sign page
    // rebuilds the same amount through parseUnits, so the transaction is
    // byte-identical.
    signParams: { pool: pool.address, amt: formatUnits(amount, pool.stakeToken.decimals) },
    from: from as `0x${string}`,
    steps,
    summary: {
      headline: `Stake ${unitsDisplay(amount, pool.stakeToken.decimals)} ${pool.stakeToken.symbol} in "${pool.name}"`,
      lines: [
        `Pool: ${pool.address} (${pool.name}) — ${pool.status}, ${Number(pool.stakerCount)} stakers, ${unitsDisplay(pool.totalStaked, pool.stakeToken.decimals)} ${pool.stakeToken.symbol} staked.`,
        `Current on-chain rate: ${fmtApr(pool)}; ${pool.rewardsPerDay.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${pool.rewardToken.symbol} per day across the pool at the current rate. The rate moves as stakers join or leave — it is not a promise of future rewards.`,
        `Rewards are paid in ${pool.rewardToken.symbol}. Claiming later pays a ${pool.claimFeeBps / 100}% claim fee on the rewards.`,
        `No lock: the stake can be withdrawn at any time with polypad_stake_unstake.`,
      ],
      youPay: `${unitsDisplay(amount, pool.stakeToken.decimals)} ${pool.stakeToken.symbol} (staked in the pool, not spent)`,
      fees: { claimFeeBps: pool.claimFeeBps, claimFeePercent: pool.claimFeeBps / 100 },
      risks: [
        NO_INDEPENDENT_REVIEW_LINE,
        'The tokens leave your wallet into the pool when you sign — they stay yours and can be withdrawn at any time, but only by signing a withdraw.',
        'Rewards depend on the pool\u2019s live rate and the time staked. Nothing here promises a return.',
      ],
    },
    warnings: allowance < amount
      ? undefined
      : [`The pool already has a ${unitsDisplay(allowance, pool.stakeToken.decimals)} ${pool.stakeToken.symbol} allowance from this wallet, so no approve step is needed.`],
    returnUrl: validReturnUrl(input.returnUrl),
    allowTargets: [stakeTokenAddr, poolAddr],
    attribute: false,
    meta,
    extra: {
      pool: serializePool(pool),
      amount: amount.toString(),
      amountFormatted: unitsDisplay(amount, pool.stakeToken.decimals),
      stakeToken: pool.stakeToken,
    },
  });
}

// ---------------------------------------------------------------- unstake

export async function prepareUnstake(
  ctx: Ctx,
  input: Record<string, unknown>,
  meta: Meta,
  deps: StakingDeps = {},
): Promise<Record<string, unknown>> {
  const from = reqAddress(input, 'from');
  const pool = await resolvePool(ctx, input.pool, deps);
  const poolAddr = pool.address as `0x${string}`;
  const all = input.all === true;

  const positions = await readPositions(ctx, [pool], from, deps);
  const pos = positions.get(pool.address.toLowerCase()) ?? { shares: 0n, stakedAmount: 0n, earnedGross: 0n, earnedNet: 0n };
  if (pos.shares === 0n) {
    throw new ApiError(409, 'nothing_staked', `This wallet has no stake in "${pool.name}" — nothing to withdraw.`, { pool: pool.address });
  }

  let shares: bigint;
  let amountDesc: string;
  if (all) {
    shares = pos.shares;
    amountDesc = `${unitsDisplay(pos.stakedAmount, pool.stakeToken.decimals)} ${pool.stakeToken.symbol} (everything staked)`;
  } else if (input.shares !== undefined && input.shares !== '') {
    // Exact shares, in base units — what the contract takes.
    const raw = typeof input.shares === 'number' ? String(input.shares) : typeof input.shares === 'string' ? input.shares.trim() : '';
    if (!/^\d{1,40}$/.test(raw)) throw new ApiError(400, 'invalid_params', 'shares must be a whole number of base units as a decimal string.', { field: 'shares' });
    shares = BigInt(raw);
    if (shares <= 0n) throw new ApiError(400, 'invalid_params', 'shares must be above zero.', { field: 'shares' });
    if (shares > pos.shares) {
      throw new ApiError(409, 'insufficient_balance',
        `This wallet has ${unitsDisplay(pos.stakedAmount, pool.stakeToken.decimals)} ${pool.stakeToken.symbol} staked (${pos.shares.toString()} shares) — that is more than the stake.`,
        { shares: pos.shares.toString(), requested: shares.toString() });
    }
    amountDesc = `${unitsDisplay(shares, pool.stakeToken.decimals)} ${pool.stakeToken.symbol} (about — shares convert at the pool\u2019s current ratio)`;
  } else {
    const amount = parseTokenAmount(input.amount, pool.stakeToken.decimals, 'amount');
    if (amount > pos.stakedAmount) {
      throw new ApiError(409, 'insufficient_balance',
        `This wallet has ${unitsDisplay(pos.stakedAmount, pool.stakeToken.decimals)} ${pool.stakeToken.symbol} staked — that is more than the stake.`,
        { staked: pos.stakedAmount.toString(), requested: amount.toString() });
    }
    // Same conversion as the site's unstake panel: proportional shares.
    shares = amount >= pos.stakedAmount ? pos.shares : (amount * pos.shares) / pos.stakedAmount;
    if (shares <= 0n) throw new ApiError(400, 'invalid_params', 'That amount is too small to withdraw from this pool.', { field: 'amount' });
    amountDesc = `${unitsDisplay(amount, pool.stakeToken.decimals)} ${pool.stakeToken.symbol}`;
  }

  const withdrawData = encodeFunctionData({ abi: stakingPoolAbi, functionName: 'withdraw', args: [shares] });
  try {
    await ctx.client.call({ account: from as `0x${string}`, to: poolAddr, data: withdrawData });
  } catch (err) {
    const name = decodePoolRevert(err);
    if (name !== null) {
      throw new ApiError(422, 'simulation_reverted', `The withdraw would revert (${POOL_REVERT_TEXT[name] ?? name}). Nothing was signed.`, { simulation: { success: false, reason: POOL_REVERT_TEXT[name] ?? name } });
    }
    throw new ApiError(503, 'rpc_unavailable', 'The chain data source did not answer the withdraw simulation. Try again.');
  }

  return finishPrepared(ctx, {
    action: 'stake-unstake',
    // `all` rebuilds against the live share balance at sign time; otherwise
    // the link carries the exact share count prepared now.
    signParams: all ? { pool: pool.address, all: true } : { pool: pool.address, amt: shares.toString() },
    from: from as `0x${string}`,
    steps: [{
      kind: 'withdraw',
      description: `Withdraw ${amountDesc} from "${pool.name}"`,
      to: poolAddr,
      data: withdrawData,
      value: 0n,
      // Already simulated above; the wallet re-simulates at signing.
      simulate: false,
    }],
    summary: {
      headline: `Withdraw ${amountDesc} from "${pool.name}"`,
      lines: [
        `Pool: ${pool.address} (${pool.name}).`,
        `Withdrawing principal only — ${unitsDisplay(pos.earnedNet, pool.rewardToken.decimals)} ${pool.rewardToken.symbol} in pending rewards stays in the pool. Claim it separately with polypad_stake_claim.`,
        `No lock or waiting period on this pool — the withdrawal is immediate once signed.`,
      ],
      youPay: 'Nothing — this returns staked tokens to the wallet',
      risks: [
        NO_INDEPENDENT_REVIEW_LINE,
        'Withdrawing stops rewards on the withdrawn part from the moment the transaction lands.',
      ],
    },
    returnUrl: validReturnUrl(input.returnUrl),
    allowTargets: [poolAddr],
    attribute: false,
    meta,
    extra: {
      pool: serializePool(pool),
      shares: shares.toString(),
      stakedAmount: pos.stakedAmount.toString(),
      pendingRewardsNet: pos.earnedNet.toString(),
    },
  });
}

// ---------------------------------------------------------------- claim

export async function prepareClaim(
  ctx: Ctx,
  input: Record<string, unknown>,
  meta: Meta,
  deps: StakingDeps = {},
): Promise<Record<string, unknown>> {
  const from = reqAddress(input, 'from');
  const pool = await resolvePool(ctx, input.pool, deps);
  const poolAddr = pool.address as `0x${string}`;

  const positions = await readPositions(ctx, [pool], from, deps);
  const pos = positions.get(pool.address.toLowerCase()) ?? { shares: 0n, stakedAmount: 0n, earnedGross: 0n, earnedNet: 0n };
  if (pos.earnedGross === 0n) {
    throw new ApiError(409, 'rewards_pending_zero',
      `No rewards are pending in "${pool.name}" for this wallet right now — nothing to claim.`,
      { pool: pool.address });
  }
  const fee = pos.earnedGross - pos.earnedNet;

  const claimData = encodeFunctionData({ abi: stakingPoolAbi, functionName: 'claim' });
  try {
    await ctx.client.call({ account: from as `0x${string}`, to: poolAddr, data: claimData });
  } catch (err) {
    const name = decodePoolRevert(err);
    if (name !== null) {
      throw new ApiError(422, 'simulation_reverted', `The claim would revert (${POOL_REVERT_TEXT[name] ?? name}). Nothing was signed.`, { simulation: { success: false, reason: POOL_REVERT_TEXT[name] ?? name } });
    }
    throw new ApiError(503, 'rpc_unavailable', 'The chain data source did not answer the claim simulation. Try again.');
  }

  return finishPrepared(ctx, {
    action: 'stake-claim',
    signParams: { pool: pool.address },
    from: from as `0x${string}`,
    steps: [{
      kind: 'claim',
      description: `Claim ${unitsDisplay(pos.earnedNet, pool.rewardToken.decimals)} ${pool.rewardToken.symbol} in rewards from "${pool.name}"`,
      to: poolAddr,
      data: claimData,
      value: 0n,
      // Already simulated above; the wallet re-simulates at signing.
      simulate: false,
    }],
    summary: {
      headline: `Claim ${unitsDisplay(pos.earnedNet, pool.rewardToken.decimals)} ${pool.rewardToken.symbol} in rewards from "${pool.name}"`,
      lines: [
        `Pool: ${pool.address} (${pool.name}).`,
        `Earned: ${unitsDisplay(pos.earnedGross, pool.rewardToken.decimals)} ${pool.rewardToken.symbol} gross, minus the ${pool.claimFeeBps / 100}% claim fee (${unitsDisplay(fee, pool.rewardToken.decimals)} ${pool.rewardToken.symbol}) = ${unitsDisplay(pos.earnedNet, pool.rewardToken.decimals)} ${pool.rewardToken.symbol} to the wallet.`,
        `The stake itself stays in the pool — this claims rewards only.`,
      ],
      youReceiveAtLeast: `${unitsDisplay(pos.earnedNet, pool.rewardToken.decimals)} ${pool.rewardToken.symbol}`,
      fees: { claimFeeBps: pool.claimFeeBps, claimFeePercent: pool.claimFeeBps / 100, feeAmount: fee.toString() },
      risks: [
        NO_INDEPENDENT_REVIEW_LINE,
        'The claim fee is taken from the rewards at claim time — the net figure above is what lands in the wallet.',
      ],
    },
    returnUrl: validReturnUrl(input.returnUrl),
    allowTargets: [poolAddr],
    attribute: false,
    meta,
    extra: {
      pool: serializePool(pool),
      earnedGross: pos.earnedGross.toString(),
      earnedNet: pos.earnedNet.toString(),
      fee: fee.toString(),
    },
  });
}

// ---------------------------------------------------------------- create pool

const strField = (input: Record<string, unknown>, field: string, max: number): string => {
  const v = input[field];
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
};

export async function prepareCreatePool(
  ctx: Ctx,
  input: Record<string, unknown>,
  meta: Meta,
  deps: StakingDeps = {},
): Promise<Record<string, unknown>> {
  const from = reqAddress(input, 'from');
  const stakeTokenAddr = reqAddress(input, 'stakeToken');
  const rewardTokenAddr = reqAddress(input, 'rewardToken');
  const name = strField(input, 'name', MAX_NAME_LEN + 1);
  const description = strField(input, 'description', MAX_DESC_LEN + 1);
  if (!name) throw new ApiError(400, 'invalid_params', 'Give the pool a name.', { field: 'name' });
  if (name.length > MAX_NAME_LEN) throw new ApiError(400, 'invalid_params', `The pool name must be at most ${MAX_NAME_LEN} characters.`, { field: 'name' });
  if (description.length > MAX_DESC_LEN) throw new ApiError(400, 'invalid_params', `The description must be at most ${MAX_DESC_LEN} characters.`, { field: 'description' });

  // Both tokens must be readable ERC-20s, or the factory call would revert.
  const tokenMetaFn = deps.tokenMetaFn ?? ((a: string) => readTokenMetaLive(ctx, a));
  let stakeMeta: PoolToken;
  let rewardMeta: PoolToken;
  try {
    [stakeMeta, rewardMeta] = await Promise.all([tokenMetaFn(stakeTokenAddr), tokenMetaFn(rewardTokenAddr)]);
  } catch {
    throw new ApiError(503, 'rpc_unavailable', 'Could not read the token details right now. Try again.');
  }
  if (stakeMeta.symbol === 'n/a') {
    throw new ApiError(400, 'invalid_params', `${stakeTokenAddr} does not look like a token — its symbol could not be read.`, { field: 'stakeToken' });
  }
  if (rewardMeta.symbol === 'n/a') {
    throw new ApiError(400, 'invalid_params', `${rewardTokenAddr} does not look like a token — its symbol could not be read.`, { field: 'rewardToken' });
  }

  const rewardAmount = parseTokenAmount(input.rewardAmount, rewardMeta.decimals, 'rewardAmount');
  if (rewardAmount > (1n << 128n) - 1n) {
    throw new ApiError(400, 'invalid_params', 'rewardAmount is too large for the factory (above 2^128 - 1 base units).', { field: 'rewardAmount' });
  }
  const durationDaysRaw = input.durationDays;
  const durationDays = typeof durationDaysRaw === 'string' ? Number(durationDaysRaw) : durationDaysRaw;
  if (typeof durationDays !== 'number' || !Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650) {
    throw new ApiError(400, 'invalid_params', 'durationDays must be a whole number of days, 1 to 3650 (10 years).', { field: 'durationDays' });
  }
  const duration = BigInt(durationDays) * 86_400n;
  if (duration < BigInt(MIN_DURATION_SEC) || duration > BigInt(MAX_DURATION_SEC)) {
    throw new ApiError(400, 'invalid_params', `The duration must be ${MIN_DURATION_SEC / 86_400} to ${MAX_DURATION_SEC / 86_400} days.`, { field: 'durationDays' });
  }
  const claimFeeBps = input.claimFeeBps === undefined || input.claimFeeBps === '' ? MIN_CLAIM_FEE_BPS : Number(input.claimFeeBps);
  if (!Number.isInteger(claimFeeBps) || claimFeeBps < MIN_CLAIM_FEE_BPS || claimFeeBps > MAX_CLAIM_FEE_BPS) {
    throw new ApiError(400, 'invalid_params', `claimFeeBps must be ${MIN_CLAIM_FEE_BPS} to ${MAX_CLAIM_FEE_BPS} (a ${MIN_CLAIM_FEE_BPS / 100}% to ${MAX_CLAIM_FEE_BPS / 100}% claim fee).`, { field: 'claimFeeBps' });
  }
  const maxRaw = input.maxTotalStake;
  const maxTotalStake = maxRaw === undefined || maxRaw === '' || maxRaw === 0 || maxRaw === '0' || maxRaw === '0.0'
    ? 0n
    : parseTokenAmount(maxRaw, stakeMeta.decimals, 'maxTotalStake');

  // Start time: ISO date, or omit for "now". The contract clamps a past
  // start to now and refuses anything more than a year out.
  const nowSec = Math.floor(Date.now() / 1000);
  let startTime = BigInt(nowSec);
  const startRaw = strField(input, 'startTime', 40);
  if (startRaw) {
    const d = new Date(startRaw);
    if (Number.isNaN(d.getTime())) throw new ApiError(400, 'invalid_params', 'startTime must be an ISO date, e.g. 2026-12-10T00:00:00Z. Omit it to start now.', { field: 'startTime' });
    const sec = Math.floor(d.getTime() / 1000);
    if (sec > nowSec + MAX_START_AHEAD_SEC) {
      throw new ApiError(400, 'invalid_params', 'startTime must be within a year from now.', { field: 'startTime' });
    }
    startTime = BigInt(Math.max(sec, nowSec));
  }

  // The factory pulls the full reward amount from the creator in the same
  // transaction, so the creator must hold it and have approved the factory.
  const rewardBalance = await readTokenBalance(ctx, rewardTokenAddr, from);
  if (rewardBalance < rewardAmount) {
    throw new ApiError(409, 'insufficient_balance',
      `The wallet holds ${unitsDisplay(rewardBalance, rewardMeta.decimals)} ${rewardMeta.symbol} but creating this pool needs ${unitsDisplay(rewardAmount, rewardMeta.decimals)} in rewards — fund it first, then create the pool.`,
      { balance: rewardBalance.toString(), needed: rewardAmount.toString() });
  }
  const allowance = await readTokenAllowance(ctx, rewardTokenAddr, from, NEW_FACTORY);
  const steps: { kind: string; description: string; to: `0x${string}`; data: Hex; value: bigint; simulate: boolean }[] = [];
  if (allowance < rewardAmount) {
    steps.push({
      kind: 'approve',
      description: `Approve the staking factory to pull ${unitsDisplay(rewardAmount, rewardMeta.decimals)} ${rewardMeta.symbol} for the pool rewards`,
      to: rewardTokenAddr as `0x${string}`,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [NEW_FACTORY, rewardAmount] }),
      value: 0n,
      simulate: true,
    });
  }
  steps.push({
    kind: 'create-pool',
    description: `Create the "${name}" staking pool: stake ${stakeMeta.symbol}, earn ${rewardMeta.symbol}, ${unitsDisplay(rewardAmount, rewardMeta.decimals)} ${rewardMeta.symbol} over ${durationDays} days`,
    to: NEW_FACTORY,
    data: encodeFunctionData({
      abi: factoryAbi,
      functionName: 'createPool',
      args: [stakeTokenAddr as `0x${string}`, rewardTokenAddr as `0x${string}`, rewardAmount, startTime, duration, maxTotalStake, BigInt(claimFeeBps), name, description],
    }),
    value: 0n,
    // Depends on the approve landing first, and the new pool address only
    // exists after the transaction — the wallet simulates it at signing.
    simulate: false,
  });

  return finishPrepared(ctx, {
    action: 'stake-create-pool',
    // Short link params (mapped back in app/sign/_lib/link.ts). Decimal
    // amounts, not base units — parseUnits is deterministic, so the
    // rebuild is byte-identical. stt is the exact start time used (the
    // contract clamps a past start to now, so the link must carry the
    // clamped value, not the caller's original).
    signParams: {
      st: stakeTokenAddr, rt: rewardTokenAddr,
      ramt: formatUnits(rewardAmount, rewardMeta.decimals), d: durationDays,
      fee: claimFeeBps, n: name,
      stt: new Date(Number(startTime) * 1000).toISOString(),
      desc: description || undefined,
      cap: maxTotalStake === 0n ? undefined : formatUnits(maxTotalStake, stakeMeta.decimals),
    },
    from: from as `0x${string}`,
    steps,
    summary: {
      headline: `Create the "${name}" staking pool`,
      lines: [
        `Stake token: ${stakeMeta.symbol} (${stakeTokenAddr}). Reward token: ${rewardMeta.symbol} (${rewardTokenAddr}).`,
        `Rewards: ${unitsDisplay(rewardAmount, rewardMeta.decimals)} ${rewardMeta.symbol} paid out over ${durationDays} days from ${new Date(Number(startTime) * 1000).toISOString().slice(0, 10)}.`,
        `Claim fee: ${claimFeeBps / 100}% on rewards when stakers claim (30% of that fee goes to the platform). Cap: ${maxTotalStake === 0n ? 'no cap on total staked' : `${unitsDisplay(maxTotalStake, stakeMeta.decimals)} ${stakeMeta.symbol}`}.`,
        `The new pool appears on the staking page automatically — the page reads the pool list from the factory, so there is nothing else to register. The pool address comes from the PoolCreated event once the transaction confirms.`,
      ],
      youPay: `${unitsDisplay(rewardAmount, rewardMeta.decimals)} ${rewardMeta.symbol} (moved into the new pool as its rewards when you sign)`,
      fees: { claimFeeBps, claimFeePercent: claimFeeBps / 100 },
      risks: [
        NO_INDEPENDENT_REVIEW_LINE,
        'The rewards leave your wallet into the pool when you sign and pay out to stakers over the duration — they cannot be pulled back out early. After the pool ends, only rewards that were never allocated can be recovered by the creator.',
        'Pool terms (tokens, rewards, duration, fee) cannot be changed after creation. Check them before signing.',
        'Reward figures for stakers are live on-chain readings once the pool is live — nothing here promises a return.',
      ],
    },
    warnings: allowance < rewardAmount
      ? undefined
      : [`The factory already has a ${unitsDisplay(allowance, rewardMeta.decimals)} ${rewardMeta.symbol} allowance from this wallet, so no approve step is needed.`],
    returnUrl: validReturnUrl(input.returnUrl),
    allowTargets: [rewardTokenAddr as `0x${string}`, NEW_FACTORY],
    attribute: false,
    meta,
    extra: {
      factory: NEW_FACTORY,
      stakeToken: stakeMeta,
      rewardToken: rewardMeta,
      rewardAmount: rewardAmount.toString(),
      startTime: Number(startTime),
      durationDays,
      durationSeconds: Number(duration),
      maxTotalStake: maxTotalStake.toString(),
      claimFeeBps,
      name,
      description,
      note: 'The new pool address is only known after the transaction confirms — read it from the PoolCreated event, or list the pools with polypad_stake_positions.',
    },
  });
}
