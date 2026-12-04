// Fund invest from earnings: swap USDG -> ETH, then mint fund shares.
// Run from the repo root:  npx tsx lib/agents-api/v2/fund-invest.test.ts
// No network, no DB: global fetch is stubbed (Velora/Kyber quotes) and the
// chain client is a mock serving one raising Polyfund-like fund.
import test from 'node:test';
import assert from 'node:assert/strict';
import { type PublicClient } from 'viem';
import { makeCtx, type Ctx } from './core';
import { jobsNeededForShortfall, prepareFundMintFromEarnings, usdgUnitsForEth } from './fund-invest';

const META = { ip: 'test', client: 'test', tier: 'free' as const, keyId: null, ref: 'test' };
const FUND = '0x7c1d31629ac68aebe83f230edbc7eacfc26285ef';
const FUND_CHECKSUMMED = '0x7C1D31629AC68AebE83F230eDbc7eacFC26285ef'; // what the chain returns; findFund compares case-sensitively against getAddress()
const VAULT = '0xbcC982b6a5AbBbB5d94cce7e772E923F88d29Dd9';
const MANAGER = '0x9a21c75aC263cC43125E70200636f6397f8776d0';
const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const POLYDASH = '0x319525528f42167eF7fC18b77b889958080568e4';
const FEED = '0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9';
const MODULE = '0xb8a927dfd18d87f5a041706b14424cbba59db270';
const VELORA_ROUTER = '0x1111111254EEB25477B68fb85Ed929f73A960582';
const KYBER_ROUTER = '0x41c8f39463a868d3a88af00cd0a1c5df363ea4f2';
const WALLET = '0x1111111111111111111111111111111111111111';
const KEY = '0xC1429efa49BEDd66Ae0770373469Bda956AA9cF2';
const ZERO = '0x0000000000000000000000000000000000000000';

function codeOf(e: unknown): string | undefined {
  return (e as { code?: string })?.code;
}

type MockOpts = {
  usdgBalance?: bigint;
  ethBalance?: bigint;
  allowance?: bigint;
  key?: string;
  allowedFund?: boolean;
  allowedRouter?: boolean;
  ethCapDaily?: bigint;
  usdgCapDaily?: bigint;
  frozen?: boolean;
};

function policyTuple() {
  const p = [KEY, 1803908414n, 0, 0, true] as unknown as { expiry: bigint; exists: boolean };
  p.expiry = 1803908414n;
  p.exists = true;
  return p;
}

