// Sybil-resistant Verified tier — unit tests.
// Run from the repo root:  npx tsx lib/agents/verification.test.ts
// No network, no DB, no real money: the chain client and the store are
// fakes, and no transaction is ever submitted. DATABASE_URL is blanked so
// no Prisma call can reach a shared database.
process.env.DATABASE_URL = '';
process.env.NEXT_PUBLIC_AGENT_REGISTRY_ADDRESS = '0x514e352A12F3DB3d4cA649dD328776390e1725eF';
process.env.NEXT_PUBLIC_AGENT_SCORE_ADDRESS = '0x1F7ebaAf16aEAa2F519D2Cc69B6091f908C6C92b';

import test from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '@/lib/db';
import type { AgentVerification } from '@prisma/client';
import {
  checkVerified,
  getVerificationStatus,
  grantPaidJobVerification,
  requiresVerified,
  revokeVerification,
  verifyByStake,
  verifyByWorldId,
  verifyWorldIdProof,
  type VerificationClient,
  type VerificationStore,
} from './verification';
import { TOOLS, visibleTools } from '@/lib/agents-api/v2/tools';
import { verificationStatus } from '@/lib/agents-api/v2/verification';
import { ApiError, makeCtx } from '@/lib/agents-api/v2/core';
import type { PublicClient } from 'viem';

test.after(async () => {
  await prisma.$disconnect().catch(() => undefined);
});

// --- fixtures ---------------------------------------------------------------

const REGISTRY = '0x514e352A12F3DB3d4cA649dD328776390e1725eF';
const POLYDASH = '0x319525528f42167eF7fC18b77b889958080568e4';
const ZERO = '0x0000000000000000000000000000000000000000';

const PILOT_WALLET = '0x655E6F7B3392e20F77FFFA40Db2D755F0294065F';
const QUANT_WALLET = '0x825E0D093D584b3dc0E28AFC1Bebf39a95B693Da';
const ASTRO_WALLET = '0xe38D41b50a4534186e09FB40d3fe4C8b73a892EF';

type AgentRow = { id: number; name: string; wallet: string; active: boolean };
const AGENTS: AgentRow[] = [
  { id: 1, name: 'Quant Trader', wallet: QUANT_WALLET, active: true },
  { id: 2, name: 'Astro Trader', wallet: ASTRO_WALLET, active: true },
  { id: 6, name: 'Pilot Agent', wallet: PILOT_WALLET, active: true },
];

const mock = {
  balances: new Map<string, bigint>([
    [QUANT_WALLET.toLowerCase(), 421_667_198n * 10n ** 18n],
    [ASTRO_WALLET.toLowerCase(), 100n * 10n ** 18n],
    [PILOT_WALLET.toLowerCase(), 0n],
  ]),
  blockNumber: 125_300_000n,
  failBalance: false,
  failRegistry: false,
};

function fakeClient(): VerificationClient {
  return {
    readContract: (async ({ address, functionName, args }: { address: string; functionName: string; args?: readonly unknown[] }) => {
      if (mock.failRegistry && address.toLowerCase() === REGISTRY.toLowerCase()) throw new Error('rpc down');
      if (address.toLowerCase() === REGISTRY.toLowerCase() && functionName === 'getAgent') {
        const row = AGENTS.find((a) => a.id === Number(args?.[0]));
        if (!row) return { wallet: ZERO, agentAccount: ZERO, name: '', stake: 0n, registeredAt: 0n, active: false };
        return { wallet: row.wallet, agentAccount: ZERO, name: row.name, stake: 1000n * 10n ** 18n, registeredAt: 1700000000n, active: row.active };
      }
      if (address.toLowerCase() === REGISTRY.toLowerCase() && functionName === 'agentIdByWallet') {
        const row = AGENTS.find((a) => a.wallet.toLowerCase() === String(args?.[0]).toLowerCase());
        return row ? BigInt(row.id) : 0n;
      }
      if (address.toLowerCase() === POLYDASH.toLowerCase() && functionName === 'balanceOf') {
        if (mock.failBalance) throw new Error('rpc down');
        return mock.balances.get(String(args?.[0]).toLowerCase()) ?? 0n;
      }
      throw new Error(`unexpected call ${functionName}`);
    }) as VerificationClient['readContract'],
    getBlockNumber: (async () => mock.blockNumber) as VerificationClient['getBlockNumber'],
  };
}

