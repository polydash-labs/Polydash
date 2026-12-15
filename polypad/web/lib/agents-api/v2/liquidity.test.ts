import assert from 'node:assert/strict';
import test from 'node:test';
import { makeCtx } from './core';
import {
  buildDistribution, feeLine, liquidityConfig, liquidityStatus, liquidityVerdict,
  listLiquidityPools, parseShape, prepareAddLiquidity, prepareClaimFees,
  prepareCreatePool, prepareRemoveLiquidity, quoteLiquidity, shapeWeight,
} from './liquidity';
import { TOOLS, publicTools } from './tools';

const WALLET = '0x1111111111111111111111111111111111111111';
const TOKEN_X = '0x2222222222222222222222222222222222222222';
const TOKEN_Y = '0x3333333333333333333333333333333333333333';
const META = { ip: 'test', client: null, ref: 'grok', tier: 'free' as const };
// No chain reads happen while undeployed, so a stub client is enough.
const ctx = makeCtx({} as never);

function clearEnv() {
  for (const k of Object.keys(process.env)) {
    if (k.startsWith('POLYPAD_LIQUIDITY_')) delete process.env[k];
  }
}

test('DLMM tools are registered: 4 reads + 4 prepares, DLMM-led titles', () => {
  const names = TOOLS.map((t) => t.name);
  for (const n of [
    'polypad_liquidity_pools', 'polypad_liquidity_pool', 'polypad_liquidity_position',
    'polypad_liquidity_quote', 'polypad_prepare_create_pool', 'polypad_prepare_add_liquidity',
    'polypad_prepare_remove_liquidity', 'polypad_prepare_claim_fees',
  ]) assert.ok(names.includes(n), n);
  const dlmm = TOOLS.filter((t) => /liquidity|create_pool|claim_fees/.test(t.name) && t.title.includes('DLMM'));
  assert.equal(dlmm.length, 8);
  // Flag-gated tools (Longbow/Morpho/Wormhole/pay/stock) are hidden without
  // their env flags, so assert on the registry + DLMM visibility instead.
  assert.ok(TOOLS.length >= 95, `registry tools ${TOOLS.length}`);
  assert.equal(publicTools().filter((t) => t.title.includes('DLMM')).length, 8);
});

test('undeployed by default: testnet chain, honest status, prepares fail closed', async () => {
  clearEnv();
  const cfg = liquidityConfig();
  assert.equal(cfg.deployed, false);
  assert.equal(cfg.chainId, 46630);
  assert.equal(liquidityStatus(cfg).status, 'not deployed yet');
  const pools = await listLiquidityPools(ctx, {});
  assert.equal(pools.deployed, false);
  assert.deepEqual(pools.pools, []);
  for (const prepare of [
    () => prepareCreatePool(ctx, { from: WALLET, tokenX: TOKEN_X, tokenY: TOKEN_Y }, META),
    () => prepareAddLiquidity(ctx, { from: WALLET, tokenX: TOKEN_X, tokenY: TOKEN_Y, amountX: '1' }, META),
    () => prepareRemoveLiquidity(ctx, { from: WALLET, pool: TOKEN_X }, META),
    () => prepareClaimFees(ctx, { from: WALLET, pool: TOKEN_X }, META),
  ]) {
    await assert.rejects(prepare, /not deployed yet/);
  }
});

test('env config flips deployed only with factory + router', () => {
  clearEnv();
  process.env.POLYPAD_LIQUIDITY_FACTORY = TOKEN_X;
  assert.equal(liquidityConfig().deployed, false);
  process.env.POLYPAD_LIQUIDITY_ROUTER = TOKEN_Y;
  const cfg = liquidityConfig();
  assert.equal(cfg.deployed, true);
  assert.equal(cfg.chainId, 46630);
  clearEnv();
});

test('shapes: spot even, curve center-heavy, bid-ask edge-heavy', () => {
  assert.equal(shapeWeight('spot', 0, 10), shapeWeight('spot', 10, 10));
  assert.ok(shapeWeight('curve', 0, 10) > shapeWeight('curve', 10, 10));
  assert.ok(shapeWeight('bid-ask', 10, 10) > shapeWeight('bid-ask', 0, 10));
  assert.equal(parseShape('Bid Ask'), 'bid-ask');
  assert.throws(() => parseShape('triangle'), /shape must be/);
});

test('distribution: exact 1e18 sums, X above center, Y below', () => {
  for (const shape of ['spot', 'curve', 'bid-ask'] as const) {
    const d = buildDistribution(shape, 21);
    assert.equal(d.deltaIds.length, 21);
    assert.equal(d.distributionX.reduce((a, b) => a + b, 0n), 10n ** 18n, shape);
    assert.equal(d.distributionY.reduce((a, b) => a + b, 0n), 10n ** 18n, shape);
    d.deltaIds.forEach((delta, i) => {
      if (delta < 0) assert.equal(d.distributionX[i], 0n);
      if (delta > 0) assert.equal(d.distributionY[i], 0n);
    });
  }
  assert.throws(() => buildDistribution('spot', 20), /odd number/);
  assert.throws(() => buildDistribution('spot', 203), /odd number/);
});

test('quote previews bin math while undeployed, labeled, with verdict + caps', async () => {
  clearEnv();
  const q = await quoteLiquidity(ctx, { shape: 'curve', rangeBins: 21, binStep: 25, amountX: '0.5', amountY: '100' });
  assert.equal(q.preview, true);
  assert.equal(q.deployed, false);
  assert.equal((q.bins as unknown[]).length, 21);
  assert.match(String(q.fee), /never promised/);
  assert.match(String(q.caps), /daily cap/);
  assert.equal((q.safety as { verdict: string }).verdict, 'block');
});

test('fee copy: bin step 25 preset is 0.25%, not 25%', () => {
  // LB preset baseFactor 10000 at binStep 25: 10000*25/1e6 = 0.25%.
  const line = feeLine(25, 10_000, 500);
  assert.match(line, /Base swap fee about 0\.25% per trade/);
  assert.doesNotMatch(line, /about 25%/);
  assert.match(line, /5% of fees go to the protocol/);
});

test('verdict: unchecked cannot pass', () => {
  clearEnv();
  const cfg = { ...liquidityConfig(), deployed: true };
  assert.equal(liquidityVerdict(cfg, {}).verdict, 'caution');
  assert.equal(liquidityVerdict(cfg, { tokenXKnown: false, tokenYKnown: true, poolExists: true }).verdict, 'caution');
  assert.equal(liquidityVerdict(cfg, { tokenXKnown: true, tokenYKnown: true, poolExists: true }).verdict, 'pass');
});
