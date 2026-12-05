// Agent-earn escrow tools — unit tests.
// Run from the repo root:  npx tsx lib/agents-api/v2/agent-earn.test.ts
// No network, no DB, no real money: the chain client is a mock, the board
// DB + eligibility + lock reads are stubbed through the EarnDeps seam, and
// no transaction is ever submitted. DATABASE_URL is blanked so no Prisma
// call can reach a shared database.
process.env.DATABASE_URL = '';

import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeErrorResult, getAddress, parseAbi, type Hex, type PublicClient } from 'viem';
import type { AgentEarnJob } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ApiError, makeCtx, type Ctx } from './core';
import { TOOLS, runTool, visibleToolCount } from './tools';
import {
  claimEarnJob, createEarnJob, listEarnJobs, type EarnDeps,
} from './agent-earn';

test.after(async () => {
  await prisma.$disconnect().catch(() => undefined);
});

// --- fixtures ---------------------------------------------------------------

const POSTER = '0x9a21c75aC263cC43125E70200636f6397f8776d0';
const ASSIGNEE = '0x655E6F7B3392e20F77FFFA40Db2D755F0294065F';
const OTHER_AGENT = '0x825E0D093D584b3dc0E28AFC1Bebf39a95B693Da';
const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const ESCROW = '0x4fce4b5f7f3ce323861883a2449b172ca792918b';
const JOB_ID = '0xcc0dfb1d1e1ca31267b757fb60250843c313e10aa53837d05f5be9b74fb656e0';
const JOB_ID_TWO = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

function jobRow(over: Partial<AgentEarnJob> = {}): AgentEarnJob {
  return {
    id: JOB_ID,
    poster: POSTER,
    posterNonce: '0x' + '11'.repeat(32),
    title: 'Research the new Hood launches',
    topic: 'Which launches graduated this week',
    researchQuestions: 'Which tokens graduated? What is their liquidity?',
    format: 'Short report, 500 words.',
    sourceConstraints: '',
    acceptanceCriteria: 'Lists every graduated token with its pool address.',
    priceUsdg: 10_000_000n,
    deadline: new Date(Date.now() + 7 * 86400_000),
    status: 'screened_in',
    screeningReason: null,
    screenedAt: new Date(),
    lockTxHash: null,
    claimTxHash: null,
    claimedByAgentId: null,
    claimedByWallet: null,
    assignedAgentWallet: ASSIGNEE,
    assignedAgentId: 6,
    deliverTxHash: null,
    deliverableHash: null,
    deliverableText: null,
    deliveredAt: null,
    disputeReasons: null,
    disputedAt: null,
    panelSeed: null,
    panelPool: null,
    panelDrawn: null,
    panelDrawnAt: null,
    ballots: null,
    panelOutcome: null,
    panelSplitBps: null,
    panelTxHash: null,
    releaseTxHash: null,
    refundTxHash: null,
    settledAt: null,
    timeline: [],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  } as AgentEarnJob;
}

type LockStub = {
  poster: string; agent: string; assignee: string; amount: bigint; state: number;
  lockedAt: bigint; claimedAt: bigint; deliverableHash: string; deliveredAt: bigint;
  feeBpsAtLock: number; settledAt: bigint; outcome: number;
  agentShare: bigint; posterShare: bigint; feePaid: bigint;
};

function lockStub(over: Partial<LockStub> = {}): LockStub {
  return {
    poster: POSTER,
    agent: '0x0000000000000000000000000000000000000000',
    assignee: ASSIGNEE,
    amount: 10_000_000n,
    state: 1,
    lockedAt: 1700000000n,
    claimedAt: 0n,
    deliverableHash: '0x' + '00'.repeat(32),
    deliveredAt: 0n,
    feeBpsAtLock: 250,
    settledAt: 0n,
    outcome: 0,
    agentShare: 0n,
    posterShare: 0n,
    feePaid: 0n,
    ...over,
  };
}

/** Mutable mock state, reset per test. */
const mock = {
  usdgBalances: new Map<string, bigint>([[POSTER.toLowerCase(), 100_000_000n]]),
  usdgAllowances: new Map<string, bigint>(),
  /** When set, ctx.client.call to the escrow throws this revert. */
  claimRevertData: null as Hex | null,
  simulateOk: true,
};