/** In-memory store. `fail` makes every read throw (DB outage). */
function fakeStore(): VerificationStore & { rows: Map<number, AgentVerification>; fail: boolean; paidJobs: Map<number, number> } {
  const rows = new Map<number, AgentVerification>();
  const paidJobs = new Map<number, number>();
  const s = {
    rows,
    paidJobs,
    fail: false,
    find: async (agentId: number) => {
      if (s.fail) throw new Error('db down');
      return rows.get(agentId) ?? null;
    },
    findByNullifier: async (nullifierHash: string) => {
      if (s.fail) throw new Error('db down');
      for (const r of rows.values()) if (r.nullifierHash === nullifierHash) return r;
      return null;
    },
    upsert: async (row: { agentId: number; method: 'stake' | 'paid_job' | 'world_id'; evidence: string | null; txHash: string | null; nullifierHash: string | null }) => {
      const now = new Date();
      const full: AgentVerification = {
        ...row,
        verifiedAt: now,
        revokedAt: null,
        revokedReason: null,
        updatedAt: now,
      };
      rows.set(row.agentId, full);
      return full;
    },
    revoke: async (agentId: number, reason: string) => {
      const row = rows.get(agentId) ?? null;
      if (!row) return null;
      const next = { ...row, revokedAt: new Date(), revokedReason: reason };
      rows.set(agentId, next);
      return next;
    },
    countPaidJobs: async (agentId: number) => {
      if (s.fail) throw new Error('db down');
      return paidJobs.get(agentId) ?? 0;
    },
  };
  return s;
}

const client = fakeClient();
const ctx = makeCtx(client as unknown as PublicClient);

// --- the gate -----------------------------------------------------------------

test('requiresVerified: $100 and under is open, over $100 needs Verified', () => {
  assert.equal(requiresVerified(10), false);
  assert.equal(requiresVerified(100), false);
  assert.equal(requiresVerified(100.01), true);
  assert.equal(requiresVerified(500), true);
});

// --- stake path ---------------------------------------------------------------

test('verifyByStake: a wallet holding >= 5,000 POLYDASH verifies', async () => {
  const store = fakeStore();
  const r = await verifyByStake({ agentId: 1 }, { store, client });
  assert.equal(r.ok, true);
  assert.equal(r.status?.verified, true);
  assert.equal(r.status?.method, 'stake');
  assert.equal(r.status?.stakeBalancePolydash, '421667198');
  assert.equal(store.rows.get(1)?.method, 'stake');
  assert.match(store.rows.get(1)?.evidence ?? '', /balance:421667198 POLYDASH @ block 125300000/);
});

test('verifyByStake: a wallet holding 100 POLYDASH is refused with the bar in the reason', async () => {
  const store = fakeStore();
  const r = await verifyByStake({ agentId: 2 }, { store, client });
  assert.equal(r.ok, false);
  assert.match(r.reason ?? '', /100 POLYDASH/);
  assert.match(r.reason ?? '', /5,000/);
  assert.equal(store.rows.has(2), false);
});

test('verifyByStake: an unregistered agent is refused', async () => {
  const store = fakeStore();
  const r = await verifyByStake({ agentId: 99 }, { store, client });
  assert.equal(r.ok, false);
  assert.match(r.reason ?? '', /not registered/);
});

test('verifyByStake: resolves by wallet as well as by id', async () => {
  const store = fakeStore();
  const r = await verifyByStake({ wallet: QUANT_WALLET }, { store, client });
  assert.equal(r.ok, true);
  assert.equal(r.status?.agentId, 1);
});

// --- the live re-check ----------------------------------------------------------

test('checkVerified: a stake row only counts while the balance still clears the bar', async () => {
  const store = fakeStore();
  await verifyByStake({ agentId: 1 }, { store, client });
  assert.deepEqual(await checkVerified(1, { store, client }), { verified: true, method: 'stake', reason: null, degraded: false });
  // Pilot sells down: the balance drops under the bar.
  mock.balances.set(QUANT_WALLET.toLowerCase(), 4_999n * 10n ** 18n);
  try {
    const c = await checkVerified(1, { store, client });
    assert.equal(c.verified, false);
    assert.match(c.reason ?? '', /under the 5,000 POLYDASH bar/);
    assert.equal(c.degraded, false);
  } finally {
    mock.balances.set(QUANT_WALLET.toLowerCase(), 421_667_198n * 10n ** 18n);
  }
});

