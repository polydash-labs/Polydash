// Pay another agent — unit tests.
// Run from the repo root:  npx tsx lib/agents-api/v2/pay-agent.test.ts
// No network, no DB, no real money: the chain client is a mock, and no
// transaction is ever submitted. DATABASE_URL is blanked so no Prisma call
// can reach a shared database. The registry/score addresses are set here
// too (the module also falls back to the deployed addresses when .env is
// not loaded).
process.env.DATABASE_URL = '';
process.env.NEXT_PUBLIC_AGENT_REGISTRY_ADDRESS = '0x514e352A12F3DB3d4cA649dD328776390e1725eF';
process.env.NEXT_PUBLIC_AGENT_SCORE_ADDRESS = '0x1F7ebaAf16aEAa2F519D2Cc69B6091f908C6C92b';

import test from 'node:test';
import assert from 'node:assert/strict';
import { getAddress, type PublicClient } from 'viem';
import { prisma } from '@/lib/db';
import { makeCtx, type Ctx } from './core';
import { checksumOf } from './prepared';
import { TOOLS, runTool, visibleTools, visibleToolCount } from './tools';
import {
  isPayAgentTool, payAgentEnabled, preparePayAgent, resolvePayRecipient,
  PAY_AGENT_USDG_CONFIRM, PAY_AGENT_USDG_MAX,
} from './pay-agent';

test.after(async () => {
  await prisma.$disconnect().catch(() => undefined);
});

// --- fixtures ---------------------------------------------------------------

const REGISTRY = '0x514e352A12F3DB3d4cA649dD328776390e1725eF';
const SCORE = '0x1F7ebaAf16aEAa2F519D2Cc69B6091f908C6C92b';
const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const POLYDASH = '0x319525528f42167eF7fC18b77b889958080568e4';
const BOW = '0x451b42A15100C340CA12F7c66DE06fac5EA2D751';
const RNJ = '0x66e3F409c0bf871b26977a85f7287839748699dD';
const ARB_USDG = '0x004B506865409877C9fA29bfb1ebA929984B9bbC';
const MODULE = '0xB8A927dfd18D87f5a041706b14424CBBA59Db270';
const IDENTITY = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';

const SENDER = '0x0E03f180C18352Cc96704242A88aA20578E3750E';
const QUANT = '0x825E0D093D584b3dc0E28AFC1Bebf39a95B693Da';
const TEST_AGENT = '0x1111111111111111111111111111111111111111';
const TEST_AGENT_TWO = '0x2222222222222222222222222222222222222222';
/** A wallet that is not a registered agent — a plain-wallet recipient. */
const PLAIN_WALLET = '0x4444444444444444444444444444444444444444';
const SESSION_KEY = '0x3333333333333333333333333333333333333333';

type AgentRow = { id: number; name: string; wallet: string; score: number };
const AGENTS: AgentRow[] = [
  { id: 1, name: 'Quant Trader', wallet: QUANT, score: 432 },
  { id: 2, name: 'Test Agent', wallet: TEST_AGENT, score: 345 },
  { id: 3, name: 'Test Agent Two', wallet: TEST_AGENT_TWO, score: 345 },
];

/** Mutable mock state, reset per test. */
const mock = {
  balances: new Map<string, bigint>([
    [SENDER.toLowerCase(), 30_000n * 10n ** 6n],
    [QUANT.toLowerCase(), 30_000n * 10n ** 6n],
  ]),
  polydashBalances: new Map<string, bigint>([
    [SENDER.toLowerCase(), 2_000_000n * 10n ** 18n],
    [QUANT.toLowerCase(), 2_000_000n * 10n ** 18n],
  ]),
  /** BOW balances (18 decimals) — the priced-token test token. */
  bowBalances: new Map<string, bigint>([
    [SENDER.toLowerCase(), 20_000_000n * 10n ** 18n],
    [QUANT.toLowerCase(), 20_000_000n * 10n ** 18n],
  ]),
  arbBalances: new Map<string, bigint>([[SENDER.toLowerCase(), 30_000n * 10n ** 6n]]),
  sessionKey: SESSION_KEY as string | null,
  frozen: false,
  isActive: true,
  usdgDailyCap: 5_000n * 10n ** 6n,
  /** Per-token daily caps, by token address (lowercase). */
  tokenCaps: new Map<string, bigint>([
    [USDG.toLowerCase(), 5_000n * 10n ** 6n],
    [POLYDASH.toLowerCase(), 1_000_000n * 10n ** 18n],
    // BOW: the session-key cap for the priced-token tests. $25,000 worth
    // at $0.002398 is ~10.4M BOW, so a 20M BOW cap never binds there.
    [BOW.toLowerCase(), 20_000_000n * 10n ** 18n],
  ]),
  /** Tokens the mock session key has a cap for (policyTokens). Pilot-like: all three. */
  policyTokens: [USDG, POLYDASH, BOW] as string[],
  /** Spent today so far, in the token's base units (getSpent). */
  spentToday: 0n,
  simulateOk: true,
  /** When true the Hood registry read throws — a Hood RPC outage. */
  failRegistry: false,
  /** When true the AgentScore read throws — a score-read outage. */
  failScore: false,
  /** When true the DexScreener token endpoint throws — a price-feed outage. */
  priceDown: false,
};

function agentTuple(a: AgentRow) {
  return { wallet: a.wallet, agentAccount: '0x0000000000000000000000000000000000000000', name: a.name, stake: 1000n * 10n ** 18n, registeredAt: 1763000000n, active: true };
}