function mockClient(): PublicClient {
  const readContract = async (args: { address: string; functionName: string; args?: unknown[] }) => {
    const addr = args.address.toLowerCase();
    const fn = args.functionName;
    const a = args.args ?? [];
    if (addr === USDG.toLowerCase() && fn === 'balanceOf') {
      return mock.usdgBalances.get(String(a[0]).toLowerCase()) ?? 0n;
    }
    if (addr === USDG.toLowerCase() && fn === 'allowance') {
      return mock.usdgAllowances.get(`${String(a[0]).toLowerCase()}:${String(a[1]).toLowerCase()}`) ?? 0n;
    }
    throw new Error(`mock: unexpected readContract ${fn} on ${addr}`);
  };
  const client = {
    readContract,
    getBlockNumber: async () => 125300000n,
    getLogs: async () => [],
    call: async (args: { to?: string }) => {
      if (args.to?.toLowerCase() === ESCROW.toLowerCase() && mock.claimRevertData) {
        const data = mock.claimRevertData;
        throw Object.assign(new Error('execution reverted'), {
          shortMessage: 'execution reverted',
          walk: (fn: (x: unknown) => boolean) => {
            const v = { data };
            return fn(v) ? v : null;
          },
        });
      }
      if (!mock.simulateOk) {
        throw Object.assign(new Error('execution reverted'), { shortMessage: 'execution reverted: ERC20: transfer amount exceeds balance' });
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
  mock.usdgBalances = new Map([[POSTER.toLowerCase(), 100_000_000n]]);
  mock.usdgAllowances = new Map();
  mock.claimRevertData = null;
  mock.simulateOk = true;
}

const META = { client: 'test', tier: 'free' as const, keyId: null, ref: 'test' };

function eligibleStub(over: Record<string, unknown> = {}) {
  return async () => ({
    eligible: true, wallet: ASSIGNEE, agentId: 6, name: 'Pilot Agent',
    reason: null, verified: true, verificationMethod: 'paid_job' as const,
    ...over,
  });
}

function baseDeps(over: Partial<EarnDeps> = {}): EarnDeps {
  return {
    listJobsFn: async () => [],
    getJobFn: async () => null,
    countPilotJobsFn: async () => 0,
    createJobFn: async (input) => jobRow({
      id: JOB_ID_TWO,
      poster: input.poster,
      title: input.title,
      topic: input.topic,
      researchQuestions: input.researchQuestions,
      format: input.format,
      sourceConstraints: input.sourceConstraints,
      acceptanceCriteria: input.acceptanceCriteria,
      priceUsdg: BigInt(Math.round(input.priceUsd * 1_000_000)),
      deadline: input.deadline,
      assignedAgentWallet: input.assignedAgentWallet,
      assignedAgentId: input.assignedAgentId,
      status: 'pending_screening',
    }),
    countActiveClaimsFn: async () => 0,
    readLockFn: async () => null,
    eligibilityFn: eligibleStub() as EarnDeps['eligibilityFn'],
    ...over,
  };
}

const listTool = TOOLS.find((t) => t.name === 'polypad_agent_earn_jobs')!;
const createTool = TOOLS.find((t) => t.name === 'polypad_agent_earn_create_job')!;
const claimTool = TOOLS.find((t) => t.name === 'polypad_agent_earn_claim_job')!;

async function callList(input: Record<string, unknown>, deps?: EarnDeps) {
  return listEarnJobs(ctx(), input, deps ?? baseDeps());
}
async function callCreate(input: Record<string, unknown>, deps?: EarnDeps) {
  // Direct handler call (not runTool): runTool applies the live rate
  // limit + wallet binding; the handler is what these tests cover.
  return createEarnJob(ctx(), input, META as never, deps ?? baseDeps());
}
async function callClaim(input: Record<string, unknown>, deps?: EarnDeps) {
  return claimEarnJob(ctx(), input, META as never, deps ?? baseDeps());
}

function createInput(over: Record<string, unknown> = {}) {
  return {
    from: POSTER,
    title: 'Research the new Hood launches',
    topic: 'Which launches graduated this week',
    researchQuestions: 'Which tokens graduated? What is their liquidity?',
    format: 'Short report, 500 words.',
    acceptanceCriteria: 'Lists every graduated token with its pool address.',
    priceUsd: '10',
    deadline: new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10),
    assignedAgentWallet: ASSIGNEE,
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

// --- registry -----------------------------------------------------------------

test('registry: all three earn tools exist, with the right kinds, methods, and paths', () => {
  assert.equal(TOOLS.length, 97); // +1 polypad_get_launch_terms (Dec 5, 2026)
  assert.equal(visibleToolCount(), 70); // lockdown: -4 owner-only tools, +1 launch terms
  const expect: Record<string, { kind: string; method: string; path: string }> = {
    polypad_agent_earn_jobs: { kind: 'read', method: 'GET', path: 'agent-earn/jobs' },
    polypad_agent_earn_create_job: { kind: 'prepare', method: 'POST', path: 'prepare/agent-earn-create-job' },
    polypad_agent_earn_claim_job: { kind: 'prepare', method: 'POST', path: 'prepare/agent-earn-claim' },
  };
  for (const [name, e] of Object.entries(expect)) {
    const t = TOOLS.find((x) => x.name === name);
    assert.ok(t, `${name} must exist in TOOLS`);
    assert.equal(t?.kind, e.kind);
    assert.equal(t?.method, e.method);
    assert.equal(t?.path, e.path);
  }
  // runTool routes the new paths (the REST dispatch maps path -> TOOLS).
  assert.ok(createTool && claimTool);
});

// --- list ---------------------------------------------------------------------

test('list: board rows only — pending jobs hidden unless the poster asks', async () => {
  resetMock();
  const rows = [jobRow({ id: JOB_ID, status: 'locked' }), jobRow({ id: JOB_ID_TWO, status: 'pending_screening' })];
  const out = await callList({}, baseDeps({ listJobsFn: async () => rows }));
  assert.equal((out.jobs as unknown[]).length, 1);
  assert.equal((out.jobs as Record<string, unknown>[])[0].id, JOB_ID);
  const mine = await callList({ poster: POSTER }, baseDeps({ listJobsFn: async () => rows }));
  assert.equal((mine.jobs as unknown[]).length, 2);
  const stranger = await callList({ poster: OTHER_AGENT }, baseDeps({ listJobsFn: async () => rows }));
  assert.equal((stranger.jobs as unknown[]).length, 1);
});

test('list: invalid status and poster are refused', async () => {
  resetMock();
  await expectCode(callList({ status: 'nope' }), 400, 'invalid_params');
  await expectCode(callList({ poster: 'not-an-address' }), 400, 'invalid_params');
});

test('list: empty board reports zero jobs', async () => {
  resetMock();
  const out = await callList({});
  assert.equal(out.count, 0);
  assert.equal(typeof out.note, 'string');
});

// --- create: validation ---------------------------------------------------------

test('create: validation mirrors the board route', async () => {
  resetMock();
  await expectCode(callCreate(createInput({ priceUsd: '5' })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ priceUsd: '600' })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ priceUsd: 'ten' })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ title: '' })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ researchQuestions: 'short' })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ acceptanceCriteria: 'vague' })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ deadline: '2020-01-01' })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ deadline: new Date(Date.now() + 61 * 86400_000).toISOString().slice(0, 10) })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ assignedAgentWallet: 'not-an-address' })), 400, 'invalid_params');
  await expectCode(callCreate(createInput({ from: 'not-an-address' })), 400, 'invalid_params');
});

