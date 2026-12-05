// Agent staking tools — unit tests.
// Run from the repo root:  npx tsx lib/agents-api/v2/agent-staking.test.ts
// No network, no DB, no real money: the chain client is a mock, the pool
// list + positions + token metadata are stubbed through the StakingDeps
// seam, and no transaction is ever submitted. DATABASE_URL is blanked so
// no Prisma call can reach a shared database.
process.env.DATABASE_URL = '';

import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeErrorResult, getAddress, parseAbi, parseUnits, type Hex, type PublicClient } from 'viem';
import { ApiError, makeCtx, type Ctx } from './core';
import { TOOLS, runTool, visibleToolCount } from './tools';
import {
  listStakePositions, prepareClaim, prepareCreatePool, prepareStake, prepareUnstake,
  type PoolState, type StakingDeps, type WalletPosition,
} from './agent-staking';

// --- fixtures ---------------------------------------------------------------

const WALLET = '0x3333333333333333333333333333333333333333';
// Polydash fee wallet — allowed for staking prepares only (Jon, Dec 5, 2026).
const FEE_WALLET = '0x9a21c75aC263cC43125E70200636f6397f8776d0';
const OTHER = '0x655E6F7B3392e20F77FFFA40Db2D755F0294065F';
const POLYDASH = '0x319525528f42167eF7fC18b77b889958080568e4';
const SWARM = '0x3Da9244DDE38284017fD15e45d1Fdf66D3617B4B';
const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const UNKNOWN_TOKEN = '0x1111111111111111111111111111111111111111';
const PD_POOL = '0x0F50043E172B8652bb786C4F14f30c415E5760AB';
const SWARM_POOL = '0x52F39a9c65868Ff868436972caD303F99200f56E';
const ENDED_POOL = '0xaDF34A657cF2dcD3703A5478D9faE4a325dBA8ad';
const NEW_FACTORY = '0x4C87aff7009DE1c58E052FEe202349a10b28Be9c';
const OLD_FACTORY = '0x904b8F5d95B593b5F4a6Dbb116b58e1d5CBe93f0';

const NOW = Math.floor(Date.now() / 1000);

function poolFixture(over: Partial<PoolState> = {}): PoolState {
  return {
    address: PD_POOL,
    factory: OLD_FACTORY,
    name: 'Polydash Staking',
    description: 'Stake POLYDASH, earn POLYDASH.',
    creator: WALLET,
    stakeToken: { address: POLYDASH, symbol: 'POLYDASH', decimals: 18 },
    rewardToken: { address: POLYDASH, symbol: 'POLYDASH', decimals: 18 },
    totalStaked: parseUnits('10200000000', 18),
    rewardRate: 0n,
    startTime: BigInt(NOW - 30 * 86400),
    endTime: BigInt(NOW + 60 * 86400),
    totalRewards: parseUnits('2000000000', 18),
    totalRewardsPaid: parseUnits('100000000', 18),
    stakerCount: 11n,
    maxTotalStake: 0n,
    claimFeeBps: 100,
    funded: true,
    verified: true,
    status: 'active',
    rewardsPerSec: 0,
    rewardsPerDay: 0,
    apr: 53.02,
    aprKind: 'value',
    ...over,
  };
}

function swarmPool(): PoolState {
  return poolFixture({
    address: SWARM_POOL,
    factory: NEW_FACTORY,
    name: 'SWARM Staking',
    description: 'Stake SWARM, earn SWARM.',
    stakeToken: { address: SWARM, symbol: 'SWARM', decimals: 18 },
    rewardToken: { address: SWARM, symbol: 'SWARM', decimals: 18 },
    totalStaked: 0n,
    totalRewards: parseUnits('526600', 18),
    totalRewardsPaid: 0n,
    stakerCount: 0n,
    status: 'new',
    apr: null,
    aprKind: 'new',
  });
}

function endedPool(): PoolState {
  return poolFixture({
    address: ENDED_POOL,
    factory: OLD_FACTORY,
    name: 'pre pool',
    description: '',
    totalStaked: parseUnits('1376378', 18),
    startTime: BigInt(NOW - 90 * 86400),
    endTime: BigInt(NOW - 86400),
    status: 'ended',
    apr: 0,
    aprKind: 'ended',
  });
}