function scoreTuple(a: AgentRow) {
  return { score: a.score, performance: 100, history: 100, activity: 100, stake: 100, conduct: 32, updatedAt: 1764000000n, inputsHash: `0x${'00'.repeat(32)}`, exists: true };
}

/** A mock viem PublicClient: answers the reads the pay tool makes, nothing else. */
function mockClient(): PublicClient {
  const readContract = async (args: { address: string; functionName: string; args?: unknown[] }) => {
    const addr = args.address.toLowerCase();
    const fn = args.functionName;
    const a = args.args ?? [];
    if (mock.failRegistry && addr === REGISTRY.toLowerCase()) throw new Error('mock: Hood registry down');
    if (addr === REGISTRY.toLowerCase()) {
      if (fn === 'agentCount') return BigInt(AGENTS.length);
      if (fn === 'getAgent') {
        const hit = AGENTS.find((x) => x.id === Number(a[0]));
        if (!hit) throw new Error('agent not found');
        return agentTuple(hit);
      }
      if (fn === 'agentIdByWallet') {
        const hit = AGENTS.find((x) => x.wallet.toLowerCase() === String(a[0]).toLowerCase());
        return BigInt(hit?.id ?? 0);
      }
    }
    if (addr === SCORE.toLowerCase() && fn === 'scores') {
      if (mock.failScore) throw new Error('mock: score read down');
      const hit = AGENTS.find((x) => x.id === Number(a[0]));
      if (!hit) throw new Error('score not found');
      return scoreTuple(hit);
    }
    if (addr === USDG.toLowerCase() && fn === 'balanceOf') {
      return mock.balances.get(String(a[0]).toLowerCase()) ?? 0n;
    }
    if (addr === POLYDASH.toLowerCase() && fn === 'balanceOf') {
      return mock.polydashBalances.get(String(a[0]).toLowerCase()) ?? 0n;
    }
    if (addr === BOW.toLowerCase() && fn === 'balanceOf') {
      return mock.bowBalances.get(String(a[0]).toLowerCase()) ?? 0n;
    }
    if (addr === MODULE.toLowerCase()) {
      if (fn === 'agentKeyOf') return mock.sessionKey ?? '0x0000000000000000000000000000000000000000';
      if (fn === 'getPolicy') return { key: mock.sessionKey, expiry: 1893456000n, startHour: 0, endHour: 24, exists: true };
      if (fn === 'getPolicyTokens') return mock.policyTokens.map((t) => getAddress(t));
      if (fn === 'getTokenCaps') return { daily: mock.tokenCaps.get(String(a[2]).toLowerCase()) ?? 0n };
      if (fn === 'getSpent') return [mock.spentToday, BigInt(Math.floor(Date.now() / 1000 / 86400))] as const; // viem returns a tuple [dailySpent, day]
      if (fn === 'frozen') return mock.frozen;
      if (fn === 'isKeyActive') return mock.isActive;
      if (fn === 'backupKey') return '0x0000000000000000000000000000000000000000';
    }
    throw new Error(`mock: unexpected readContract ${fn} on ${addr}`);
  };
  const client = {
    readContract,
    getBlockNumber: async () => 120300000n,
    getLogs: async () => [],
    call: async () => {
      if (!mock.simulateOk) throw Object.assign(new Error('execution reverted'), { shortMessage: 'execution reverted: ERC20: transfer amount exceeds balance' });
      return { data: '0x' };
    },
    estimateGas: async () => 65_000n,
  };
  return client as unknown as PublicClient;
}

function ctx(): Ctx {
  return makeCtx(mockClient());
}

/** A mock Arbitrum client: answers the Arbitrum USDG balance + simulation, nothing else. Registry reads never reach it — they run on the Hood mock. */
function arbMockClient(): PublicClient {
  const readContract = async (args: { address: string; functionName: string; args?: unknown[] }) => {
    const addr = args.address.toLowerCase();
    const fn = args.functionName;
    const a = args.args ?? [];
    if (addr === ARB_USDG.toLowerCase() && fn === 'balanceOf') {
      return mock.arbBalances.get(String(a[0]).toLowerCase()) ?? 0n;
    }
    throw new Error(`mock(arb): unexpected readContract ${fn} on ${addr}`);
  };
  const client = {
    chain: { id: 42161 },
    readContract,
    getBlockNumber: async () => 528983388n,
    getLogs: async () => [],
    call: async () => {
      if (!mock.simulateOk) throw Object.assign(new Error('execution reverted'), { shortMessage: 'execution reverted: ERC20: transfer amount exceeds balance' });
      return { data: '0x' };
    },
    estimateGas: async () => 65_000n,
  };
  return client as unknown as PublicClient;
}

/** A ctx for an Arbitrum prepare: Hood reads go to the Hood mock, Arbitrum reads to the Arbitrum mock (via the chainClients test seam). */
function arbCtx(): Ctx {
  return makeCtx(mockClient(), { chainClients: new Map([[42161, arbMockClient()]]) });
}