function mockClient(opts: MockOpts = {}): PublicClient {
  const usdgBalance = opts.usdgBalance ?? 20_000_000n;
  const ethBalance = opts.ethBalance ?? 2_000_000_000_000_000n;
  const allowance = opts.allowance ?? 0n;
  const key = opts.key ?? ZERO;
  const today = BigInt(Math.floor(Date.now() / 1000 / 86400));
  const readContract = async (args: { address: string; functionName: string; args?: unknown[] }) => {
    const addr = args.address.toLowerCase();
    const fn = args.functionName;
    const a = (args.args ?? []) as unknown[];
    if (fn === 'allFundsLength') return 1n;
    if (addr === USDG.toLowerCase()) {
      if (fn === 'balanceOf') return usdgBalance;
      if (fn === 'allowance') return allowance;
      if (fn === 'decimals') return 6n;
      if (fn === 'symbol') return 'USDG';
    }
    if (addr === FEED.toLowerCase()) {
      if (fn === 'latestRoundData') return [0n, 155467098240n, 0n, 1790000000n, 0n];
      if (fn === 'decimals') return 8n;
    }
    if (addr === MODULE.toLowerCase()) {
      if (fn === 'agentKeyOf') return key;
      if (fn === 'getPolicy') return policyTuple();
      if (fn === 'getPolicyTokens') return [USDG, POLYDASH];
      if (fn === 'frozen') return opts.frozen ?? false;
      if (fn === 'isKeyActive') return true;
      if (fn === 'allowedTargets') {
        const target = String(a[1]).toLowerCase();
        if (target === FUND.toLowerCase()) return opts.allowedFund ?? true;
        if (target === VELORA_ROUTER.toLowerCase() || target === KYBER_ROUTER.toLowerCase()) return opts.allowedRouter ?? true;
        return true;
      }
      if (fn === 'getTokenCaps') {
        const token = String(a[2]).toLowerCase();
        if (token === ZERO) return { daily: opts.ethCapDaily ?? 0n };
        return { daily: opts.usdgCapDaily ?? 100_000_000n };
      }
      if (fn === 'getSpent') return [0n, today];
    }
    throw new Error(`mock: unexpected readContract ${fn} on ${addr}`);
  };
  const multicall = async (args: { contracts: { address: string; functionName: string }[] }) => {
    return args.contracts.map((c) => {
      const fn = c.functionName;
      const v: Record<string, unknown> = {
        allFunds: FUND_CHECKSUMMED,
        name: 'Polydash Growth Fund', symbol: 'PDGFUND', manager: MANAGER, vault: VAULT,
        mintPrice: 10n ** 16n, maxSupply: 200n, totalMinted: 2n, totalBurned: 0n,
        entryFeeBps: 0n, protocolFeeBps: 20n, skinRequired: 10n, managerMinted: 10n,
        publicOpen: true, imageUri: '',
        status: 0n, raiseDeadline: BigInt(Math.floor(Date.now() / 1000) + 7 * 86400),
        templateId: 6n, navPerNft: 9980000000000000n, protectionBits: [0n, 5n, 6n], mandateAssetCount: 0n,
      };
      if (fn in v) return { status: 'success', result: v[fn] };
      return { status: 'failure', error: new Error(`mock: no multicall ${fn}`) };
    });
  };
  return {
    readContract,
    multicall,
    call: async () => ({ data: '0x' }),
    estimateGas: async () => 500000n,
    getBalance: async () => ethBalance,
    simulateContract: async () => { throw new Error('mock: no uniswap pool'); },
  } as unknown as PublicClient;
}

function arbThrowingClient(): PublicClient {
  const boom = async (): Promise<never> => { throw new Error('mock: Arbitrum RPC must not be called (not deployed)'); };
  return { readContract: boom, multicall: boom, call: boom, estimateGas: boom, getBalance: boom } as unknown as PublicClient;
}

function ctx(opts: MockOpts = {}): Ctx {
  return makeCtx(mockClient(opts), { chainClients: new Map([[42161, arbThrowingClient()]]) });
}

// --- fetch stub (Velora wins, Kyber second) ---------------------------------

type FetchCall = { url: string; init?: Record<string, unknown> };
let fetchCalls: FetchCall[] = [];
let fetchImpl: (call: FetchCall) => Promise<{ status: number; text: string }>;

function json(status: number, body: unknown) {
  return Promise.resolve({ status, text: JSON.stringify(body) });
}

function stubFetch() {
  fetchCalls = [];
  (globalThis as Record<string, unknown>).fetch = async (url: string, init?: Record<string, unknown>) => {
    const call = { url, init };
    fetchCalls.push(call);
    const r = await fetchImpl(call);
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: async () => JSON.parse(r.text),
      text: async () => r.text,
    };
  };
}

const origFetch = globalThis.fetch;

test.before(() => { stubFetch(); });
test.after(() => { (globalThis as Record<string, unknown>).fetch = origFetch; });