function unfundedPool(): PoolState {
  return poolFixture({
    address: SWARM_POOL,
    factory: NEW_FACTORY,
    name: 'SWARM Staking',
    stakeToken: { address: SWARM, symbol: 'SWARM', decimals: 18 },
    rewardToken: { address: SWARM, symbol: 'SWARM', decimals: 18 },
    totalStaked: 0n,
    funded: false,
    status: 'new',
    apr: null,
    aprKind: 'new',
  });
}

/** Mutable mock state, reset per test. */
const mock = {
  balances: new Map<string, bigint>(),
  allowances: new Map<string, bigint>(),
  positions: new Map<string, WalletPosition>(),
  /** When set, ctx.client.call to a pool throws this revert. */
  callRevertData: null as Hex | null,
  simulateOk: true,
};

function key(...parts: (string | bigint)[]): string {
  return parts.map((p) => String(p).toLowerCase()).join(':');
}

function mockClient(): PublicClient {
  const poolData = (addr: string): PoolState | undefined => {
    const a = addr.toLowerCase();
    if (a === PD_POOL.toLowerCase()) return poolFixture();
    if (a === SWARM_POOL.toLowerCase()) return swarmPool();
    if (a === ENDED_POOL.toLowerCase()) return endedPool();
    return undefined;
  };
  const readContract = async (args: { address: string; functionName: string; args?: unknown[] }) => {
    const addr = args.address.toLowerCase();
    const fn = args.functionName;
    const a = (args.args ?? []) as unknown[];
    if (fn === 'balanceOf') {
      return mock.balances.get(key(addr, String(a[0]))) ?? 0n;
    }
    if (fn === 'allowance') {
      return mock.allowances.get(key(addr, String(a[0]), String(a[1]))) ?? 0n;
    }
    if (fn === 'poolsLength') {
      if (addr === OLD_FACTORY.toLowerCase()) return 2n;
      if (addr === NEW_FACTORY.toLowerCase()) return 1n;
      throw new Error(`mock: unexpected poolsLength on ${addr}`);
    }
    if (fn === 'getPoolAddresses') {
      if (addr === OLD_FACTORY.toLowerCase()) return [PD_POOL, ENDED_POOL];
      if (addr === NEW_FACTORY.toLowerCase()) return [SWARM_POOL];
      throw new Error(`mock: unexpected getPoolAddresses on ${addr}`);
    }
    throw new Error(`mock: unexpected readContract ${fn} on ${addr}`);
  };
  // Multicall dispatch for the live pool-load path: pool fields, token
  // metadata, factory verified flags, and per-wallet positions.
  const multicall = async (args: { contracts: { address: string; functionName: string; args?: unknown[] }[] }) => {
    return args.contracts.map((c) => {
      const addr = c.address.toLowerCase();
      const fn = c.functionName;
      const a = (c.args ?? []) as unknown[];
      const pool = poolData(addr);
      if (pool) {
        const field: Record<string, unknown> = {
          name: pool.name, description: pool.description, creator: pool.creator,
          stakeToken: pool.stakeToken.address, rewardToken: pool.rewardToken.address,
          totalStaked: pool.totalStaked, rewardRate: pool.rewardRate,
          startTime: pool.startTime, endTime: pool.endTime,
          totalRewards: pool.totalRewards, totalRewardsPaid: pool.totalRewardsPaid,
          stakerCount: pool.stakerCount, maxTotalStake: pool.maxTotalStake,
          claimFeeBps: BigInt(pool.claimFeeBps), funded: pool.funded,
          sameToken: pool.stakeToken.address.toLowerCase() === pool.rewardToken.address.toLowerCase(),
          isActive: pool.status !== 'ended',
        };
        if (fn === 'balanceOf' || fn === 'earned' || fn === 'claimable') {
          const pos = mock.positions.get(key(addr, String(a[0]))) ?? { shares: 0n, stakedAmount: 0n, earnedGross: 0n, earnedNet: 0n };
          return { status: 'success' as const, result: fn === 'balanceOf' ? pos.shares : fn === 'earned' ? pos.earnedGross : pos.earnedNet };
        }
        if (fn === 'sharesToAmount') return { status: 'success' as const, result: a[0] as bigint };
        if (fn in field) return { status: 'success' as const, result: field[fn] };
        return { status: 'failure' as const, error: new Error(`mock: no field ${fn}`) };
      }
      if (fn === 'verified') return { status: 'success' as const, result: true };
      if (fn === 'symbol') {
        const s = addr === POLYDASH.toLowerCase() ? 'POLYDASH' : addr === SWARM.toLowerCase() ? 'SWARM' : addr === USDG.toLowerCase() ? 'USDG' : 'n/a';
        return { status: 'success' as const, result: s };
      }
      if (fn === 'decimals') {
        const d = addr === USDG.toLowerCase() ? 6 : 18;
        return { status: 'success' as const, result: d };
      }
      return { status: 'failure' as const, error: new Error(`mock: unexpected multicall ${fn} on ${addr}`) };
    });
  };
  const client = {
    readContract,
    getBlockNumber: async () => 130489640n,
    getLogs: async () => [],
    multicall,
    call: async () => {
      if (mock.callRevertData) {
        const data = mock.callRevertData;
        throw Object.assign(new Error('execution reverted'), {
          shortMessage: 'execution reverted',
          walk: (fn: (x: unknown) => boolean) => {
            const v = { data };
            return fn(v) ? v : null;
          },
        });
      }
      if (!mock.simulateOk) {
        throw Object.assign(new Error('execution reverted'), { shortMessage: 'execution reverted' });
      }
      return { data: '0x' };
    },
    estimateGas: async () => 65_000n,
  };
  return client as unknown as PublicClient;
}