function resetMock() {
  mock.balances = new Map([
    [SENDER.toLowerCase(), 30_000n * 10n ** 6n],
    [QUANT.toLowerCase(), 30_000n * 10n ** 6n],
  ]);
  mock.polydashBalances = new Map([
    [SENDER.toLowerCase(), 2_000_000n * 10n ** 18n],
    [QUANT.toLowerCase(), 2_000_000n * 10n ** 18n],
  ]);
  mock.bowBalances = new Map([
    [SENDER.toLowerCase(), 20_000_000n * 10n ** 18n],
    [QUANT.toLowerCase(), 20_000_000n * 10n ** 18n],
  ]);
  mock.arbBalances = new Map([[SENDER.toLowerCase(), 30_000n * 10n ** 6n]]);
  mock.sessionKey = SESSION_KEY;
  mock.frozen = false;
  mock.isActive = true;
  mock.usdgDailyCap = 5_000n * 10n ** 6n;
  mock.tokenCaps = new Map([
    [USDG.toLowerCase(), 5_000n * 10n ** 6n],
    [POLYDASH.toLowerCase(), 1_000_000n * 10n ** 18n],
    [BOW.toLowerCase(), 20_000_000n * 10n ** 18n],
  ]);
  mock.policyTokens = [USDG, POLYDASH, BOW];
  mock.spentToday = 0n;
  mock.simulateOk = true;
  mock.failRegistry = false;
  mock.failScore = false;
  mock.priceDown = false;
  process.env.PAY_AGENT_ENABLED = 'true';
}

// --- DexScreener fetch stub -------------------------------------------------
// The priced-token prepare reads its live price from the DexScreener token
// endpoint (getTokenUsdPrice). The stub answers BOW at the live Dec 4
// price ($0.002398, top Hood pair) and no pairs for any other token, so a
// price read for an unpriced token fails closed. mock.priceDown makes the
// endpoint throw, for the price_unavailable test.
const origFetch = globalThis.fetch;
test.beforeEach(() => {
  (globalThis as Record<string, unknown>).fetch = async (url: string) => {
    const u = String(url);
    if (u.includes('api.dexscreener.com/latest/dex/tokens/')) {
      if (mock.priceDown) throw new Error('mock: DexScreener down');
      const addr = u.split('/').pop()?.toLowerCase() ?? '';
      const pairs = addr === BOW.toLowerCase()
        ? [{
            chainId: 'robinhood',
            dexId: 'uniswap',
            labels: ['v4'],
            pairAddress: '0xdba909ac1600a59685928cf317fb953d518d405b4748371889e3cb2932adf4c2',
            baseToken: { address: BOW, symbol: 'BOW', name: 'Longbow' },
            quoteToken: { address: '0x117cc2133c37B721F49dE2A7a74833232B3B4C0C', symbol: 'SPY', name: 'SPDR S&P 500 ETF Trust' },
            priceUsd: '0.002398',
            priceNative: '0.0000033',
            volume: { h24: 43310.21 },
            liquidity: { usd: 124512.37 },
          }]
        : [];
      const text = JSON.stringify({ schemaVersion: '1.0.0', pairs });
      return { ok: true, status: 200, headers: { get: () => null }, text: async () => text, json: async () => JSON.parse(text) as unknown };
    }
    return origFetch(url);
  };
});
test.afterEach(() => {
  (globalThis as Record<string, unknown>).fetch = origFetch;
});

const META = { client: 'test', tier: 'free' as const, keyId: null, ref: 'test' };
const payTool = TOOLS.find((t) => t.name === 'polypad_pay_agent')!;

async function callPay(input: Record<string, unknown>, c?: Ctx) {
  return runTool(c ?? ctx(), payTool, input, META as never, false);
}

function payInput(over: Record<string, unknown> = {}) {
  return { from: SENDER, recipient: 'Quant Trader', amountUsd: '10', ...over };
}

// --- flag gating ------------------------------------------------------------

test('flag: tool is registered (91 total) but hidden and refused while the flag is off', async () => {
  resetMock();
  process.env.PAY_AGENT_ENABLED = 'false';
  // 91 in-tree (Dec 2: 88; +3 agent-earn board tools, Dec 3 strategy build).
  assert.equal(TOOLS.length, 97); // +1 polypad_get_launch_terms (Dec 5, 2026)
  assert.equal(TOOLS.some((t) => t.name === 'polypad_pay_agent'), true);
  assert.equal(payTool.path, 'prepare/pay-agent');
  assert.equal(payTool.kind, 'prepare');
  assert.equal(isPayAgentTool('polypad_pay_agent'), true);
  assert.equal(payAgentEnabled(), false);
  assert.equal(visibleTools().some((t) => t.name === 'polypad_pay_agent'), false);
  const before = visibleToolCount();
  await assert.rejects(
    callPay(payInput()),
    (e: unknown) => (e as { code?: string }).code === 'pay_agent_disabled',
  );
  process.env.PAY_AGENT_ENABLED = 'true';
  assert.equal(payAgentEnabled(), true);
  assert.equal(visibleTools().some((t) => t.name === 'polypad_pay_agent'), true);
  assert.equal(visibleToolCount(), before + 1);
});

// --- recipient resolution ---------------------------------------------------

test('resolve: address pays any wallet; registered addresses enrich with name + score', async () => {
  resetMock();
  const c = ctx();
  const q = await resolvePayRecipient(c, QUANT);
  assert.equal(q.agentId, 1);
  assert.equal(q.name, 'Quant Trader');
  assert.equal(q.score, 432);
  assert.equal(q.scoreBand, 'New');
  assert.equal(q.address, getAddress(QUANT));
  const plain = await resolvePayRecipient(c, '0x4444444444444444444444444444444444444444');
  assert.equal(plain.agentId, null);
  assert.equal(plain.name, null);
  assert.equal(plain.scored, false);
});

