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
const ARB_USDG = '0x004B506865409877C9fA29bfb1ebA929984B9bbC';
const MODULE = '0xB8A927dfd18D87f5a041706b14424CBBA59Db270';
const IDENTITY = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';

const SENDER = '0x0E03f180C18352Cc96704242A88aA20578E3750E';
const QUANT = '0x825E0D093D584b3dc0E28AFC1Bebf39a95B693Da';
const TEST_AGENT = '0x1111111111111111111111111111111111111111';
const TEST_AGENT_TWO = '0x2222222222222222222222222222222222222222';
const SESSION_KEY = '0x3333333333333333333333333333333333333333';

type AgentRow = { id: number; name: string; wallet: string; score: number };
const AGENTS: AgentRow[] = [
  { id: 1, name: 'Quant Trader', wallet: QUANT, score: 432 },
  { id: 2, name: 'Test Agent', wallet: TEST_AGENT, score: 345 },
  { id: 3, name: 'Test Agent Two', wallet: TEST_AGENT_TWO, score: 345 },
];

/** Mutable mock state, reset per test. */
const mock = {
  balances: new Map<string, bigint>([[SENDER.toLowerCase(), 30_000n * 10n ** 6n]]),
  arbBalances: new Map<string, bigint>([[SENDER.toLowerCase(), 30_000n * 10n ** 6n]]),
  sessionKey: SESSION_KEY as string | null,
  frozen: false,
  isActive: true,
  usdgDailyCap: 5_000n * 10n ** 6n,
  simulateOk: true,
  /** When true the Hood registry read throws — a Hood RPC outage. */
  failRegistry: false,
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
      const hit = AGENTS.find((x) => x.id === Number(a[0]));
      if (!hit) throw new Error('score not found');
      return scoreTuple(hit);
    }
    if (addr === USDG.toLowerCase() && fn === 'balanceOf') {
      return mock.balances.get(String(a[0]).toLowerCase()) ?? 0n;
    }
    if (addr === MODULE.toLowerCase()) {
      if (fn === 'agentKeyOf') return mock.sessionKey ?? '0x0000000000000000000000000000000000000000';
      if (fn === 'getPolicy') return { key: mock.sessionKey, expiry: 1893456000n, startHour: 0, endHour: 24, exists: true };
      if (fn === 'getPolicyTokens') return [getAddress(USDG)];
      if (fn === 'getTokenCaps') return { daily: mock.usdgDailyCap };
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
  mock.balances = new Map([[SENDER.toLowerCase(), 30_000n * 10n ** 6n]]);
  mock.arbBalances = new Map([[SENDER.toLowerCase(), 30_000n * 10n ** 6n]]);
  mock.sessionKey = SESSION_KEY;
  mock.frozen = false;
  mock.isActive = true;
  mock.usdgDailyCap = 5_000n * 10n ** 6n;
  mock.simulateOk = true;
  mock.failRegistry = false;
  process.env.PAY_AGENT_ENABLED = 'true';
}

const META = { client: 'test', tier: 'free' as const, keyId: null, ref: 'test' };
const payTool = TOOLS.find((t) => t.name === 'polypad_pay_agent')!;

async function callPay(input: Record<string, unknown>, c?: Ctx) {
  return runTool(c ?? ctx(), payTool, input, META as never, false);
}

function payInput(over: Record<string, unknown> = {}) {
  return { from: SENDER, recipient: 'Quant Trader', amountUsd: '10', ...over };
}

// --- flag gating ------------------------------------------------------------

test('flag: tool is registered (75 total) but hidden and refused while the flag is off', async () => {
  resetMock();
  process.env.PAY_AGENT_ENABLED = 'false';
  assert.equal(TOOLS.length, 75);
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
  // The cap itself is a guard, not a hard wall at exactly the cap.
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