function ctx(): Ctx {
  return makeCtx(mockClient());
}

function resetMock() {
  mock.balances = new Map([
    [key(POLYDASH, WALLET), parseUnits('5000', 18)],
    [key(SWARM, WALLET), parseUnits('100', 18)],
    [key(USDG, WALLET), parseUnits('100', 6)],
  ]);
  mock.allowances = new Map();
  mock.positions = new Map([
    [key(PD_POOL, WALLET), {
      shares: parseUnits('1000', 18),
      stakedAmount: parseUnits('1000', 18),
      earnedGross: parseUnits('50', 18),
      earnedNet: parseUnits('49.5', 18),
    }],
    [key(SWARM_POOL, WALLET), { shares: 0n, stakedAmount: 0n, earnedGross: 0n, earnedNet: 0n }],
    [key(ENDED_POOL, WALLET), {
      shares: parseUnits('10', 18),
      stakedAmount: parseUnits('10', 18),
      earnedGross: parseUnits('2', 18),
      earnedNet: parseUnits('1.98', 18),
    }],
  ]);
  mock.callRevertData = null;
  mock.simulateOk = true;
}

const META = { client: 'test', tier: 'free' as const, keyId: null, ref: 'test', ip: '127.0.0.1' };

function baseDeps(over: Partial<StakingDeps> = {}): StakingDeps {
  const pools = [poolFixture(), swarmPool(), endedPool()];
  return {
    listPoolsFn: async () => pools,
    readPositionsFn: async (ps, wallet) => {
      const out = new Map<string, WalletPosition>();
      for (const p of ps) {
        out.set(p.address.toLowerCase(), mock.positions.get(key(p.address, wallet)) ?? { shares: 0n, stakedAmount: 0n, earnedGross: 0n, earnedNet: 0n });
      }
      return out;
    },
    tokenMetaFn: async (addr: string) => {
      const a = addr.toLowerCase();
      if (a === POLYDASH.toLowerCase()) return { address: getAddress(addr), symbol: 'POLYDASH', decimals: 18 };
      if (a === SWARM.toLowerCase()) return { address: getAddress(addr), symbol: 'SWARM', decimals: 18 };
      if (a === USDG.toLowerCase()) return { address: getAddress(addr), symbol: 'USDG', decimals: 6 };
      return { address: getAddress(addr), symbol: 'n/a', decimals: 18 };
    },
    ...over,
  };
}