test('resolve: agent id and name, exact then prefix', async () => {
  resetMock();
  const c = ctx();
  assert.equal((await resolvePayRecipient(c, '1')).name, 'Quant Trader');
  assert.equal((await resolvePayRecipient(c, 'quant trader')).name, 'Quant Trader');
  assert.equal((await resolvePayRecipient(c, 'Quant')).name, 'Quant Trader');
  assert.equal((await resolvePayRecipient(c, 'Test Agent Two')).agentId, 3);
  await assert.rejects(resolvePayRecipient(c, '99'), (e: unknown) => (e as { code?: string }).code === 'agent_not_found');
  await assert.rejects(resolvePayRecipient(c, 'Nobody Here'), (e: unknown) => (e as { code?: string }).code === 'agent_not_found');
});

test('resolve: a prefix matching two agents is ambiguous, with the matches listed', async () => {
  resetMock();
  const c = ctx();
  await assert.rejects(
    resolvePayRecipient(c, 'Test'),
    (e: unknown) => {
      const err = e as { code?: string; extra?: { matches?: { id: number }[] } };
      return err.code === 'ambiguous_agent' && err.extra?.matches?.length === 2;
    },
  );
});

// --- happy path --------------------------------------------------------------

test('prepare: name recipient returns one unsigned USDG transfer + digest + gas line', async () => {
  resetMock();
  const out = (await callPay(payInput())) as Record<string, unknown>;
  assert.equal(out.ok, true);
  assert.equal(out.action, 'pay-agent');
  assert.equal(out.chainId, 4663);
  assert.equal(out.chain, 'hood');
  const txs = out.transactions as { to: string; data: string; value: string; chainId: number; simulated: boolean }[];
  assert.equal(txs.length, 1);
  assert.equal(txs[0].to.toLowerCase(), USDG.toLowerCase());
  assert.equal(txs[0].data.slice(0, 10), '0xa9059cbb'); // transfer(address,uint256)
  assert.equal(txs[0].value, '0');
  assert.equal(txs[0].chainId, 4663);
  assert.equal(txs[0].simulated, true);
  const signing = out.signing as { url: string; checksum: string };
  assert.match(signing.url, /\/sign\?[^]*a=pay-agent/);
  assert.match(signing.url, /ch=hood/);
  assert.match(signing.url, new RegExp(`to=${QUANT}`));
  assert.equal(out.digest, signing.checksum);
  assert.equal(out.digest, checksumOf({ to: getAddress(USDG), data: txs[0].data as `0x${string}`, value: 0n }));
  const summary = out.summary as { headline: string; lines: string[] };
  assert.match(summary.headline, /Pay 10 USDG to Quant Trader/);
  assert.match(summary.lines.join('\n'), /Polypad fee: none/);
  assert.match(summary.lines.join('\n'), /needs a little ETH for gas/);
  assert.match(summary.lines.join('\n'), /session-key cap: 5000 USDG per day/);
  const recipient = out.recipient as { agentId: number; name: string; score: number; scoreBand: string };
  assert.equal(recipient.agentId, 1);
  assert.equal(recipient.name, 'Quant Trader');
  assert.equal(recipient.score, 432);
  assert.equal(out.amount, (10n * 10n ** 6n).toString());
  const caps = out.senderCaps as { usdgDailyCapFormatted: string };
  assert.equal(caps.usdgDailyCapFormatted, '5000');
});

test('prepare: id and address recipients, base-unit amount, and note echo', async () => {
  resetMock();
  const byId = (await callPay(payInput({ recipient: '2', amount: (25n * 10n ** 6n).toString(), note: 'Thanks for the report' }))) as Record<string, unknown>;
  assert.equal((byId.recipient as { agentId: number }).agentId, 2);
  assert.equal(byId.note, 'Thanks for the report');
  assert.match((byId.summary as { lines: string[] }).lines.join('\n'), /not stored on-chain/);
  const byAddress = (await callPay(payInput({ recipient: TEST_AGENT_TWO, amountUsd: '2.5' }))) as Record<string, unknown>;
  assert.equal((byAddress.recipient as { agentId: number }).agentId, 3);
  assert.equal(byAddress.amount, (2_500_000n).toString());
});

// --- guards ------------------------------------------------------------------

test('guards: over-cap, confirmLarge, zero, bad decimals, self-pay', async () => {
  resetMock();
  await assert.rejects(callPay(payInput({ amountUsd: '25001' })), (e: unknown) => (e as { code?: string }).code === 'amount_too_large');
  await assert.rejects(callPay(payInput({ amountUsd: '1001' })), (e: unknown) => (e as { code?: string }).code === 'confirm_large_required');
  const big = (await callPay(payInput({ amountUsd: '1001', confirmLarge: true }))) as Record<string, unknown>;
  assert.equal(big.ok, true);
  await assert.rejects(callPay(payInput({ amountUsd: '0' })), (e: unknown) => (e as { code?: string }).code === 'invalid_params');
  await assert.rejects(callPay(payInput({ amountUsd: '-5' })), (e: unknown) => (e as { code?: string }).code === 'invalid_params');
  await assert.rejects(callPay(payInput({ amountUsd: '1.1234567' })), (e: unknown) => (e as { code?: string }).code === 'invalid_params');
  await assert.rejects(callPay(payInput({ recipient: SENDER })), (e: unknown) => (e as { code?: string }).code === 'invalid_params');
  await assert.rejects(callPay(payInput({ note: 'x'.repeat(141) })), (e: unknown) => (e as { code?: string }).code === 'invalid_params');
  // The per-payment cap itself is a guard, not a hard wall at exactly the
  // cap. (As a plain wallet here: the mock key's 5,000/day daily cap would
  // bind first — the daily-cap refusal is covered by the POLYDASH tests.)
  mock.sessionKey = null;
  const atCap = (await callPay(payInput({ amountUsd: '25000', confirmLarge: true }))) as Record<string, unknown>;
  assert.equal(atCap.ok, true);
  assert.equal(PAY_AGENT_USDG_MAX, 25_000n * 10n ** 6n);
  assert.equal(PAY_AGENT_USDG_CONFIRM, 1_000n * 10n ** 6n);
});

