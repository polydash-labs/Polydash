// Launch terms (/launch-terms.json and polypad_get_launch_terms) — unit tests.
// Run:  npx tsx --test lib/agents-api/v2/launch-terms.test.ts
// No network, no DB: the chain client is a mock that answers each read by function name.

import test from 'node:test';
import assert from 'node:assert/strict';
import type { PublicClient } from 'viem';
import { makeCtx } from './core';
import { ADDR, EXPLORER } from './config';
import { LAUNCH_TERMS_TTL_MS, launchTerms, launchTermsReads, readLaunchTerms } from './launch-terms';
import { TOOLS, runTool, visibleTools, publicTools } from './tools';
import { listTools, handleMcp } from './mcp';
import { handleV2 } from './router';

const IMPL = '0x2e0026da8f2E151f63A4313aCD1a579172D9D2Ad';
// Values as read live on Robinhood Chain at block 129957276 (Dec 4, 2026).
const LIVE: Record<string, unknown> = {
  PLATFORM_FEE_BPS: 20n, DEFAULT_CREATOR_FEE_BPS: 100n, MAX_CREATOR_FEE_BPS: 500n, CURVE_SUPPLY_BPS: 8000n,
  DEFAULT_TOTAL_SUPPLY: 10n ** 27n, MIN_TOTAL_SUPPLY: 10n ** 24n, MAX_TOTAL_SUPPLY: 10n ** 30n,
  DEFAULT_VIRTUAL_ETH: 15n * 10n ** 17n, MIN_VIRTUAL_ETH: 10n ** 16n, MAX_VIRTUAL_ETH: 1000n * 10n ** 18n,
  MAX_LAUNCH_DELAY: 2592000n, FEE_WALLET_DELAY: 172800n, MAX_ANTI_SNIPER_FEE_BPS: 2000n, MAX_ANTI_SNIPER_FEE_DURATION: 3600n,
  MAX_ANTI_SNIPER_CAP_BLOCKS: 100n, graduationMode: 0, graduationEthTarget: 15n * 10n ** 18n, graduationMarketCapTarget: 150n * 10n ** 18n,
  previewGraduationThreshold: 15n * 10n ** 18n, antiSniperHighFeeBps: 1000n, antiSniperFeeDuration: 300n, antiSniperBlocks: 5n,
  antiSniperCapBps: 100n, postGraduationSellFeeBps: 0n, postGraduationSellFeeDuration: 0n, buybackEnabled: true, buybackBps: 4000n,
  buybackContract: '0x35Ad6AC64fb53ED7154b6e6E0Ef84C6E12d7B193', platformFeeWallet: '0x9a21c75aC263cC43125E70200636f6397f8776d0',
  hook: ADDR.launchFactories[0].hook, launchImplementation: IMPL, owner: '0x9a21c75aC263cC43125E70200636f6397f8776d0',
  allLaunchesLength: 4n, LP_FEE: 0, TICK_SPACING: 200, poolManager: ADDR.poolManager, factory: ADDR.launchFactories[0].factory,
  PAYOUT_WALLET_DELAY: 172800n,
};

type Call = { blockNumber?: bigint; fns: string[] };
function mockClient(opts: { fail?: string[]; block?: bigint } = {}) {
  const calls: Call[] = [];
  let blockReads = 0;
  const client = {
    getBlockNumber: async () => { blockReads += 1; return opts.block ?? 129957276n; },
    multicall: async ({ contracts, blockNumber }: { contracts: { functionName: string }[]; blockNumber?: bigint }) => {
      calls.push({ blockNumber, fns: contracts.map((c) => c.functionName) });
      return contracts.map((c) => {
        if (opts.fail?.includes(c.functionName) || !(c.functionName in LIVE)) return { status: 'failure', error: new Error('reverted') };
        return { status: 'success', result: LIVE[c.functionName] };
      });
    },
  } as unknown as PublicClient;
  return { client, calls, blockReads: () => blockReads };
}

const NAMES = ['polypad_prepare_token_launch', 'polypad_get_launch_terms'];