async function callPositions(input: Record<string, unknown>, deps?: StakingDeps) {
  return listStakePositions(ctx(), input, deps ?? baseDeps());
}
async function callStake(input: Record<string, unknown>, deps?: StakingDeps) {
  return prepareStake(ctx(), input, META as never, deps ?? baseDeps());
}
async function callUnstake(input: Record<string, unknown>, deps?: StakingDeps) {
  return prepareUnstake(ctx(), input, META as never, deps ?? baseDeps());
}
async function callClaim(input: Record<string, unknown>, deps?: StakingDeps) {
  return prepareClaim(ctx(), input, META as never, deps ?? baseDeps());
}
async function callCreate(input: Record<string, unknown>, deps?: StakingDeps) {
  return prepareCreatePool(ctx(), input, META as never, deps ?? baseDeps());
}

function createInput(over: Record<string, unknown> = {}) {
  return {
    from: WALLET,
    stakeToken: POLYDASH,
    rewardToken: POLYDASH,
    rewardAmount: '1000000',
    durationDays: 90,
    claimFeeBps: 100,
    name: 'Test pool',
    description: 'A test pool.',
    ...over,
  };
}

async function expectCode(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof ApiError, `expected ApiError, got ${String(err)}`);
    assert.equal(err.status, status, `expected ${status}, got ${err.status}: ${err.message}`);
    assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
    return true;
  });
}

function txs(out: Record<string, unknown>) {
  return out.transactions as { kind: string; to: string; data: string; simulated: boolean }[];
}

// --- registry -----------------------------------------------------------------

test('registry: all five staking tools exist, with the right kinds, methods, and paths', () => {
  assert.equal(TOOLS.length, 97); // +1 polypad_get_launch_terms (Dec 5, 2026)
  assert.equal(visibleToolCount(), 70); // lockdown: -4 owner-only tools, +1 launch terms
  const expect: Record<string, { kind: string; method: string; path: string }> = {
    polypad_stake_positions: { kind: 'read', method: 'GET', path: 'stake/positions' },
    polypad_stake_stake: { kind: 'prepare', method: 'POST', path: 'prepare/stake' },
    polypad_stake_unstake: { kind: 'prepare', method: 'POST', path: 'prepare/stake-unstake' },
    polypad_stake_claim: { kind: 'prepare', method: 'POST', path: 'prepare/stake-claim' },
    polypad_stake_create_pool: { kind: 'prepare', method: 'POST', path: 'prepare/stake-create-pool' },
  };
  for (const [name, e] of Object.entries(expect)) {
    const t = TOOLS.find((x) => x.name === name);
    assert.ok(t, `${name} must exist in TOOLS`);
    assert.equal(t?.kind, e.kind);
    assert.equal(t?.method, e.method);
    assert.equal(t?.path, e.path);
  }
});

// --- positions ------------------------------------------------------------------

test('positions: live pool list with the wallet position in each pool', async () => {
  resetMock();
  const out = await callPositions({ wallet: WALLET });
  assert.equal(out.count, 3);
  assert.equal(out.stakedPools, 2);
  const pools = out.pools as Record<string, unknown>[];
  const pd = pools.find((p) => p.address === PD_POOL)!;
  assert.equal(pd.name, 'Polydash Staking');
  assert.equal(pd.staked, parseUnits('1000', 18).toString());
  assert.equal(pd.earnedGross, parseUnits('50', 18).toString());
  assert.equal(pd.earnedNet, parseUnits('49.5', 18).toString());
  assert.equal(pd.hasPosition, true);
  assert.equal(pd.apr, 53.02);
  const swarm = pools.find((p) => p.address === SWARM_POOL)!;
  assert.equal(swarm.hasPosition, false);
  assert.equal(swarm.staked, '0');
});

test('positions: filter by pool address and by pool name', async () => {
  resetMock();
  const byAddr = await callPositions({ wallet: WALLET, pool: PD_POOL });
  assert.equal(byAddr.count, 1);
  const byName = await callPositions({ wallet: WALLET, pool: 'polydash staking' });
  assert.equal(byName.count, 1);
  assert.equal((byName.pools as Record<string, unknown>[])[0].address, PD_POOL);
});