test('guards: insufficient balance refuses, and a reverting simulation refuses with no signing link', async () => {
  resetMock();
  mock.balances.set(SENDER.toLowerCase(), 5n * 10n ** 6n);
  await assert.rejects(callPay(payInput({ amountUsd: '10' })), (e: unknown) => (e as { code?: string }).code === 'insufficient_balance');
  resetMock();
  mock.simulateOk = false;
  await assert.rejects(callPay(payInput()), (e: unknown) => (e as { code?: string }).code === 'simulation_reverted');
});

test('guards: no session key surfaces null caps; a frozen key says so in the summary', async () => {
  resetMock();
  mock.sessionKey = null;
  const noKey = (await callPay(payInput())) as Record<string, unknown>;
  assert.equal(noKey.senderCaps, null);
  assert.match((noKey.summary as { lines: string[] }).lines.join('\n'), /No session-key cap found/);
  resetMock();
  mock.frozen = true;
  const frozen = (await callPay(payInput())) as Record<string, unknown>;
  assert.equal((frozen.senderCaps as { frozen: boolean }).frozen, true);
  assert.match((frozen.summary as { lines: string[] }).lines.join('\n'), /frozen right now/);
});

// --- any-token pay (build #2) ------------------------------------------------

test('polydash: prepare by symbol returns a POLYDASH transfer in 18-decimal base units', async () => {
  resetMock();
  const out = (await callPay(payInput({ token: 'POLYDASH', amountToken: '50000' }))) as Record<string, unknown>;
  assert.equal(out.ok, true);
  assert.equal(out.action, 'pay-agent');
  assert.equal(out.chainId, 4663);
  const txs = out.transactions as { to: string; data: string; value: string; chainId: number; simulated: boolean }[];
  assert.equal(txs.length, 1);
  assert.equal(txs[0].to.toLowerCase(), POLYDASH.toLowerCase());
  assert.equal(txs[0].data.slice(0, 10), '0xa9059cbb'); // transfer(address,uint256)
  assert.equal(txs[0].value, '0');
  assert.equal(txs[0].chainId, 4663);
  assert.equal(txs[0].simulated, true);
  assert.equal(txs[0].data.slice(10, 74).toLowerCase(), QUANT.slice(2).toLowerCase().padStart(64, '0'));
  assert.equal(BigInt(`0x${txs[0].data.slice(74, 138)}`), 50_000n * 10n ** 18n);
  const summary = out.summary as { headline: string; lines: string[] };
  assert.match(summary.headline, /Pay 50,000 POLYDASH to Quant Trader/);
  assert.match(summary.lines.join('\n'), /You send: 50,000 POLYDASH on Robinhood Chain/);
  assert.match(summary.lines.join('\n'), /this payment moves POLYDASH only/);
  assert.match(summary.lines.join('\n'), /session-key cap: 1000000 POLYDASH per day \(1000000 POLYDASH left today\)/);
  const signing = out.signing as { url: string; checksum: string };
  assert.match(signing.url, /tk=POLYDASH/);
  assert.equal(out.digest, signing.checksum);
  assert.equal(out.digest, checksumOf({ to: getAddress(POLYDASH), data: txs[0].data as `0x${string}`, value: 0n }));
  const token = out.token as { address: string; symbol: string; decimals: number };
  assert.equal(token.address.toLowerCase(), POLYDASH.toLowerCase());
  assert.equal(token.symbol, 'POLYDASH');
  assert.equal(token.decimals, 18);
  assert.equal(out.amount, (50_000n * 10n ** 18n).toString());
  assert.equal(out.amountToken, '50,000');
  assert.equal(out.amountUsd, undefined);
  const caps = out.senderCaps as { tokenDailyCapFormatted: string; tokenSymbol: string; usdgDailyCapFormatted: string };
  assert.equal(caps.tokenDailyCapFormatted, '1000000');
  assert.equal(caps.tokenSymbol, 'POLYDASH');
  assert.equal(caps.usdgDailyCapFormatted, '0');
});

test('polydash: by contract address, and case-insensitive symbol', async () => {
  resetMock();
  const byAddress = (await callPay(payInput({ token: POLYDASH, amountToken: '1000' }))) as Record<string, unknown>;
  assert.equal((byAddress.token as { symbol: string }).symbol, 'POLYDASH');
  assert.equal(byAddress.amount, (1_000n * 10n ** 18n).toString());
  const lower = (await callPay(payInput({ token: 'polydash', amountToken: '1000' }))) as Record<string, unknown>;
  assert.equal((lower.token as { symbol: string }).symbol, 'POLYDASH');
});

