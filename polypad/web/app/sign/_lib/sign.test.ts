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

test('pay-agent link with tk=POLYDASH parses: body carries token POLYDASH (case-insensitive)', () => {
  const l = parseSignLink(new URLSearchParams(`v=1&a=pay-agent&to=${WALLET}&amt=50000000000000000000000&tk=POLYDASH&f=${WALLET}&ref=grok&h=abcdef012345`));
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.chain, 'hood');
  assert.equal(l.body.token, 'POLYDASH');
  assert.equal(l.body.amount, '50000000000000000000000');
  assert.equal(l.path, 'pay-agent');
  const lower = parseSignLink(new URLSearchParams(`v=1&a=pay-agent&to=${WALLET}&amt=1000&tk=polydash&f=${WALLET}&ref=grok&h=abcdef012345`));
  assert.equal(lower.ok, true);
  if (!lower.ok) return;
  assert.equal(lower.body.token, 'POLYDASH');
});

test('pay-agent link without tk carries no token in the body (USDG default)', () => {
  const l = parseSignLink(new URLSearchParams(`v=1&a=pay-agent&to=${WALLET}&amt=10000000&f=${WALLET}&ref=grok&h=abcdef012345`));
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.body.token, undefined);
});

test('pay-agent link with tk=NOPE is rejected', () => {
  const l = parseSignLink(new URLSearchParams(`v=1&a=pay-agent&to=${WALLET}&amt=10000000&tk=NOPE&f=${WALLET}&ref=grok&h=abcdef012345`));
  assert.equal(l.ok, false);
});

test('pay-agent link with tk=BOW parses on Hood, and is rejected on Arbitrum (BOW is Hood-only)', () => {
  const l = parseSignLink(new URLSearchParams(`v=1&a=pay-agent&to=${WALLET}&amt=100000000000000000000&tk=BOW&f=${WALLET}&ref=grok&h=abcdef012345`));
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.chain, 'hood');
  assert.equal(l.body.token, 'BOW');
  const arb = parseSignLink(new URLSearchParams(`v=1&a=pay-agent&to=${WALLET}&amt=100000000000000000000&tk=BOW&ch=arbitrum&f=${WALLET}&ref=grok&h=abcdef012345`));
  assert.equal(arb.ok, false);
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

// --- fund links with ch (Arbitrum Phase 4) ----------------------------------

const FUND = '0x7c1d31629ac68aebe83f230edbc7eacfc26285ef';

test('fund-create link with ch=arbitrum parses: chain arbitrum, body carries chain', () => {
  const l = swapLink(
    `v=1&a=fund-create&fx=phase6&tpl=1&n=Test+Fund&s=TEST&mp=10000000000000000&rc=2000000000000000000&ef=0&sk=0&rd=604800&ch=arbitrum&f=${WALLET}&ref=grok&h=abcdef012345`,
  );
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.chain, 'arbitrum');
  assert.equal(l.body.chain, 'arbitrum');
  assert.equal(l.path, 'fund-create');
  assert.equal(l.body.templateId, 1);
});

test('fund-create link without ch parses as hood', () => {
  const l = swapLink(
    `v=1&a=fund-create&fx=phase6&tpl=1&n=Test+Fund&s=TEST&mp=10000000000000000&rc=2000000000000000000&f=${WALLET}&ref=grok&h=abcdef012345`,
  );
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.chain, 'hood');
  assert.equal(l.body.chain, undefined);
});