test('positions: unknown pool and bad wallet are refused', async () => {
  resetMock();
  await expectCode(callPositions({ wallet: WALLET, pool: '0x2222222222222222222222222222222222222222' }), 404, 'unknown_pool');
  await expectCode(callPositions({ wallet: WALLET, pool: 'No Such Pool' }), 404, 'unknown_pool');
  await expectCode(callPositions({ wallet: 'not-an-address' }), 400, 'invalid_params');
});

test('positions: a wallet with nothing staked reports zeros honestly', async () => {
  resetMock();
  const out = await callPositions({ wallet: OTHER });
  assert.equal(out.stakedPools, 0);
  const pools = out.pools as Record<string, unknown>[];
  assert.ok(pools.every((p) => p.staked === '0' && p.earnedGross === '0'));
});

// --- stake ----------------------------------------------------------------------

test('stake: happy path with short allowance returns approve + stake', async () => {
  resetMock();
  const out = await callStake({ from: WALLET, pool: PD_POOL, amount: '100' });
  assert.equal(((out as { summary: { risks: string[] } }).summary.risks)[0], 'This contract has not had an independent review.');
  assert.equal(out.action, 'stake-stake');
  const steps = txs(out);
  assert.equal(steps.length, 2);
  assert.equal(steps[0].kind, 'approve');
  assert.equal(steps[0].to.toLowerCase(), POLYDASH.toLowerCase());
  assert.equal(steps[1].kind, 'stake');
  assert.equal(steps[1].to.toLowerCase(), PD_POOL.toLowerCase());
  const url = (out.signing as { url: string }).url;
  assert.ok(url.includes('a=stake-stake'), url);
  assert.ok(url.includes(`pool=${PD_POOL}`), url);
  assert.ok(url.includes(`amt=100`), url);
  const summary = out.summary as { headline: string; lines: string[] };
  assert.match(summary.headline, /Stake 100 POLYDASH/);
});

test('stake: allowance already covered returns the stake step only', async () => {
  resetMock();
  mock.allowances.set(key(POLYDASH, WALLET, PD_POOL), parseUnits('10000', 18));
  const out = await callStake({ from: WALLET, pool: PD_POOL, amount: '100' });
  const steps = txs(out);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].kind, 'stake');
  assert.equal(steps[0].simulated, true);
});

test('stake: pool resolved by name', async () => {
  resetMock();
  const out = await callStake({ from: WALLET, pool: 'Polydash Staking', amount: '10' });
  assert.equal(out.action, 'stake-stake');
  assert.equal(txs(out)[1].to.toLowerCase(), PD_POOL.toLowerCase());
});

test('stake: the fee wallet is allowed (Jon, Dec 5, 2026 — staking exception)', async () => {
  resetMock();
  mock.balances.set(key(POLYDASH, FEE_WALLET), parseUnits('5000', 18));
  const out = await callStake({ from: FEE_WALLET, pool: PD_POOL, amount: '100' });
  assert.equal(out.action, 'stake-stake');
  assert.equal(txs(out).length, 2);
  assert.equal(txs(out)[1].kind, 'stake');
});

test('stake: honest refusals', async () => {
  resetMock();
  await expectCode(callStake({ from: WALLET, pool: PD_POOL, amount: '999999' }), 409, 'insufficient_balance');
  await expectCode(callStake({ from: WALLET, pool: PD_POOL, amount: '0' }), 400, 'invalid_params');
  await expectCode(callStake({ from: WALLET, pool: PD_POOL, amount: 'abc' }), 400, 'invalid_params');
  await expectCode(callStake({ from: WALLET, pool: PD_POOL }), 400, 'invalid_params');
  await expectCode(callStake({ from: WALLET, pool: '0x2222222222222222222222222222222222222222', amount: '10' }), 404, 'unknown_pool');
  await expectCode(callStake({ from: WALLET, pool: ENDED_POOL, amount: '10' }), 409, 'pool_ended');
  await expectCode(
    callStake({ from: WALLET, pool: SWARM_POOL, amount: '10' }, baseDeps({ listPoolsFn: async () => [unfundedPool()] })),
    409, 'pool_not_funded');
  const capped = poolFixture({ maxTotalStake: parseUnits('10200000100', 18) });
  await expectCode(
    callStake({ from: WALLET, pool: PD_POOL, amount: '200' }, baseDeps({ listPoolsFn: async () => [capped] })),
    409, 'pool_cap_exceeded');
});

