// Agent identity read — degraded-path tests (Defect 1, Dec 3 2026).
// /agents/1 500'd live ("Agent not found") while /agents/scores listed
// Quant Trader #1 (score 435): a cold RPC failure anywhere in the detail
// read re-threw instead of degrading, so a transient chain error became a
// 500 for an agent that exists. These tests inject a fake RPC client and
// assert the read degrades instead of throwing — except for a genuine miss,
// which stays a 404 (AgentNotFoundError).
//
// Run from the repo root:  npx tsx lib/agents/identity.test.ts
// No network, no DB: the RPC client and the funds list are both stubbed.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readAgentIdentity, readAgentIdentityCached, AgentNotFoundError, type IdentityClient } from './identity';

// The reader resolves the registry/score addresses from env at call time.
process.env.NEXT_PUBLIC_AGENT_REGISTRY_ADDRESS = '0x514e352A12F3DB3d4cA649dD328776390e1725eF';
process.env.NEXT_PUBLIC_AGENT_SCORE_ADDRESS = '0x1F7ebaAf16aEAa2F519D2Cc69B6091f908C6C92b';

const ZERO = '0x0000000000000000000000000000000000000000';
const WALLET = '0x1111111111111111111111111111111111111111';
const OTHER_WALLET = '0x2222222222222222222222222222222222222222';

function transportError(): Error {
  // A cold RPC: timeout / endpoint down. Name is a plain Error, never a revert.
  return new Error('HTTP request failed');
}

function revertError(): Error {
  // What viem throws when the chain executes the call and the contract refuses it.
  return Object.assign(new Error('execution reverted'), { name: 'ContractFunctionRevertedError' });
}

function agentRecord(overrides: Record<string, unknown> = {}) {
  return {
    wallet: WALLET,
    agentAccount: ZERO,
    name: 'Quant Trader',
    stake: 1000n * 10n ** 18n,
    registeredAt: 1763000000n,
    active: true,
    ...overrides,
  };
}

function scoreRecord(overrides: Record<string, unknown> = {}) {
  return {
    score: 435,
    performance: 100,
    history: 100,
    activity: 100,
    stake: 100,
    conduct: 35,
    updatedAt: 1763000000n,
    inputsHash: `0x${'ab'.repeat(32)}`,
    exists: true,
    ...overrides,
  };
}

interface FakeBehavior {
  /** agentCount value, or an error to throw from it. */
  count?: bigint | Error;
  /** getAgent value, or an error to throw from it. */
  agent?: Record<string, unknown> | Error;
  /** scores value, or an error to throw from it. */
  score?: Record<string, unknown> | Error;
  /** getBlockNumber value, or an error to throw from it. */
  blockNumber?: bigint | Error;
  /** getLogs value, or an error to throw from it. */
  logs?: unknown[] | Error;
  /** agentKeyOf value, or an error to throw from it. */
  agentKey?: string | Error;
}

function fakeClient(behavior: FakeBehavior): IdentityClient {
  const fail = (v: unknown) => {
    if (v instanceof Error) throw v;
    return v;
  };
  return {
    readContract: async ({ functionName }: { functionName: string }) => {
      switch (functionName) {
        case 'agentCount': return fail(behavior.count ?? 100n);
        case 'getAgent': return fail(behavior.agent ?? agentRecord());
        case 'scores': return fail(behavior.score ?? scoreRecord());
        case 'agentKeyOf': return fail(behavior.agentKey ?? ZERO);
        case 'getOwners': throw new Error('not a Safe');
        default: throw new Error(`unexpected readContract ${functionName}`);
      }
    },
    getBlockNumber: async () => fail(behavior.blockNumber ?? 120300000n) as bigint,
    getLogs: async () => fail(behavior.logs ?? []) as { args: Record<string, unknown> }[],
  } as unknown as IdentityClient;
}

const emptyFunds = async () => ({ phase3: [], v2: [], v3: [], legacy: [] }) as never;
const failingFunds = async (): Promise<never> => {
  throw new Error('funds list down');
};

test('happy path: full identity, not degraded', async () => {
  const identity = await readAgentIdentity(1, fakeClient({}), emptyFunds);
  assert.equal(identity.agentId, 1);
  assert.equal(identity.name, 'Quant Trader');
  assert.equal(identity.wallet, WALLET);
  assert.equal(identity.scored, true);
  assert.equal(identity.score, 435);
  assert.equal(identity.scoreBand, 'New');
  assert.equal(identity.stakePolydash, '1000');
  assert.equal(identity.degraded, false);
  assert.equal(identity.fundsChecked, true);
});