test('checkVerified: no row is not verified, with the three paths in the reason', async () => {
  const store = fakeStore();
  const c = await checkVerified(6, { store, client });
  assert.equal(c.verified, false);
  assert.equal(c.method, null);
  assert.match(c.reason ?? '', /5,000 POLYDASH/);
  assert.match(c.reason ?? '', /paid escrow job/);
  assert.match(c.reason ?? '', /World ID/);
});

test('checkVerified: a revoked row never counts', async () => {
  const store = fakeStore();
  await verifyByStake({ agentId: 1 }, { store, client });
  await revokeVerification(1, 'stake sold off', { store });
  const c = await checkVerified(1, { store, client });
  assert.equal(c.verified, false);
  assert.match(c.reason ?? '', /revoked/);
});

test('checkVerified: a dead balance read is degraded, never a decision', async () => {
  const store = fakeStore();
  await verifyByStake({ agentId: 1 }, { store, client });
  mock.failBalance = true;
  try {
    const c = await checkVerified(1, { store, client });
    assert.equal(c.verified, false);
    assert.equal(c.degraded, true);
  } finally {
    mock.failBalance = false;
  }
});

test('checkVerified: a dead store is degraded, never "not verified"', async () => {
  const store = fakeStore();
  store.fail = true;
  const c = await checkVerified(1, { store, client });
  assert.equal(c.verified, false);
  assert.equal(c.degraded, true);
  assert.match(c.reason ?? '', /Could not check verification/);
});

// --- paid-job path --------------------------------------------------------------

test('grantPaidJobVerification: grants on first settlement, keeps the first method after that', async () => {
  const store = fakeStore();
  const first = await grantPaidJobVerification(6, '0xjob1', '0xtx1', { store });
  assert.deepEqual(first, { granted: true, alreadyVerified: false, method: 'paid_job' });
  assert.equal(store.rows.get(6)?.evidence, '0xjob1');
  const second = await grantPaidJobVerification(6, '0xjob2', '0xtx2', { store });
  assert.deepEqual(second, { granted: false, alreadyVerified: true, method: 'paid_job' });
  assert.equal(store.rows.get(6)?.evidence, '0xjob1');
});

test('grantPaidJobVerification: does not overwrite a stake verification', async () => {
  const store = fakeStore();
  await verifyByStake({ agentId: 1 }, { store, client });
  const g = await grantPaidJobVerification(1, '0xjob1', '0xtx1', { store });
  assert.deepEqual(g, { granted: false, alreadyVerified: true, method: 'stake' });
});

test('grantPaidJobVerification: a revoked row can be re-earned by a paid job', async () => {
  const store = fakeStore();
  await verifyByStake({ agentId: 1 }, { store, client });
  await revokeVerification(1, 'test revoke', { store });
  const g = await grantPaidJobVerification(1, '0xjob1', '0xtx1', { store });
  assert.equal(g.granted, true);
  assert.equal(store.rows.get(1)?.method, 'paid_job');
  assert.equal(store.rows.get(1)?.revokedAt, null);
});

test('checkVerified: a paid-job row verifies without any balance read', async () => {
  const store = fakeStore();
  await grantPaidJobVerification(6, '0xjob1', '0xtx1', { store });
  mock.failBalance = true;
  try {
    const c = await checkVerified(6, { store, client });
    assert.deepEqual(c, { verified: true, method: 'paid_job', reason: null, degraded: false });
  } finally {
    mock.failBalance = false;
  }
});

// --- status card ------------------------------------------------------------------

test('getVerificationStatus: a paid-job row counts as at least one completed paid job', async () => {
  const store = fakeStore();
  await grantPaidJobVerification(6, '0xjob1', '0xtx1', { store });
  const s = await getVerificationStatus({ agentId: 6 }, { store, client });
  assert.equal(s?.verified, true);
  assert.equal(s?.method, 'paid_job');
  assert.equal(s?.completedPaidJobs, 1);
});

test('getVerificationStatus: unverified agent reports the balance, the bar, and paid jobs', async () => {
  const store = fakeStore();
  store.paidJobs.set(6, 1);
  const s = await getVerificationStatus({ agentId: 6 }, { store, client });
  assert.equal(s?.verified, false);
  assert.equal(s?.method, null);
  assert.equal(s?.stakeBalancePolydash, '0');
  assert.equal(s?.stakeThresholdPolydash, '5000');
  assert.equal(s?.stakeMet, false);
  assert.equal(s?.completedPaidJobs, 1);
  assert.equal(s?.verifiedJobThresholdUsd, 100);
  assert.equal(s?.degraded, false);
});