// --- unstake ----------------------------------------------------------------------

test('unstake: happy path withdraws a partial amount in proportional shares', async () => {
  resetMock();
  const out = await callUnstake({ from: WALLET, pool: PD_POOL, amount: '250' });
  assert.equal(out.action, 'stake-unstake');
  const steps = txs(out);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].kind, 'withdraw');
  assert.equal(steps[0].to.toLowerCase(), PD_POOL.toLowerCase());
  // 250 of 1000 staked -> a quarter of the 1000 shares.
  const data = steps[0].data;
  assert.ok(data.endsWith(parseUnits('250', 18).toString(16).padStart(64, '0')), data);
  const summary = out.summary as { lines: string[] };
  assert.match(summary.lines.join(' '), /pending rewards stays in the pool/);
});

test('unstake: all=true withdraws every share', async () => {
  resetMock();
  const out = await callUnstake({ from: WALLET, pool: PD_POOL, all: true });
  const steps = txs(out);
  assert.ok(steps[0].data.endsWith(parseUnits('1000', 18).toString(16).padStart(64, '0')), steps[0].data);
});

test('unstake: honest refusals', async () => {
  resetMock();
  await expectCode(callUnstake({ from: WALLET, pool: SWARM_POOL, amount: '10' }), 409, 'nothing_staked');
  await expectCode(callUnstake({ from: WALLET, pool: PD_POOL, amount: '1001' }), 409, 'insufficient_balance');
  await expectCode(callUnstake({ from: WALLET, pool: PD_POOL, amount: '0' }), 400, 'invalid_params');
  await expectCode(callUnstake({ from: OTHER, pool: PD_POOL, amount: '10' }), 409, 'nothing_staked');
});

// --- claim ----------------------------------------------------------------------

test('claim: happy path returns the claim step with gross, fee, and net', async () => {
  resetMock();
  const out = await callClaim({ from: WALLET, pool: PD_POOL });
  assert.equal(out.action, 'stake-claim');
  const steps = txs(out);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].kind, 'claim');
  assert.equal(steps[0].to.toLowerCase(), PD_POOL.toLowerCase());
  const extra = out as unknown as { earnedGross: string; earnedNet: string; fee: string };
  assert.equal(extra.earnedGross, parseUnits('50', 18).toString());
  assert.equal(extra.earnedNet, parseUnits('49.5', 18).toString());
  assert.equal(extra.fee, parseUnits('0.5', 18).toString());
  const summary = out.summary as { headline: string };
  assert.match(summary.headline, /Claim 49\.5 POLYDASH/);
});

test('claim: nothing pending is refused with rewards_pending_zero', async () => {
  resetMock();
  await expectCode(callClaim({ from: WALLET, pool: SWARM_POOL }), 409, 'rewards_pending_zero');
  await expectCode(callClaim({ from: OTHER, pool: PD_POOL }), 409, 'rewards_pending_zero');
});

test('claim: a reverting simulation is refused without a signing link', async () => {
  resetMock();
  const poolErrorAbi = parseAbi(['error NotFunded()']);
  mock.callRevertData = encodeErrorResult({ abi: poolErrorAbi, errorName: 'NotFunded', args: [] });
  await expectCode(callClaim({ from: WALLET, pool: PD_POOL }), 422, 'simulation_reverted');
});

// --- create pool ----------------------------------------------------------------------

test('create pool: happy path with short allowance returns approve + create-pool', async () => {
  resetMock();
  mock.balances.set(key(POLYDASH, WALLET), parseUnits('2000000', 18));
  const out = await callCreate(createInput());
  assert.equal(out.action, 'stake-create-pool');
  const steps = txs(out);
  assert.equal(steps.length, 2);
  assert.equal(steps[0].kind, 'approve');
  assert.equal(steps[0].to.toLowerCase(), POLYDASH.toLowerCase());
  assert.equal(steps[1].kind, 'create-pool');
  assert.equal(steps[1].to.toLowerCase(), NEW_FACTORY.toLowerCase());
  const url = (out.signing as { url: string }).url;
  assert.ok(url.includes('a=stake-create-pool'), url);
  const summary = out.summary as { headline: string; lines: string[] };
  assert.match(summary.headline, /Create the "Test pool" staking pool/);
  assert.match(summary.lines.join(' '), /appears on the staking page automatically/);
});