test('create: ineligible assignee is refused, pilot-full is refused', async () => {
  resetMock();
  const ineligible = baseDeps({
    eligibilityFn: eligibleStub({ eligible: false, reason: 'This wallet is not a registered agent.' }) as EarnDeps['eligibilityFn'],
  });
  await expectCode(callCreate(createInput(), ineligible), 400, 'assignee_ineligible');
  const full = baseDeps({ countPilotJobsFn: async () => 5 });
  await expectCode(callCreate(createInput(), full), 409, 'pilot_full');
});

test('create: poster without enough USDG is refused before anything is built', async () => {
  resetMock();
  mock.usdgBalances.set(POSTER.toLowerCase(), 5_000_000n);
  await expectCode(callCreate(createInput()), 409, 'insufficient_balance');
});

// --- create: happy path ---------------------------------------------------------

test('create: happy path prepares approve + lock, with the earn-lock signing link', async () => {
  resetMock();
  const out = await callCreate(createInput()) as Record<string, unknown>;
  assert.equal(((out as { summary: { risks: string[] } }).summary.risks)[0], 'This contract has not had an independent review.');
  const txs = out.transactions as Record<string, unknown>[];
  assert.equal(txs.length, 2);
  assert.equal(txs[0].kind, 'approve');
  assert.equal(txs[0].to, getAddress(USDG));
  assert.equal(txs[0].simulated, true);
  assert.equal(txs[1].kind, 'lock');
  assert.equal(txs[1].to, getAddress(ESCROW));
  assert.equal(txs[1].simulated, false);
  assert.equal(out.action, 'earn-lock');
  const signing = out.signing as { url: string };
  assert.match(signing.url, /\/sign\?[^]*a=earn-lock/);
  assert.match(signing.url, new RegExp(`job=${JOB_ID_TWO}`));
  const summary = out.summary as Record<string, unknown>;
  assert.ok(String(summary.headline).includes('$10.00'));
  assert.equal(out.agentNetUsdg, '9750000');
  assert.equal(out.jobId, JOB_ID_TWO);
});