test('cold RPC on agentCount: getAgent proves the agent exists, card still renders', async () => {
  const identity = await readAgentIdentity(2, fakeClient({ count: transportError() }), emptyFunds);
  assert.equal(identity.agentId, 2);
  assert.equal(identity.name, 'Quant Trader');
  assert.equal(identity.score, 435);
  assert.equal(identity.degraded, false);
});

test('cold RPC on agentCount AND getAgent: throws a read error, not a 404', async () => {
  await assert.rejects(
    readAgentIdentity(3, fakeClient({ count: transportError(), agent: transportError() }), emptyFunds),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(!(err instanceof AgentNotFoundError), 'a read failure must not become AgentNotFoundError');
      return true;
    },
  );
});

test('agentCount fails and getAgent reverts: genuine miss stays a 404', async () => {
  await assert.rejects(
    readAgentIdentity(4, fakeClient({ count: transportError(), agent: revertError() }), emptyFunds),
    AgentNotFoundError,
  );
});

test('agentCount fails and getAgent returns a zero wallet: genuine miss stays a 404', async () => {
  await assert.rejects(
    readAgentIdentity(5, fakeClient({ count: transportError(), agent: agentRecord({ wallet: ZERO }) }), emptyFunds),
    AgentNotFoundError,
  );
});

test('count confirms the id is out of range: genuine miss stays a 404', async () => {
  await assert.rejects(
    readAgentIdentity(7, fakeClient({ count: 6n }), emptyFunds),
    AgentNotFoundError,
  );
});

test('score read fails: card renders unscored and degraded, not a throw', async () => {
  const identity = await readAgentIdentity(8, fakeClient({ score: transportError() }), emptyFunds);
  assert.equal(identity.name, 'Quant Trader');
  assert.equal(identity.scored, false);
  assert.equal(identity.score, null);
  assert.equal(identity.degraded, true);
});

test('ERC-8004 log scan fails: identity is null, card renders degraded', async () => {
  const identity = await readAgentIdentity(9, fakeClient({ logs: transportError() }), emptyFunds);
  assert.equal(identity.name, 'Quant Trader');
  assert.equal(identity.erc8004, null);
  assert.equal(identity.degraded, true);
});

test('session-key read fails: key is null, card renders degraded', async () => {
  const identity = await readAgentIdentity(10, fakeClient({ agentKey: transportError() }), emptyFunds);
  assert.equal(identity.name, 'Quant Trader');
  assert.equal(identity.sessionKey, null);
  assert.equal(identity.degraded, true);
});

test('funds list fails: funds unchecked, card renders degraded', async () => {
  const identity = await readAgentIdentity(11, fakeClient({}), failingFunds);
  assert.equal(identity.name, 'Quant Trader');
  assert.deepEqual(identity.fundsManaged, []);
  assert.equal(identity.fundsChecked, false);
  assert.equal(identity.degraded, true);
});

test('cached read: a stale card is served flagged degraded when the fresh read fails', async () => {
  const agentId = 12;
  const good = fakeClient({ agent: agentRecord({ wallet: OTHER_WALLET, name: 'Pilot Agent' }) });
  const primed = await readAgentIdentityCached(agentId, good, emptyFunds);
  assert.equal(primed.name, 'Pilot Agent');
  assert.equal(primed.degraded, false);

  // ttlMs 0 forces the cached entry stale, so the next call re-reads — and
  // the cold RPC fails. The stale card comes back, flagged degraded.
  const cold = fakeClient({ count: transportError(), agent: transportError() });
  const served = await readAgentIdentityCached(agentId, cold, emptyFunds, 0);
  assert.equal(served.name, 'Pilot Agent');
  assert.equal(served.wallet, OTHER_WALLET);
  assert.equal(served.degraded, true);
});

test('cached read with no stale card: a total read failure still throws (page renders it degraded)', async () => {
  await assert.rejects(
    readAgentIdentityCached(13, fakeClient({ count: transportError(), agent: transportError() }), emptyFunds),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.ok(!(err instanceof AgentNotFoundError));
      return true;
    },
  );
});