test('every read is pinned to one block and hits the current factory, hook, or launch implementation', async () => {
  const m = mockClient();
  const t = await readLaunchTerms(makeCtx(m.client), NAMES);
  assert.equal(t.blockNumber, '129957276');
  assert.ok(m.calls.length >= 2);
  for (const c of m.calls) assert.equal(c.blockNumber, 129957276n);
  const targets = new Set(launchTermsReads().map((r) => r.address));
  assert.ok(targets.has(ADDR.launchFactories[0].factory));
  assert.ok(targets.has(ADDR.launchFactories[0].hook));
  assert.equal(t.partial, false);
  assert.equal(t.chainId, 4663);
  assert.equal(t.chain, 'Robinhood Chain');
  assert.match(String(t.generatedAt), /^\d{4}-\d{2}-\d{2}T/);
});

test('values come from the reads, with units and displays', async () => {
  const t = await readLaunchTerms(makeCtx(mockClient().client), NAMES);
  const f = t.fields;
  assert.equal(f.platformFeeBps.value, 20);
  assert.equal(f.platformFeeBps.display, '0.2%');
  assert.equal(f.graduatedPoolPlatformFeeBps.value, 20);
  assert.equal(f.maxCreatorFeeBps.value, 500);
  assert.equal(f.defaultCreatorFeeBps.value, 100);
  assert.equal(f.graduationEthTarget.value, (15n * 10n ** 18n).toString());
  assert.equal(f.graduationEthTarget.unit, 'wei');
  assert.equal(f.graduationEthTarget.display, '15 ETH');
  assert.equal(f.graduationThresholdDefaultLaunch.display, '15 ETH');
  assert.equal(f.graduationMode.display, 'eth_raised');
  assert.equal(f.antiSniperCapBps.display, '1%');
  assert.equal(f.antiSniperFeeDuration.display, '5 minutes');
  assert.equal(f.creatorPayoutWalletDelay.value, 172800);
  assert.equal(f.graduatedPoolManager.value, ADDR.poolManager);
  assert.equal(f.launchImplementation.value, IMPL);
});

test('every on-chain field cites contract, function, block, and an explorer link for that contract', async () => {
  const t = await readLaunchTerms(makeCtx(mockClient().client), NAMES);
  let onchain = 0;
  for (const [k, f] of Object.entries(t.fields)) {
    assert.ok('value' in f && typeof f.unit === 'string', `${k} has value and unit`);
    if (f.source.type === 'onchain') {
      onchain += 1;
      assert.match(f.source.contract, /^0x[0-9a-fA-F]{40}$/, k);
      assert.match(f.source.function, /^[A-Za-z_]+\(.*\)$/, k);
      assert.equal(f.source.blockNumber, '129957276', k);
      assert.equal(f.source.explorerUrl, `${EXPLORER}/address/${f.source.contract}?tab=read_contract`, k);
      assert.match(f.source.verifiedSourceUrl, /^https:\/\/repo\.sourcify\.dev\/4663\/0x/, k);
    } else {
      assert.equal(f.source.type, 'not-on-chain', k);
      assert.ok(f.source.codePath.length > 10, `${k} names its code path`);
      assert.ok(f.source.reason.length > 0, k);
    }
  }
  assert.ok(onchain >= 35, `expected 35+ on-chain fields, got ${onchain}`);
  assert.equal(t.fields.previewGraduationThreshold, undefined);
  assert.equal(t.fields.graduationThresholdDefaultLaunch.source.type === 'onchain' && t.fields.graduationThresholdDefaultLaunch.source.function, 'previewGraduationThreshold(0, 0)');
});

test('a failed read is reported as unavailable and never filled in', async () => {
  const t = await readLaunchTerms(makeCtx(mockClient({ fail: ['graduationEthTarget', 'launchImplementation'] }).client), NAMES);
  assert.equal(t.partial, true);
  assert.equal(t.fields.graduationEthTarget.value, null);
  assert.equal(t.fields.graduationEthTarget.status, 'unavailable');
  // The payout delay depends on the implementation address: with that read failed it is unavailable too.
  assert.equal(t.fields.creatorPayoutWalletDelay.value, null);
  assert.equal(t.fields.creatorPayoutWalletDelay.status, 'unavailable');
  // Other reads still come through.
  assert.equal(t.fields.platformFeeBps.value, 20);
});

