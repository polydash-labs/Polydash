// Token protections for the platform token (POLYDASH) — unit tests.
// Run from polypad/web:  npx tsx lib/agents-api/v2/protections.test.ts
// No network: chain reads are stubbed. POLYDASH is not a launch, so its
// synthetic LaunchInfo must produce honest checks (no launch-hook liquidity
// claim, no creator fee) instead of 404ing like a launch lookup.

import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, type Ctx } from './core';
import { protectionsFor, type LaunchInfo } from './launches';

const POLYDASH = '0x319525528f42167eF7fC18b77b889958080568e4';
const SUPPLY = 1_000_000n * 10n ** 18n;

function ctx(): Ctx {
  const client = {
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === 'balanceOf') return SUPPLY / 20n; // creator holds 5%
      if (functionName === 'poolsByCreator') return [];
      if (functionName === 'totalLockedForToken') return 0n;
      if (functionName === 'bondsByToken') return [];
      throw new Error(`unexpected read ${functionName}`);
    },
    multicall: async () => [],
  } as never;
  return makeCtx(client);
}

function platformLaunch(): LaunchInfo {
  return {
    launch: POLYDASH as `0x${string}`,
    token: POLYDASH as `0x${string}`,
    factoryId: 'platform',
    hook: '0x0000000000000000000000000000000000000000',
    name: 'Polydash',
    symbol: 'POLYDASH',
    imageUri: '',
    description: '',
    creator: '0x00000000000000000000000000000000000000ee',
    creatorFeeBps: 0,
    creatorPayoutWallet: '0x00000000000000000000000000000000000000ee',
    phase: 4,
    phaseName: 'graduated',
    spotPriceWei: 0n,
    realEthRaisedWei: 0n,
    graduationThresholdWei: 0n,
    tokensSoldWei: SUPPLY,
    curveSupplyWei: 0n,
    totalSupplyWei: SUPPLY,
    launchTime: 0,
    devBuyTokensWei: 0n,
    totalCommittedWei: 0n,
    socialLinks: [],
    agentLaunched: false,
    progressPct: 100,
    platformToken: true,
  };
}

test('protectionsFor answers for POLYDASH with honest platform checks', async () => {
  const r = await protectionsFor(ctx(), platformLaunch());
  assert.equal(r.ok, true);
  assert.equal(r.symbol, 'POLYDASH');
  const byId = Object.fromEntries(r.checks.map((c) => [c.id, c]));
  // No launch hook exists — must not claim locked launch liquidity.
  assert.equal(byId.liquidity_locked.status, 'info');
  assert.match(byId.liquidity_locked.plain, /platform token/);
  assert.doesNotMatch(byId.liquidity_locked.plain, /hook holds/);
  // No creator fee / payout wallet on a non-launch token.
  assert.match(byId.creator_fee.plain, /no creator fee/);
  assert.match(byId.creator_holdings.plain, /5%/);
  assert.match(byId.agent_launched.plain, /platform token itself/);
});