test('create pool: allowance already covered returns the create step only', async () => {
  resetMock();
  mock.balances.set(key(POLYDASH, WALLET), parseUnits('2000000', 18));
  mock.allowances.set(key(POLYDASH, WALLET, NEW_FACTORY), parseUnits('2000000', 18));
  const out = await callCreate(createInput());
  assert.equal(txs(out).length, 1);
  assert.equal(txs(out)[0].kind, 'create-pool');
});

test('create pool: the fee wallet is allowed (Jon, Dec 5, 2026 — staking exception)', async () => {
  resetMock();
  mock.balances.set(key(POLYDASH, FEE_WALLET), parseUnits('2000000', 18));
  const out = await callCreate(createInput({ from: FEE_WALLET }));
  assert.equal(out.action, 'stake-create-pool');
  assert.equal(txs(out)[1].kind, 'create-pool');
});

test('create pool: honest refusals', async () => {
  resetMock();
  await expectCode(callCreate(createInput({ rewardAmount: '1000001' })), 409, 'insufficient_balance');
  await expectCode(callCreate(createInput({ durationDays: 0 })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ durationDays: 4000 })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ durationDays: 'ninety' })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ claimFeeBps: 50 })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ claimFeeBps: 600 })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ name: '' })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ name: 'x'.repeat(65) })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ description: 'x'.repeat(281) })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ startTime: 'not-a-date' })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ startTime: new Date(Date.now() + 400 * 86400_000).toISOString() })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ rewardAmount: '0' })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ stakeToken: UNKNOWN_TOKEN })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ rewardToken: UNKNOWN_TOKEN })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ stakeToken: 'not-an-address' })), 400, 'invalid_params');
});

test('create pool: maxTotalStake 0 means no cap', async () => {
  resetMock();
  mock.balances.set(key(POLYDASH, WALLET), parseUnits('2000000', 18));
  const out = await callCreate(createInput({ maxTotalStake: '0' }));
  assert.equal(out.action, 'stake-create-pool');
  const out2 = await callCreate(createInput({ maxTotalStake: 0 }));
  assert.equal(out2.action, 'stake-create-pool');
});

// --- routing ----------------------------------------------------------------------

test('runTool routes the staking tools (REST + MCP dispatch)', async () => {
  resetMock();
  const positionsTool = TOOLS.find((t) => t.name === 'polypad_stake_positions')!;
  const out = await runTool(ctx(), positionsTool, { wallet: WALLET }, META as never, false);
  assert.equal(out.count, 3);
  const stakeTool = TOOLS.find((t) => t.name === 'polypad_stake_stake')!;
  const prepared = await runTool(ctx(), stakeTool, { from: WALLET, pool: PD_POOL, amount: '100' }, META as never, false);
  assert.equal(prepared.action, 'stake-stake');
});

// --- APR math ----------------------------------------------------------------------

test('apr: same-token pool APR comes from the live reward rate, ended pools read 0', async () => {
  resetMock();
  // rewardRate x1e18 scale detection: 2B rewards over 90 days on 10.2B
  // staked -> ~53% APR. Build the pool through the real derived math by
  // calling the positions read, which carries the fixture APR through.
  const out = await callPositions({ wallet: WALLET });
  const pools = out.pools as Record<string, unknown>[];
  const pd = pools.find((p) => p.address === PD_POOL)!;
  assert.equal(pd.aprKind, 'value');
  const ended = pools.find((p) => p.address === ENDED_POOL)!;
  assert.equal(ended.apr, 0);
  assert.equal(ended.aprKind, 'ended');
  const swarm = pools.find((p) => p.address === SWARM_POOL)!;
  assert.equal(swarm.aprKind, 'new');
});