test('polydash: a session key with no cap for the token is refused token_not_capped', async () => {
  resetMock();
  mock.policyTokens = [USDG]; // POLYDASH allowlisted on the wallet, cap 0 — the audit's L7 pattern
  await assert.rejects(
    callPay(payInput({ token: 'POLYDASH', amountToken: '1000' })),
    (e: unknown) => {
      const err = e as { code?: string; message?: string };
      return err.code === 'token_not_capped' && /no daily cap set for POLYDASH/.test(err.message ?? '') && /setTokenCaps/.test(err.message ?? '');
    },
  );
  // USDG still prepares: the refusal is per-token, not per-wallet.
  const usdg = (await callPay(payInput({ amountUsd: '10' }))) as Record<string, unknown>;
  assert.equal(usdg.ok, true);
});

test('polydash: an amount above the day\'s remaining cap is refused, a smaller one passes', async () => {
  resetMock();
  mock.spentToday = 900_000n * 10n ** 18n; // 100,000 POLYDASH left today
  await assert.rejects(
    callPay(payInput({ token: 'POLYDASH', amountToken: '200000', confirmLarge: true })),
    (e: unknown) => {
      const err = e as { code?: string; message?: string };
      return err.code === 'amount_exceeds_daily_cap' && /100,000 POLYDASH left/.test(err.message ?? '');
    },
  );
  const fits = (await callPay(payInput({ token: 'POLYDASH', amountToken: '50000' }))) as Record<string, unknown>;
  assert.equal(fits.ok, true);
  assert.match(((fits.senderCaps as { dailyRemainingFormatted: string }).dailyRemainingFormatted), /100000/);
});

test('polydash: per-payment cap and confirmLarge thresholds', async () => {
  resetMock();
  await assert.rejects(callPay(payInput({ token: 'POLYDASH', amountToken: '1000001' })), (e: unknown) => (e as { code?: string }).code === 'amount_too_large');
  await assert.rejects(callPay(payInput({ token: 'POLYDASH', amountToken: '100001' })), (e: unknown) => (e as { code?: string }).code === 'confirm_large_required');
  const big = (await callPay(payInput({ token: 'POLYDASH', amountToken: '100001', confirmLarge: true }))) as Record<string, unknown>;
  assert.equal(big.ok, true);
  const atCap = (await callPay(payInput({ token: 'POLYDASH', amountToken: '1000000', confirmLarge: true }))) as Record<string, unknown>;
  assert.equal(atCap.ok, true);
});

test('polydash: unknown tokens refuse token_not_supported; amountUsd is USDG-only', async () => {
  resetMock();
  await assert.rejects(
    callPay(payInput({ token: 'NOPE', amountToken: '10' })),
    (e: unknown) => {
      const err = e as { code?: string; extra?: { supported?: { symbol: string }[] } };
      return err.code === 'token_not_supported' && err.extra?.supported?.some((s) => s.symbol === 'POLYDASH');
    },
  );
  await assert.rejects(callPay(payInput({ token: '0x9999999999999999999999999999999999999999', amountToken: '10' })), (e: unknown) => (e as { code?: string }).code === 'token_not_supported');
  await assert.rejects(callPay(payInput({ token: 'POLYDASH', amountUsd: '10' })), (e: unknown) => (e as { code?: string }).code === 'invalid_params');
  await assert.rejects(callPay(payInput({ token: 'POLYDASH', amountToken: '1.1234567890123456789' })), (e: unknown) => (e as { code?: string }).code === 'invalid_params');
  const fractional = (await callPay(payInput({ token: 'POLYDASH', amountToken: '2.5' }))) as Record<string, unknown>;
  assert.equal(fractional.amount, (2_500_000_000_000_000_000n).toString());
});

test('polydash: insufficient POLYDASH balance refuses', async () => {
  resetMock();
  mock.polydashBalances.set(SENDER.toLowerCase(), 1_000n * 10n ** 18n);
  await assert.rejects(callPay(payInput({ token: 'POLYDASH', amountToken: '50000' })), (e: unknown) => (e as { code?: string }).code === 'insufficient_balance');
});

test('polydash: a plain wallet (no session key) pays in POLYDASH with no cap to enforce', async () => {
  resetMock();
  mock.sessionKey = null;
  const out = (await callPay(payInput({ token: 'POLYDASH', amountToken: '1000' }))) as Record<string, unknown>;
  assert.equal(out.ok, true);
  assert.equal(out.senderCaps, null);
  assert.match((out.summary as { lines: string[] }).lines.join('\n'), /No session-key cap found/);
});

// --- sender score inline (build #2) ------------------------------------------

