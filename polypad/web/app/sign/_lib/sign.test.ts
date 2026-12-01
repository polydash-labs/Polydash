// /sign page: Arbitrum link parsing + step checks (Phase 2, Nov 30, 2026).
// Run from the repo root:  npx tsx app/sign/_lib/sign.test.ts
// No network, no wallet: pure functions over a parsed link and a fake
// prepared action. The live end-to-end check (real wallet switching to
// 42161) is in the build record — it needs a browser + wallet.

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSignLink, type ParsedLink } from './link';
import { allowedTargets, chainName, checkSteps, explorerFor, fingerprint, isSupportedChain, type Prepared } from './prepared';

const WETH_ARB = '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1';
const USDC_ARB = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
const VELORA_ROUTER_ARB = '0x2222222222222222222222222222222222222222';
const WALLET = '0x1111111111111111111111111111111111111111';
const ARB_ROUTER = '0xa51afafe0263b40edaef0df8781ea9aa03e381a3';

function swapLink(params: string): ParsedLink {
  return parseSignLink(new URLSearchParams(params));
}

function arbPrepared(overrides: Partial<Prepared> = {}): Prepared {
  const step = {
    step: 1,
    kind: 'swap',
    description: 'Swap on Velora.',
    chainId: 42161,
    from: WALLET,
    to: VELORA_ROUTER_ARB,
    data: `0x12345678${'00'.repeat(32)}` as `0x${string}`,
    value: '10000000000000000',
    gas: '120000',
    simulated: true,
  };
  return {
    ok: true,
    action: 'swap',
    chainId: 42161,
    targets: [VELORA_ROUTER_ARB, WETH_ARB],
    summary: { headline: 'Swap 0.01 ETH for USDC via Velora on Arbitrum One', lines: [], risks: [] },
    transactions: [step],
    signing: { checksum: 'abcdef012345' },
    warnings: [],
    ...overrides,
  };
}

// --- link parsing -----------------------------------------------------------

test('swap link with ch=arbitrum parses: chain arbitrum, body carries chain', () => {
  const l = swapLink(
    `v=1&a=swap&ti=${WETH_ARB}&to=${USDC_ARB}&amt=10000000000000000&sl=100&ag=velora&ch=arbitrum&f=${WALLET}&ref=grok&h=abcdef012345`,
  );
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.chain, 'arbitrum');
  assert.equal(l.body.chain, 'arbitrum');
  assert.equal(l.body.aggregator, 'velora');
  assert.equal(l.path, 'swap');
  assert.deepEqual(l.linkAddresses, [WETH_ARB, USDC_ARB]);
});

test('swap link without ch parses as Hood and carries no chain in the body', () => {
  const l = swapLink(
    `v=1&a=swap&ti=${WETH_ARB}&to=${USDC_ARB}&amt=10000000000000000&sl=100&ag=velora&f=${WALLET}&ref=grok&h=abcdef012345`,
  );
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.chain, 'hood');
  assert.equal(l.body.chain, undefined);
});

test('swap link with ch=solana is rejected', () => {
  const l = swapLink(
    `v=1&a=swap&ti=${WETH_ARB}&to=${USDC_ARB}&amt=10000000000000000&sl=100&ch=solana&f=${WALLET}&ref=grok&h=abcdef012345`,
  );
  assert.equal(l.ok, false);
});

test('non-swap links stay Hood: a buy link with ch=arbitrum is rejected as unknown', () => {
  // `ch` is only a swap and pay-agent parameter; no other action accepts it.
  const l = parseSignLink(new URLSearchParams(`v=1&a=buy&t=${WETH_ARB}&amt=10000000000000000&sl=100&ch=arbitrum&f=${WALLET}&ref=grok&h=abcdef012345`));
  assert.equal(l.ok, false);
});

test('pay-agent link with ch=arbitrum parses: chain arbitrum, body carries chain', () => {
  const l = parseSignLink(new URLSearchParams(`v=1&a=pay-agent&to=${WALLET}&amt=10000000&ch=arbitrum&f=${WALLET}&ref=grok&h=abcdef012345`));
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.chain, 'arbitrum');
  assert.equal(l.body.chain, 'arbitrum');
  assert.equal(l.body.recipient, WALLET);
  assert.equal(l.body.amount, '10000000');
  assert.equal(l.path, 'pay-agent');
});