test('fund-mint link with ch=arbitrum parses, ch=solana is rejected', () => {
  const l = swapLink(`v=1&a=fund-mint&fund=${FUND}&q=2&ch=arbitrum&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.chain, 'arbitrum');
  assert.equal(l.body.chain, 'arbitrum');
  assert.equal(l.body.fund, FUND);
  assert.equal(l.body.quantity, 2);
  const bad = swapLink(`v=1&a=fund-mint&fund=${FUND}&q=2&ch=solana&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(bad.ok, false);
});

test('fund-mint-from-earnings link parses: fund, qty, pinned USDG amount, slippage, venue', () => {
  const l = swapLink(`v=1&a=fund-mint-from-earnings&fund=${FUND}&q=1&amt=15857645&sl=100&ag=velora&ch=hood&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.path, 'fund-mint-from-earnings');
  assert.equal(l.chain, 'hood');
  assert.equal(l.body.fund, FUND);
  assert.equal(l.body.quantity, 1);
  assert.equal(l.body.amountIn, '15857645');
  assert.equal(l.body.slippageBps, 100);
  assert.equal(l.body.aggregator, 'velora');
  const bad = swapLink(`v=1&a=fund-mint-from-earnings&fund=${FUND}&ag=unknown&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(bad.ok, false);
});

test('fund-redeem link with ch=arbitrum parses: chain arbitrum, ids carried', () => {
  const l = swapLink(`v=1&a=fund-redeem&fund=${FUND}&ids=1,2,3&ch=arbitrum&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.chain, 'arbitrum');
  assert.equal(l.body.chain, 'arbitrum');
  assert.deepEqual(l.body.ids, ['1', '2', '3']);
});

// --- Morpho (Arbitrum) links ------------------------------------------------

const MORPHO_MID = `0x${'aa'.repeat(32)}`;

test('morpho-supply link parses: chain arbitrum, marketId + amountBase carried', () => {
  const l = swapLink(`v=1&a=morpho-supply&mid=${MORPHO_MID}&amt=100000000&ch=arbitrum&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.chain, 'arbitrum');
  assert.equal(l.path, 'morpho-supply');
  assert.equal(l.body.market, MORPHO_MID);
  assert.equal(l.body.amountBase, '100000000');
  assert.equal(l.body.chain, 'arbitrum');
});

test('morpho-borrow link parses with optional collateral; morpho-close carries only mid', () => {
  const b = swapLink(`v=1&a=morpho-borrow&mid=${MORPHO_MID}&amt=100000000&col=100000000000000000&ch=arbitrum&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(b.ok, true);
  if (!b.ok) return;
  assert.equal(b.body.collateralAmountBase, '100000000000000000');
  const c = swapLink(`v=1&a=morpho-close&mid=${MORPHO_MID}&ch=arbitrum&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(c.ok, true);
  if (!c.ok) return;
  assert.equal(c.path, 'morpho-close');
  assert.equal(c.body.market, MORPHO_MID);
});

test('morpho-repay link takes amt or all, exactly one; withdraw the same', () => {
  const r = swapLink(`v=1&a=morpho-repay&mid=${MORPHO_MID}&all=1&ch=arbitrum&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.body.all, true);
  const both = swapLink(`v=1&a=morpho-repay&mid=${MORPHO_MID}&amt=100&all=1&ch=arbitrum&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(both.ok, false);
  const neither = swapLink(`v=1&a=morpho-withdraw-collateral&mid=${MORPHO_MID}&ch=arbitrum&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(neither.ok, false);
});

test('morpho links require ch=arbitrum and a 64-hex marketId', () => {
  const noCh = swapLink(`v=1&a=morpho-supply&mid=${MORPHO_MID}&amt=100000000&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(noCh.ok, false);
  const hood = swapLink(`v=1&a=morpho-supply&mid=${MORPHO_MID}&amt=100000000&ch=hood&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(hood.ok, false);
  const badMid = swapLink(`v=1&a=morpho-supply&mid=0x1234&amt=100000000&ch=arbitrum&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(badMid.ok, false);
});

// --- agent-earn links -----------------------------------------------------------

const EARN_JOB = '0xcc0dfb1d1e1ca31267b757fb60250843c313e10aa53837d05f5be9b74fb656e0';

test('earn-lock link parses: path agent-earn-create-job, body carries jobId', () => {
  const l = swapLink(`v=1&a=earn-lock&job=${EARN_JOB}&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.path, 'agent-earn-create-job');
  assert.equal(l.body.jobId, EARN_JOB);
  assert.equal(l.chain, 'hood');
});

test('earn-claim link parses: path agent-earn-claim, body carries jobId', () => {
  const l = swapLink(`v=1&a=earn-claim&job=${EARN_JOB}&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.path, 'agent-earn-claim');
  assert.equal(l.body.jobId, EARN_JOB);
  assert.equal(l.chain, 'hood');
});

test('earn links reject a short job id, and a 64-hex value in any other field still trips the key guard', () => {
  const short = swapLink(`v=1&a=earn-claim&job=0x1234&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(short.ok, false);
  const smuggled = swapLink(`v=1&a=earn-claim&job=${EARN_JOB}&note=${EARN_JOB}&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(smuggled.ok, false);
  if (!smuggled.ok) assert.equal(smuggled.keyMaterial, true);
});

// --- staking links -----------------------------------------------------------

const PD_POOL = '0x0F50043E172B8652bb786C4F14f30c415E5760AB';
const POLYDASH_TOK = '0x319525528f42167eF7fC18b77b889958080568e4';

test('stake-stake link parses: path stake, body carries pool + decimal amount', () => {
  const l = swapLink(`v=1&a=stake-stake&pool=${PD_POOL}&amt=100&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.path, 'stake');
  assert.equal(l.body.pool, PD_POOL);
  assert.equal(l.body.amount, '100');
  assert.equal(l.chain, 'hood');
});

test('stake-unstake link parses: all=true rebuilds, shares ride as base units', () => {
  const all = swapLink(`v=1&a=stake-unstake&pool=${PD_POOL}&all=true&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(all.ok, true);
  if (!all.ok) return;
  assert.equal(all.path, 'stake-unstake');
  assert.equal(all.body.all, true);
  const shares = swapLink(`v=1&a=stake-unstake&pool=${PD_POOL}&amt=1000000000000000000000&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(shares.ok, true);
  if (!shares.ok) return;
  assert.equal(shares.body.shares, '1000000000000000000000');
});

test('stake-claim link parses: path stake-claim, body carries pool', () => {
  const l = swapLink(`v=1&a=stake-claim&pool=${PD_POOL}&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.path, 'stake-claim');
  assert.equal(l.body.pool, PD_POOL);
});

test('stake-create-pool link parses: short params map to the full create body', () => {
  const l = swapLink(`v=1&a=stake-create-pool&st=${POLYDASH_TOK}&rt=${POLYDASH_TOK}&ramt=1000000&d=365&fee=100&n=Test%20Pool&stt=2026-12-10T00:00:00.000Z&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(l.ok, true);
  if (!l.ok) return;
  assert.equal(l.path, 'stake-create-pool');
  assert.equal(l.body.stakeToken, POLYDASH_TOK);
  assert.equal(l.body.rewardToken, POLYDASH_TOK);
  assert.equal(l.body.rewardAmount, '1000000');
  assert.equal(l.body.durationDays, 365);
  assert.equal(l.body.claimFeeBps, 100);
  assert.equal(l.body.name, 'Test Pool');
  assert.equal(l.body.startTime, '2026-12-10T00:00:00.000Z');
});

test('staking links reject a bad pool, a zero amount, and an out-of-range fee', () => {
  const badPool = swapLink(`v=1&a=stake-stake&pool=0x1234&amt=100&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(badPool.ok, false);
  const zero = swapLink(`v=1&a=stake-stake&pool=${PD_POOL}&amt=0&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(zero.ok, false);
  const badFee = swapLink(`v=1&a=stake-create-pool&st=${POLYDASH_TOK}&rt=${POLYDASH_TOK}&ramt=100&d=365&fee=600&n=Test&stt=2026-12-10T00:00:00.000Z&f=${WALLET}&ref=grok&h=abcdef012345`);
  assert.equal(badFee.ok, false);
});