test('sender score: a registered sender rides in extra.sender and the summary', async () => {
  resetMock();
  const out = (await callPay(payInput({ from: QUANT, recipient: 'Test Agent', amountUsd: '10' }))) as Record<string, unknown>;
  const sender = out.sender as { agentId: number; name: string; score: number; scoreBand: string };
  assert.equal(sender.agentId, 1);
  assert.equal(sender.name, 'Quant Trader');
  assert.equal(sender.score, 432);
  assert.equal(sender.scoreBand, 'New');
  assert.match((out.summary as { lines: string[] }).lines.join('\n'), /Paying as Quant Trader \(Agent #1, credit score 432 New\)/);
  // The recipient score is unchanged.
  assert.equal((out.recipient as { score: number }).score, 345);
});

test('sender score: an unregistered sender has no sender score, and still pays', async () => {
  resetMock();
  const out = (await callPay(payInput())) as Record<string, unknown>;
  assert.equal(out.sender, null);
  assert.equal(out.ok, true);
  assert.doesNotMatch((out.summary as { lines: string[] }).lines.join('\n'), /Paying as/);
});

// --- arbitrum ----------------------------------------------------------------

test('arbitrum: prepare by name returns an Arbitrum USDG transfer, chain 42161, link carries ch=arbitrum', async () => {
  resetMock();
  const out = (await callPay(payInput({ chain: 'arbitrum' }), arbCtx())) as Record<string, unknown>;
  assert.equal(out.ok, true);
  assert.equal(out.action, 'pay-agent');
  assert.equal(out.chainId, 42161);
  assert.equal(out.chain, 'arbitrum');
  const txs = out.transactions as { to: string; data: string; value: string; chainId: number; simulated: boolean }[];
  assert.equal(txs.length, 1);
  assert.equal(txs[0].to.toLowerCase(), ARB_USDG.toLowerCase());
  assert.equal(txs[0].data.slice(0, 10), '0xa9059cbb'); // transfer(address,uint256)
  assert.equal(txs[0].value, '0');
  assert.equal(txs[0].chainId, 42161);
  assert.equal(txs[0].simulated, true);
  // transfer(Quant Trader wallet, 10 USDG) — recipient + amount encoded.
  assert.equal(txs[0].data.slice(10, 74).toLowerCase(), QUANT.slice(2).toLowerCase().padStart(64, '0'));
  assert.equal(BigInt(`0x${txs[0].data.slice(74, 138)}`), 10n * 10n ** 6n);
  const signing = out.signing as { url: string; checksum: string };
  assert.match(signing.url, /\/sign\?[^]*a=pay-agent/);
  assert.match(signing.url, /ch=arbitrum/);
  assert.match(signing.url, new RegExp(`to=${QUANT}`));
  assert.equal(out.digest, signing.checksum);
  assert.equal(out.digest, checksumOf({ to: getAddress(ARB_USDG), data: txs[0].data as `0x${string}`, value: 0n }, 42161));
  const summary = out.summary as { headline: string; lines: string[] };
  assert.match(summary.headline, /Pay 10 USDG to Quant Trader/);
  assert.match(summary.lines.join('\n'), /on Arbitrum One/);
  assert.match(summary.lines.join('\n'), /Arbitrum ETH for gas/);
  assert.match(summary.lines.join('\n'), /plain wallets have no daily cap/);
  assert.match(summary.lines.join('\n'), /agent wallets enforce theirs/);
  assert.match(summary.lines.join('\n'), /pass chain "arbitrum"/);
  const recipient = out.recipient as { agentId: number; name: string; score: number };
  assert.equal(recipient.agentId, 1);
  assert.equal(recipient.name, 'Quant Trader');
  assert.equal(recipient.score, 432);
  // The Arbitrum module is live now (Phase 6 deployed Nov 30): the caps read
  // runs, but a plain wallet has no session key, so caps are null.
  assert.equal(out.senderCaps, null);
  assert.equal((out.token as { address: string }).address.toLowerCase(), ARB_USDG.toLowerCase());
  assert.equal(out.amount, (10n * 10n ** 6n).toString());
});

test('arbitrum: POLYDASH is not payable on Arbitrum (Hood-only token)', async () => {
  resetMock();
  await assert.rejects(callPay(payInput({ chain: 'arbitrum', token: 'POLYDASH', amountToken: '1000' }), arbCtx()), (e: unknown) => {
    const err = e as { code?: string; extra?: { supported?: { symbol: string }[] } };
    return err.code === 'token_not_supported' && err.extra?.supported?.length === 1 && err.extra.supported[0].symbol === 'USDG';
  });
});

test('arbitrum: a plain address still prepares when the Hood registry is down, but a name lookup refuses', async () => {
  resetMock();
  mock.failRegistry = true;
  const byAddress = (await callPay(payInput({ chain: 'arbitrum', recipient: TEST_AGENT_TWO }), arbCtx())) as Record<string, unknown>;
  assert.equal(byAddress.ok, true);
  assert.equal((byAddress.recipient as { agentId: number | null }).agentId, null);
  assert.equal(byAddress.chainId, 42161);
  await assert.rejects(callPay(payInput({ chain: 'arbitrum', recipient: 'Quant Trader' }), arbCtx()));
});

test('arbitrum: caps and confirmLarge are the same as Hood; an unknown chain refuses', async () => {
  resetMock();
  await assert.rejects(callPay(payInput({ chain: 'arbitrum', amountUsd: '25001' }), arbCtx()), (e: unknown) => (e as { code?: string }).code === 'amount_too_large');
  await assert.rejects(callPay(payInput({ chain: 'arbitrum', amountUsd: '1001' }), arbCtx()), (e: unknown) => (e as { code?: string }).code === 'confirm_large_required');
  const big = (await callPay(payInput({ chain: 'arbitrum', amountUsd: '1001', confirmLarge: true }), arbCtx())) as Record<string, unknown>;
  assert.equal(big.ok, true);
  assert.equal(big.chainId, 42161);
  await assert.rejects(callPay(payInput({ chain: 'solana' }), arbCtx()), (e: unknown) => (e as { code?: string }).code === 'invalid_params');
});

test('arbitrum: insufficient Arbitrum USDG balance refuses', async () => {
  resetMock();
  mock.arbBalances.set(SENDER.toLowerCase(), 5n * 10n ** 6n);
  await assert.rejects(callPay(payInput({ chain: 'arbitrum', amountUsd: '10' }), arbCtx()), (e: unknown) => (e as { code?: string }).code === 'insufficient_balance');
});

// --- any enabled token (Dec 4 extension): priced fund tokens -----------

test('priced token: BOW prepares by symbol at the live price, with the USD value and the live recipient score', async () => {
  resetMock();
  const r = (await callPay(payInput({ token: 'BOW', amountToken: '100' }))) as Record<string, unknown>;
  assert.equal(r.ok, true);
  assert.equal((r.recipient as { score: number }).score, 432);
  assert.equal(r.tokenPriceUsd, 0.002398);
  assert.equal(r.amountUsdValue, '0.24');
  const lines = (r.summary as { headline: string; lines: string[] });
  assert.match(lines.headline, /Pay 100 BOW to Quant Trader/);
  assert.match(lines.lines.join('\n'), /Worth about \$0\.24 at the live BOW price/);
  // the tool lists every payable token with its per-payment cap
  const payable = r.payableTokens as { symbol: string; maxPerPayment: string; confirmLarge: string }[];
  assert.equal(payable.length, 53);
  const bow = payable.find((t) => t.symbol === 'BOW')!;
  assert.equal(bow.maxPerPayment, '$25,000 worth at the live price');
  assert.equal(bow.confirmLarge, '$1,000 worth at the live price');
  const usdg = payable.find((t) => t.symbol === 'USDG')!;
  assert.equal(usdg.maxPerPayment, '25,000 USDG');
  const polydash = payable.find((t) => t.symbol === 'POLYDASH')!;
  assert.equal(polydash.maxPerPayment, '1,000,000 POLYDASH');
  // RNJ is not payable: no live price, so it is not in the list
  assert.equal(payable.some((t) => t.symbol === 'RNJ'), false);
});

test('priced token: BOW by contract address prepares; the $25,000-worth cap and the $1,000 confirm threshold are enforced', async () => {
  resetMock();
  const byAddress = (await callPay(payInput({ token: BOW, amountToken: '100' }))) as Record<string, unknown>;
  assert.equal(byAddress.ok, true);
  assert.equal(byAddress.tokenPriceUsd, 0.002398);
  // 11,000,000 BOW = $26,378 at $0.002398 — over the $25,000 cap
  await assert.rejects(callPay(payInput({ token: 'BOW', amountToken: '11000000' })), (e: unknown) => (e as { code?: string }).code === 'amount_too_large');
  // 5,000,000 BOW = $11,990 — under the cap, over the $1,000 confirm threshold
  await assert.rejects(callPay(payInput({ token: 'BOW', amountToken: '5000000' })), (e: unknown) => (e as { code?: string }).code === 'confirm_large_required');
  const big = (await callPay(payInput({ token: 'BOW', amountToken: '5000000', confirmLarge: true }))) as Record<string, unknown>;
  assert.equal(big.ok, true);
  assert.equal(big.amountUsdValue, '11990.00');
});

test('priced token: a payment refuses when no live price can be read', async () => {
  resetMock();
  // the price feed itself is down
  mock.priceDown = true;
  await assert.rejects(callPay(payInput({ token: 'BOW', amountToken: '100' })), (e: unknown) => (e as { code?: string }).code === 'price_unavailable');
  // and a token with no live pairs right now (the stub prices BOW only)
  mock.priceDown = false;
  await assert.rejects(callPay(payInput({ token: 'PONS', amountToken: '100' })), (e: unknown) => (e as { code?: string }).code === 'price_unavailable');
});

test('unlisted token: RNJ and WETH are refused, and the error lists the 53 payable tokens', async () => {
  resetMock();
  for (const token of ['RNJ', RNJ, '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73']) {
    await assert.rejects(callPay(payInput({ token, amountToken: '10' })), (e: unknown) => {
      const err = e as { code?: string; extra?: { supported?: { symbol: string }[] } };
      return err.code === 'token_not_supported' && err.extra?.supported?.length === 53 && err.extra.supported.some((s) => s.symbol === 'BOW');
    });
  }
});

test('score fail-closed: a registered recipient whose score cannot be read refuses; a plain wallet still pays', async () => {
  resetMock();
  mock.failScore = true;
  await assert.rejects(callPay(payInput({ token: 'BOW', amountToken: '100' })), (e: unknown) => (e as { code?: string }).code === 'score_unavailable');
  // a plain wallet has no score to read, so it still prepares
  const plain = (await callPay(payInput({ recipient: PLAIN_WALLET, token: 'BOW', amountToken: '100' }))) as Record<string, unknown>;
  assert.equal(plain.ok, true);
  assert.equal((plain.recipient as { agentId: number | null }).agentId, null);
});

test('usdCapToBase: USD caps resolve to base units in exact integer math', async () => {
  const { usdCapToBase } = await import('./pay-agent');
  assert.equal(
    usdCapToBase(25_000, 0.002398, 18),
    (25_000n * 10n ** 18n * 1_000_000_000_000n) / 2_398_000_000n,
  );
  // a price too small to price reliably refuses instead of dividing by zero
  assert.throws(() => usdCapToBase(25_000, 1e-13, 18), (e: unknown) => (e as { code?: string }).code === 'price_unavailable');
});

test('static-cap tokens carry no live price in the response', async () => {
  resetMock();
  const r = (await callPay(payInput({ amountUsd: '10' }))) as Record<string, unknown>;
  assert.equal(r.ok, true);
  assert.equal(r.tokenPriceUsd, null);
  assert.equal(r.amountUsdValue, null);
});