test('results are cached per process for the TTL, then re-read', async () => {
  const m = mockClient();
  let now = 1_000_000;
  const ctx = makeCtx(m.client, { now: () => now });
  await launchTerms(ctx, NAMES);
  await launchTerms(ctx, NAMES);
  assert.equal(m.blockReads(), 1);
  now += LAUNCH_TERMS_TTL_MS + 1;
  await launchTerms(ctx, NAMES);
  assert.equal(m.blockReads(), 2);
});

test('MCP launch support is derived from the tool registry, not hardcoded', async () => {
  const yes = await readLaunchTerms(makeCtx(mockClient().client), NAMES);
  assert.equal((yes.mcp as { launchSupport: boolean }).launchSupport, true);
  const no = await readLaunchTerms(makeCtx(mockClient().client), []);
  assert.equal((no.mcp as { launchSupport: boolean }).launchSupport, false);
});

test('tool: polypad_get_launch_terms is registered as a visible, keyless, read-only GET', () => {
  const t = TOOLS.find((x) => x.name === 'polypad_get_launch_terms');
  assert.ok(t);
  assert.equal(t.kind, 'read');
  assert.equal(t.method, 'GET');
  assert.equal(t.path, 'launch-terms');
  assert.equal(t.requiresApiKey, undefined);
  assert.equal(t.requiresAllowlistedKey, undefined);
  assert.deepEqual(t.inputSchema.properties, {});
  assert.ok(visibleTools().some((x) => x.name === 'polypad_get_launch_terms'));
  const listed = listTools().find((x) => x.name === 'polypad_get_launch_terms');
  assert.ok(listed);
  assert.equal(listed.annotations.readOnlyHint, true);
  assert.equal(listed.annotations.destructiveHint, false);
  // Exactly one new registration; names stay unique.
  assert.equal(new Set(TOOLS.map((x) => x.name)).size, TOOLS.length);
  assert.equal(TOOLS.filter((x) => x.path === 'launch-terms').length, 1);
});

test('tool: anonymous runTool returns the same document as the route builder', async () => {
  const m = mockClient();
  const ctx = makeCtx(m.client);
  const out = await runTool(ctx, TOOLS.find((x) => x.name === 'polypad_get_launch_terms')!, {}, { ip: '1.2.3.4', client: null, ref: 'grok', tier: 'free' });
  const direct = await launchTerms(ctx, publicTools().map((x) => x.name));
  assert.deepEqual(out, direct);
  assert.equal((out as unknown as { mcp: { termsTool: string } }).mcp.termsTool, 'polypad_get_launch_terms');
});

test('tool: anonymous MCP tools/call and REST GET both answer', async () => {
  const ctx = makeCtx(mockClient().client);
  const req = new Request('http://localhost/api/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'polypad_get_launch_terms', arguments: {} } }),
  });
  const r = await handleMcp(req, ctx);
  assert.equal(r.status, 200);
  const body = r.body as { result: { isError: boolean; structuredContent: { fields: Record<string, { value: unknown }> } } };
  assert.equal(body.result.isError, false);
  assert.equal(body.result.structuredContent.fields.platformFeeBps.value, 20);

  const rest = await handleV2(new Request('http://localhost/api/agents/v2/launch-terms'), ['launch-terms'], ctx);
  assert.equal(rest.status, 200);
  assert.equal((rest.body as { schema: string }).schema, 'polypad.launch-terms/1');
});

test('copy rules: no superlatives, no safety or review claims, Robinhood Chain in full', async () => {
  const t = await readLaunchTerms(makeCtx(mockClient().client), NAMES);
  const text = JSON.stringify(t);
  for (const w of ['first', 'best', 'top', 'leading', 'premier', 'safe', 'guaranteed', 'audited', 'ROI', 'APY', 'profit']) {
    assert.equal(new RegExp(`\\b${w}\\b`, 'i').test(text), false, `banned word: ${w}`);
  }
  assert.equal(/Robinhood(?! Chain)/.test(text.replace(/robinhoodchain\.blockscout|chain\.robinhood/gi, '')), false);
});