test('getVerificationStatus: unknown agent is null', async () => {
  const store = fakeStore();
  assert.equal(await getVerificationStatus({ agentId: 99 }, { store, client }), null);
});

test('getVerificationStatus: a dead balance read degrades the card', async () => {
  const store = fakeStore();
  mock.failBalance = true;
  try {
    const s = await getVerificationStatus({ agentId: 6 }, { store, client });
    assert.equal(s?.stakeBalancePolydash, null);
    assert.equal(s?.stakeMet, null);
    assert.equal(s?.degraded, true);
  } finally {
    mock.failBalance = false;
  }
});

// --- World ID ---------------------------------------------------------------------

test('verifyWorldIdProof: without the Worldcoin app configured it reports not-configured, never a network call', async () => {
  delete process.env.WORLD_ID_APP_ID;
  delete process.env.WORLD_ID_ACTION_ID;
  let called = false;
  const r = await verifyWorldIdProof(
    { proof: '0xproof', nullifierHash: '0xnull', merkleRoot: '0xroot' },
    { fetchFn: (async () => { called = true; return new Response('{}'); }) as unknown as typeof fetch },
  );
  assert.deepEqual(r, { success: false, error: 'world_id_not_configured' });
  assert.equal(called, false);
});

test('verifyWorldIdProof: a successful Worldcoin verify passes the proof through', async () => {
  const seen: string[] = [];
  const fetchFn = (async (_url: string, init: { body: string }) => {
    seen.push(init.body);
    return new Response(JSON.stringify({ success: true, action: 'polypad-agent-verify', nullifier_hash: '0xnull' }), { status: 200 });
  }) as unknown as typeof fetch;
  const r = await verifyWorldIdProof(
    { proof: '0xproof', nullifierHash: '0xnull', merkleRoot: '0xroot' },
    { fetchFn, appId: 'app_test', actionId: 'polypad-agent-verify' },
  );
  assert.deepEqual(r, { success: true });
  const body = JSON.parse(seen[0]) as Record<string, string>;
  assert.equal(body.app_id, 'app_test');
  assert.equal(body.action, 'polypad-agent-verify');
  assert.equal(body.nullifier_hash, '0xnull');
});

test('verifyWorldIdProof: a Worldcoin failure surfaces its code', async () => {
  const fetchFn = (async () =>
    new Response(JSON.stringify({ success: false, code: 'invalid_proof', detail: 'bad proof' }), { status: 400 })) as unknown as typeof fetch;
  const r = await verifyWorldIdProof(
    { proof: '0xproof', nullifierHash: '0xnull', merkleRoot: '0xroot' },
    { fetchFn, appId: 'app_test', actionId: 'polypad-agent-verify' },
  );
  assert.equal(r.success, false);
  assert.equal(r.error, 'invalid_proof');
});

test('verifyByWorldId: records the nullifier, and the same nullifier cannot verify a second agent', async () => {
  const store = fakeStore();
  const fetchFn = (async () =>
    new Response(JSON.stringify({ success: true }), { status: 200 })) as unknown as typeof fetch;
  const deps = { store, fetchFn, appId: 'app_test', actionId: 'polypad-agent-verify' };
  const first = await verifyByWorldId(6, { proof: '0xp', nullifierHash: '0xnull1', merkleRoot: '0xr' }, deps);
  assert.deepEqual(first, { ok: true, reason: null });
  assert.equal(store.rows.get(6)?.method, 'world_id');
  assert.equal(store.rows.get(6)?.nullifierHash, '0xnull1');
  const second = await verifyByWorldId(2, { proof: '0xp', nullifierHash: '0xnull1', merkleRoot: '0xr' }, deps);
  assert.equal(second.ok, false);
  assert.match(second.reason ?? '', /already verified a different agent/);
});

// --- MCP registration ---------------------------------------------------------------

test('tools registry: the two verification tools are registered and visible', () => {
  const names = TOOLS.map((t) => t.name);
  assert.ok(names.includes('polypad_agent_verification_status'));
  assert.ok(names.includes('polypad_agent_verify_stake'));
  const visible = visibleTools().map((t) => t.name);
  assert.ok(visible.includes('polypad_agent_verification_status'));
  assert.ok(visible.includes('polypad_agent_verify_stake'));
});

test('MCP handler: verificationStatus with neither agentId nor wallet is invalid_params', async () => {
  await assert.rejects(
    () => verificationStatus(ctx, {}),
    (err: unknown) => err instanceof ApiError && err.code === 'invalid_params' && err.status === 400,
  );
});