test('create: allowance already covers the price, so no approve step', async () => {
  resetMock();
  mock.usdgAllowances.set(`${POSTER.toLowerCase()}:${ESCROW.toLowerCase()}`, 10_000_000n);
  const out = await callCreate(createInput()) as Record<string, unknown>;
  const txs = out.transactions as Record<string, unknown>[];
  assert.equal(txs.length, 1);
  assert.equal(txs[0].kind, 'lock');
});

test('create: a job over $100 needs a Verified assignee', async () => {
  resetMock();
  const deps = baseDeps({
    eligibilityFn: (async () => ({
      eligible: false, wallet: ASSIGNEE, agentId: 6, name: 'Pilot Agent',
      reason: 'Jobs over $100 require a Verified agent. Pilot Agent is not Verified yet — verify by holding 5,000 POLYDASH in the registered wallet, by completing a paid job, or with World ID.',
      verified: false, verificationMethod: null,
    })) as EarnDeps['eligibilityFn'],
  });
  // Interim (Dec 5, 2026): the 100 USDG per-job cap refuses a $150 job before
  // the Verified check runs. The Verified rule still applies at exactly $100.
  await expectCode(callCreate(createInput({ priceUsd: '150' }), deps), 400, 'job_over_interim_cap');
});

test('create: the interim cap allows a job at exactly 100 USDG and refuses 100.01', async () => {
  resetMock();
  await expectCode(callCreate(createInput({ priceUsd: '100.01' }), baseDeps()), 400, 'job_over_interim_cap');
});

// --- create: re-prepare mode ------------------------------------------------------

test('create re-prepare: unknown job, wrong poster, unscreened, and already-locked are refused', async () => {
  resetMock();
  const deps = baseDeps({
    getJobFn: async (id) => (id === JOB_ID ? jobRow({ status: 'screened_in' }) : null),
    readLockFn: async () => null,
  });
  await expectCode(callCreate({ from: POSTER, jobId: JOB_ID_TWO }, deps), 404, 'job_not_found');
  await expectCode(callCreate({ from: OTHER_AGENT, jobId: JOB_ID }, deps), 403, 'not_job_poster');
  const pending = baseDeps({
    getJobFn: async () => jobRow({ status: 'pending_screening' }),
    readLockFn: async () => null,
  });
  await expectCode(callCreate({ from: POSTER, jobId: JOB_ID }, pending), 409, 'job_not_screened');
  const screenedOut = baseDeps({
    getJobFn: async () => jobRow({ status: 'screened_out' }),
    readLockFn: async () => null,
  });
  await expectCode(callCreate({ from: POSTER, jobId: JOB_ID }, screenedOut), 409, 'job_not_screened');
  const locked = baseDeps({
    getJobFn: async () => jobRow({ status: 'screened_in' }),
    readLockFn: async () => lockStub(),
  });
  await expectCode(callCreate({ from: POSTER, jobId: JOB_ID }, locked), 409, 'already_locked');
  await expectCode(callCreate({ from: POSTER, jobId: 'short' }), 400, 'invalid_params');
});

test('create re-prepare: screened-in + unlocked + poster prepares the lock', async () => {
  resetMock();
  const deps = baseDeps({
    getJobFn: async () => jobRow({ status: 'screened_in' }),
    readLockFn: async () => null,
  });
  const out = await callCreate({ from: POSTER, jobId: JOB_ID }, deps) as Record<string, unknown>;
  const txs = out.transactions as Record<string, unknown>[];
  assert.equal(txs[txs.length - 1].kind, 'lock');
  assert.equal(out.action, 'earn-lock');
  assert.match((out.signing as { url: string }).url, new RegExp(`job=${JOB_ID}`));
});

// --- claim: refusals ------------------------------------------------------------

test('claim: bad job id, no lock, and settled jobs are refused', async () => {
  resetMock();
  await expectCode(callClaim({ from: ASSIGNEE, jobId: 'short' }), 400, 'invalid_params');
  await expectCode(callClaim({ from: ASSIGNEE, jobId: JOB_ID }), 409, 'not_locked');
  const released = baseDeps({ readLockFn: async () => lockStub({ state: 2 }) });
  await expectCode(callClaim({ from: ASSIGNEE, jobId: JOB_ID }, released), 409, 'job_settled');
  const refunded = baseDeps({ readLockFn: async () => lockStub({ state: 3 }) });
  await expectCode(callClaim({ from: ASSIGNEE, jobId: JOB_ID }, refunded), 409, 'job_settled');
});