test('pay-agent link without ch parses as Hood and carries no chain in the body', () => {
  const l = parseSignLink(new URLSearchParams(`v=1&a=pay-agent&to=${WALLET}&amt=10000000&f=${WALLET}&ref=grok&h=abcdef012345`));
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.chain, 'hood');
  assert.equal(l.body.chain, undefined);
});

test('pay-agent link with ch=solana is rejected', () => {
  const l = parseSignLink(new URLSearchParams(`v=1&a=pay-agent&to=${WALLET}&amt=10000000&ch=solana&f=${WALLET}&ref=grok&h=abcdef012345`));
  assert.equal(l.ok, false);
});

// --- step checks ------------------------------------------------------------

test('checkSteps accepts an Arbitrum prepare whose step targets the API allowlist', () => {
  const p = arbPrepared();
  assert.equal(checkSteps(p, WALLET, [WETH_ARB, USDC_ARB]), null);
});

test('checkSteps accepts an Arbitrum Uniswap step to the Arbitrum Universal Router', () => {
  const p = arbPrepared({
    targets: [ARB_ROUTER, WETH_ARB],
    transactions: [{ ...arbPrepared().transactions[0], to: ARB_ROUTER }],
  });
  assert.equal(checkSteps(p, WALLET, [WETH_ARB, USDC_ARB]), null);
});

test('checkSteps refuses a step on a different chain than the prepared action', () => {
  const p = arbPrepared({
    transactions: [{ ...arbPrepared().transactions[0], chainId: 4663 }],
  });
  const refusal = checkSteps(p, WALLET, [WETH_ARB, USDC_ARB]);
  assert.match(refusal ?? '', /different chain/);
});

test('checkSteps refuses an unsupported chain', () => {
  const p = arbPrepared({ chainId: 1 });
  const refusal = checkSteps(p, WALLET, [WETH_ARB, USDC_ARB]);
  assert.match(refusal ?? '', /not for a supported chain/);
});

test('checkSteps still refuses a step to an address the API did not return', () => {
  const p = arbPrepared({
    targets: [WETH_ARB],
    transactions: [{ ...arbPrepared().transactions[0], to: '0x9999999999999999999999999999999999999999' }],
  });
  const refusal = checkSteps(p, WALLET, [WETH_ARB, USDC_ARB]);
  assert.match(refusal ?? '', /did not return for this action/);
});

test('checkSteps still accepts a Hood prepare unchanged', () => {
  const p: Prepared = {
    ok: true,
    action: 'swap',
    chainId: 4663,
    targets: ['0x8876789976decbfcbbbe364623c63652db8c0904'],
    summary: { headline: 'Swap', lines: [], risks: [] },
    transactions: [{
      step: 1, kind: 'swap', description: 'Swap on Uniswap.', chainId: 4663, from: WALLET,
      to: '0x8876789976decbfcbbbe364623c63652db8c0904',
      data: `0x12345678${'00'.repeat(32)}` as `0x${string}`, value: '10000000000000000', gas: '120000', simulated: true,
    }],
    signing: {},
    warnings: [],
  };
  assert.equal(checkSteps(p, WALLET, []), null);
});

// --- fingerprint + chain helpers --------------------------------------------

test('fingerprint differs by chain and defaults to Hood', () => {
  const tx = { to: VELORA_ROUTER_ARB, data: `0x12345678${'00'.repeat(32)}` as `0x${string}`, value: '10000000000000000' };
  assert.notEqual(fingerprint(tx, 42161), fingerprint(tx, 4663));
  assert.equal(fingerprint(tx), fingerprint(tx, 4663));
  assert.equal(fingerprint(tx, 42161).length, 12);
});

test('chain helpers name both chains', () => {
  assert.equal(isSupportedChain(4663), true);
  assert.equal(isSupportedChain(42161), true);
  assert.equal(isSupportedChain(1), false);
  assert.equal(chainName(42161), 'Arbitrum One');
  assert.equal(chainName(4663), 'Robinhood Chain');
  assert.equal(explorerFor(42161), 'https://arbiscan.io');
  assert.equal(explorerFor(4663), 'https://robinhoodchain.blockscout.com');
});

test('allowedTargets includes the API targets list', () => {
  const allowed = allowedTargets(arbPrepared(), [WETH_ARB, USDC_ARB]);
  assert.ok(allowed.has(VELORA_ROUTER_ARB.toLowerCase()));
  assert.ok(allowed.has(ARB_ROUTER.toLowerCase()), 'the Arbitrum Universal Router is a fixed allowed target');
  assert.ok(allowed.has(WETH_ARB.toLowerCase()));
});