function aggregatorStubs() {
  fetchImpl = async (call) => {
    const url = call.url;
    if (url.includes('apiv5.paraswap.io/prices')) {
      // USDG -> ETH at $1,554.67/ETH: out wei = amountIn * 1e12 / 1554.67
      const m = url.match(/amount=(\d+)/);
      const amountIn = BigInt(m?.[1] ?? '0');
      const dest = (amountIn * 1_000_000_000_000n * 10000n) / 15546700n;
      return json(200, { priceRoute: { destAmount: dest.toString(), gasCostUSD: '0.01', bestRoute: [] } });
    }
    if (url.includes('apiv5.paraswap.io/transactions/')) {
      return json(200, { to: VELORA_ROUTER, data: `0x12345678${'00'.repeat(32)}` });
    }
    if (url.includes('kyberswap.com') && url.includes('/routes')) {
      const m = url.match(/amountIn=(\d+)/);
      const amountIn = BigInt(m?.[1] ?? '0');
      const dest = (amountIn * 1_000_000_000_000n * 9900n) / 15546700n;
      return json(200, { data: { routeSummary: { amountOut: dest.toString(), gasUsd: '0.02' }, routerAddress: KYBER_ROUTER } });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
}

function txs(r: Record<string, unknown>) {
  return r.transactions as { step: number; kind: string; to: string; value: string; simulated: boolean }[];
}

// --- pure helpers ------------------------------------------------------------

test('usdgUnitsForEth: 0.01 ETH at $1,554.67 rounds up, never short', () => {
  assert.equal(usdgUnitsForEth(10n ** 16n, 155467098240n, 8), 15546710n);
  assert.equal(usdgUnitsForEth(10n ** 16n, 100000000n, 8), 10000n); // 0.01 ETH at $1 = $0.01 = 10,000 USDG units
});

test('jobsNeededForShortfall: $9.75 net per $10 job', () => {
  assert.equal(jobsNeededForShortfall(0n), 0);
  assert.equal(jobsNeededForShortfall(1n), 1);
  assert.equal(jobsNeededForShortfall(9_750_000n), 1);
  assert.equal(jobsNeededForShortfall(9_750_001n), 2);
  assert.equal(jobsNeededForShortfall(19_500_000n), 2);
});

// --- success paths -----------------------------------------------------------

test('plain wallet: approve + swap + mint, mint value is the 0.01 ETH cost', async () => {
  aggregatorStubs();
  const r = await prepareFundMintFromEarnings(ctx(), { from: WALLET, fund: FUND }, META);
  assert.equal(r.ok, true);
  assert.equal(r.action, 'fund-mint-from-earnings');
  const steps = txs(r);
  assert.deepEqual(steps.map((s) => s.kind), ['approve', 'swap', 'fund_mint']);
  assert.equal(steps[2].to.toLowerCase(), FUND);
  assert.equal(steps[2].value, (10n ** 16n).toString());
  assert.equal(steps[2].simulated, false);
  assert.equal(steps[0].simulated, true);
  const signing = r.signing as { url: string };
  assert.match(signing.url, /a=fund-mint-from-earnings/);
  assert.match(signing.url, /fund=0x7c1d31629ac68aebe83f230edbc7eacfc26285ef/i);
  const swap = r.swap as { venue: string; usdgInDisplay: string };
  assert.equal(swap.venue, 'velora');
  assert.match(swap.usdgInDisplay, /USDG/);
  const exec = r.agentExecution as { hasSessionKey: boolean; ready: boolean };
  assert.equal(exec.hasSessionKey, false);
  assert.equal(exec.ready, true);
  const summary = r.summary as { lines: string[] };
  assert.ok(summary.lines.some((l) => l.includes('not promised and not guaranteed')), 'dividends line must disclaim guarantees');
});

test('agent wallet with all gates open: succeeds, session key reported', async () => {
  aggregatorStubs();
  const r = await prepareFundMintFromEarnings(
    ctx({ key: KEY, allowedFund: true, allowedRouter: true, ethCapDaily: 50n * 10n ** 15n }),
    { from: WALLET, fund: FUND }, META,
  );
  assert.equal(r.ok, true);
  const exec = r.agentExecution as { hasSessionKey: boolean; sessionKey: string; ready: boolean; moduleExecute: string };
  assert.equal(exec.hasSessionKey, true);
  assert.equal(exec.sessionKey.toLowerCase(), KEY.toLowerCase());
  assert.equal(exec.ready, true);
  assert.match(exec.moduleExecute, /module\.execute/);
  assert.equal(txs(r).length, 3);
});

test('agent wallet with no gas ETH: prepare still returns, ready false with the gas blocker', async () => {
  aggregatorStubs();
  const r = await prepareFundMintFromEarnings(
    ctx({ key: KEY, ethBalance: 0n, ethCapDaily: 50n * 10n ** 15n }),
    { from: WALLET, fund: FUND }, META,
  );
  assert.equal(r.ok, true);
  const exec = r.agentExecution as { ready: boolean; blockers: string[] };
  assert.equal(exec.ready, false);
  assert.ok(exec.blockers.some((b) => b.includes('gas')), 'gas blocker must be named');
});

// --- refusal paths -----------------------------------------------------------

test('pilot numbers: $9.75 USDG and 0 ETH refuses with jobsNeeded 1', async () => {
  aggregatorStubs();
  const err = await prepareFundMintFromEarnings(
    ctx({ usdgBalance: 9_750_000n, ethBalance: 0n }),
    { from: WALLET, fund: FUND }, META,
  ).then(
    () => { throw new Error('expected refusal'); },
    (e: unknown) => e,
  );
  assert.equal(codeOf(err), 'insufficient_balance');
  assert.equal((err as { extra?: { jobsNeeded?: number } }).extra?.jobsNeeded, 1);
  assert.match((err as Error).message, /more \$10 job/);
});

test('agent wallet, fund not allowlisted: refuses with the owner fix', async () => {
  aggregatorStubs();
  const err = await prepareFundMintFromEarnings(
    ctx({ key: KEY, allowedFund: false, ethCapDaily: 50n * 10n ** 15n }),
    { from: WALLET, fund: FUND }, META,
  ).then(
    () => { throw new Error('expected refusal'); },
    (e: unknown) => e,
  );
  assert.equal(codeOf(err), 'agent_target_not_allowed');
  assert.ok(((err as { extra?: { missingTargets?: string[] } }).extra?.missingTargets ?? []).some((t) => t.toLowerCase() === FUND));
  assert.match((err as Error).message, /setAllowedTarget/);
});

test('agent wallet, ETH cap 0: refuses — the mint sends ETH value', async () => {
  aggregatorStubs();
  const err = await prepareFundMintFromEarnings(
    ctx({ key: KEY, ethCapDaily: 0n }),
    { from: WALLET, fund: FUND }, META,
  ).then(
    () => { throw new Error('expected refusal'); },
    (e: unknown) => e,
  );
  assert.equal(codeOf(err), 'agent_eth_cap_missing');
  assert.match((err as Error).message, /setTokenCaps/);
});

test('agent wallet, USDG cap below the swap amount: refuses', async () => {
  aggregatorStubs();
  const err = await prepareFundMintFromEarnings(
    ctx({ key: KEY, usdgCapDaily: 10_000_000n, ethCapDaily: 50n * 10n ** 15n }),
    { from: WALLET, fund: FUND }, META,
  ).then(
    () => { throw new Error('expected refusal'); },
    (e: unknown) => e,
  );
  assert.equal(codeOf(err), 'amount_exceeds_daily_cap');
});

test('agent wallet frozen: refuses', async () => {
  aggregatorStubs();
  const err = await prepareFundMintFromEarnings(
    ctx({ key: KEY, frozen: true, ethCapDaily: 50n * 10n ** 15n }),
    { from: WALLET, fund: FUND }, META,
  ).then(
    () => { throw new Error('expected refusal'); },
    (e: unknown) => e,
  );
  assert.equal(codeOf(err), 'agent_key_frozen');
});

test('no swap route: refuses, never builds a faked swap', async () => {
  fetchImpl = async () => { throw new Error('down'); };
  const err = await prepareFundMintFromEarnings(ctx(), { from: WALLET, fund: FUND }, META).then(
    () => { throw new Error('expected refusal'); },
    (e: unknown) => e,
  );
  assert.equal(codeOf(err), 'no_swap_route');
});

test('arbitrum: refuses before any chain read', async () => {
  aggregatorStubs();
  const err = await prepareFundMintFromEarnings(ctx(), { from: WALLET, fund: FUND, chain: 'arbitrum' }, META).then(
    () => { throw new Error('expected refusal'); },
    (e: unknown) => e,
  );
  assert.equal(codeOf(err), 'arbitrum_funds_not_deployed');
});