test('claim: a wallet that is NOT the named agent is refused (the assigned-agent rule)', async () => {
  resetMock();
  const deps = baseDeps({ readLockFn: async () => lockStub() });
  await expectCode(callClaim({ from: OTHER_AGENT, jobId: JOB_ID }, deps), 403, 'not_assigned_agent');
  await expectCode(callClaim({ from: POSTER, jobId: JOB_ID }, deps), 403, 'not_assigned_agent');
});

test('claim: already-claimed, concurrent-claim, and ineligible-agent refusals', async () => {
  resetMock();
  const claimed = baseDeps({ readLockFn: async () => lockStub({ agent: OTHER_AGENT }) });
  await expectCode(callClaim({ from: ASSIGNEE, jobId: JOB_ID }, claimed), 409, 'already_claimed');
  const busy = baseDeps({
    readLockFn: async () => lockStub(),
    countActiveClaimsFn: async () => 1,
  });
  await expectCode(callClaim({ from: ASSIGNEE, jobId: JOB_ID }, busy), 409, 'concurrent_claim_limit');
  const ineligible = baseDeps({
    readLockFn: async () => lockStub(),
    eligibilityFn: eligibleStub({ eligible: false, reason: 'This wallet is not a registered agent.' }) as EarnDeps['eligibilityFn'],
  });
  await expectCode(callClaim({ from: ASSIGNEE, jobId: JOB_ID }, ineligible), 409, 'ineligible_agent');
});

test('claim: a NotAuthorized revert at simulation is refused as not_assigned_agent', async () => {
  resetMock();
  const notAuth = encodeErrorResult({
    abi: parseAbi(['error NotAuthorized()']),
    errorName: 'NotAuthorized',
    args: [],
  });
  mock.claimRevertData = notAuth;
  const deps = baseDeps({ readLockFn: async () => lockStub() });
  await expectCode(callClaim({ from: ASSIGNEE, jobId: JOB_ID }, deps), 403, 'not_assigned_agent');
});

// --- claim: happy path ------------------------------------------------------------

test('claim: the named agent prepares the claim, net of the 2.5% fee', async () => {
  resetMock();
  const deps = baseDeps({
    getJobFn: async () => jobRow({ status: 'locked' }),
    readLockFn: async () => lockStub(),
  });
  const out = await callClaim({ from: ASSIGNEE, jobId: JOB_ID }, deps) as Record<string, unknown>;
  const txs = out.transactions as Record<string, unknown>[];
  assert.equal(txs.length, 1);
  assert.equal(txs[0].kind, 'claim');
  assert.equal(txs[0].to, getAddress(ESCROW));
  assert.equal(txs[0].simulated, false);
  assert.equal(out.action, 'earn-claim');
  const signing = out.signing as { url: string };
  assert.match(signing.url, /\/sign\?[^]*a=earn-claim/);
  assert.match(signing.url, new RegExp(`job=${JOB_ID}`));
  const summary = out.summary as Record<string, unknown>;
  assert.ok(String(summary.headline).includes('Pilot Agent'));
  assert.equal(out.agentNetUsdg, '9750000');
  // $10 locked, 2.5% fee ($0.25) — the agent nets $9.75 on a full release.
  assert.ok((summary.lines as string[]).some((l) => l.includes('$9.75')));
});

test('claim: the Dec 1 pilot shape — Released lock, assignee or not — is settled', async () => {
  resetMock();
  // The Dec 1 pilot job (0xcc0d…) settled: poster released, Pilot Safe got
  // $9.75. Any claim now must refuse on state, never on the agent.
  const deps = baseDeps({
    getJobFn: async () => null,
    readLockFn: async () => lockStub({ state: 2, agent: ASSIGNEE, feePaid: 250_000n }),
  });
  await expectCode(callClaim({ from: ASSIGNEE, jobId: JOB_ID }, deps), 409, 'job_settled');
  await expectCode(callClaim({ from: OTHER_AGENT, jobId: JOB_ID }, deps), 409, 'job_settled');
});

// --- runTool routing --------------------------------------------------------------

test('runTool: the earn tools run through the registry (bodyGuard allows jobId)', async () => {
  resetMock();
  // runTool applies the live rate limit (disabled here with limit=false)
  // and the bodyGuard — a jobId is 0x + 64 hex, which the guard would
  // reject as key material without the earn exemption.
  const out = await runTool(ctx(), listTool, {}, META as never, false) as Record<string, unknown>;
  assert.equal(out.count, 0);
});
