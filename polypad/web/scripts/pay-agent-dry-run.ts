/**
 * Pay-agent dry run — the full prepare flow against a MOCK chain client.
 * Never touches the live API, never spends anything, no network.
 *
 *   npx tsx scripts/pay-agent-dry-run.ts
 *
 * Scenarios:
 *   1. flag off  -> tools hidden + call refused 409 pay_agent_disabled
 *   2. flag on   -> tool visible; prepare by name, by id, by address
 *   3. digest    -> returned digest matches the recomputed checksum
 *   4. over-cap  -> 25,001 USDG refused amount_too_large
 *   5. confirm   -> 1,001 USDG needs confirmLarge; passes with it
 *   6. bad name  -> unknown name 404 agent_not_found; ambiguous 409
 *   7. self-pay  -> refused invalid_params
 *   8. balance   -> more than the wallet holds refused insufficient_balance
 *   9. polydash  -> POLYDASH by symbol prepares a POLYDASH transfer;
 *                   unknown token refused; amountUsd is USDG-only
 *  10. priced     -> BOW (a fund token with a live price) prepares at the
 *                   live price with the USD value + live score; over
 *                   $25,000 worth refused; over $1,000 worth needs
 *                   confirmLarge; RNJ (no live price) refused; a price
 *                   outage refuses with price_unavailable
 * Exit code 0 only if every scenario passes.
 */
process.env.DATABASE_URL = '';
process.env.PAY_AGENT_ENABLED = 'true';
process.env.NEXT_PUBLIC_AGENT_REGISTRY_ADDRESS = '0x514e352A12F3DB3d4cA649dD328776390e1725eF';
process.env.NEXT_PUBLIC_AGENT_SCORE_ADDRESS = '0x1F7ebaAf16aEAa2F519D2Cc69B6091f908C6C92b';

import { getAddress, type PublicClient } from 'viem';
import { makeCtx } from '../lib/agents-api/v2/core';
import { checksumOf } from '../lib/agents-api/v2/prepared';
import { TOOLS, runTool, visibleTools } from '../lib/agents-api/v2/tools';

const REGISTRY = '0x514e352A12F3DB3d4cA649dD328776390e1725eF';
const SCORE = '0x1F7ebaAf16aEAa2F519D2Cc69B6091f908C6C92b';
const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const POLYDASH = '0x319525528f42167eF7fC18b77b889958080568e4';
const BOW = '0x451b42A15100C340CA12F7c66DE06fac5EA2D751';
const MODULE = '0xB8A927dfd18D87f5a041706b14424CBBA59Db270';
const SENDER = '0x0E03f180C18352Cc96704242A88aA20578E3750E';
const QUANT = '0x825E0D093D584b3dc0E28AFC1Bebf39a95B693Da';

const AGENTS = [
  { id: 1, name: 'Quant Trader', wallet: QUANT, score: 432 },
  { id: 2, name: 'Test Agent', wallet: '0x1111111111111111111111111111111111111111', score: 345 },
  { id: 3, name: 'Test Agent Two', wallet: '0x2222222222222222222222222222222222222222', score: 345 },
];

let senderBalance = 30_000n * 10n ** 6n;
let senderPolydashBalance = 2_000_000n * 10n ** 18n;
let senderBowBalance = 20_000_000n * 10n ** 18n;
/** When true the stubbed DexScreener endpoint throws — a price outage. */
let priceDown = false;

/** The DexScreener token endpoint, stubbed: BOW at the live Dec 4 price
 * ($0.002398), no pairs for any other token. The priced-token prepare
 * reads its live price from this endpoint. */
function stubPriceFetch() {
  (globalThis as Record<string, unknown>).fetch = async (url: string) => {
    const u = String(url);
    if (!u.includes('api.dexscreener.com/latest/dex/tokens/')) throw new Error(`dry run: unexpected fetch ${u}`);
    if (priceDown) throw new Error('mock: DexScreener down');
    const addr = u.split('/').pop()?.toLowerCase() ?? '';
    const pairs = addr === BOW.toLowerCase()
      ? [{ chainId: 'robinhood', dexId: 'uniswap', labels: ['v4'], pairAddress: '0xdba909ac1600a59685928cf317fb953d518d405b4748371889e3cb2932adf4c2', baseToken: { address: BOW, symbol: 'BOW', name: 'Longbow' }, quoteToken: { address: '0x117cc2133c37B721F49dE2A7a74833232B3B4C0C', symbol: 'SPY', name: 'SPDR S&P 500 ETF Trust' }, priceUsd: '0.002398', priceNative: '0.0000033', volume: { h24: 43310.21 }, liquidity: { usd: 124512.37 } }]
      : [];
    const text = JSON.stringify({ schemaVersion: '1.0.0', pairs });
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => text, json: async () => JSON.parse(text) as unknown };
  };
}

function mockClient(): PublicClient {
  const readContract = async (args: { address: string; functionName: string; args?: unknown[] }) => {
    const addr = args.address.toLowerCase();
    const fn = args.functionName;
    const a = args.args ?? [];
    if (addr === REGISTRY.toLowerCase()) {
      if (fn === 'agentCount') return BigInt(AGENTS.length);
      if (fn === 'getAgent') {
        const hit = AGENTS.find((x) => x.id === Number(a[0]));
        if (!hit) throw new Error('agent not found');
        return { wallet: hit.wallet, agentAccount: '0x0000000000000000000000000000000000000000', name: hit.name, stake: 0n, registeredAt: 0n, active: true };
      }
      if (fn === 'agentIdByWallet') return BigInt(AGENTS.find((x) => x.wallet.toLowerCase() === String(a[0]).toLowerCase())?.id ?? 0);
    }
    if (addr === SCORE.toLowerCase() && fn === 'scores') {
      const hit = AGENTS.find((x) => x.id === Number(a[0]));
      if (!hit) throw new Error('score not found');
      return { score: hit.score, performance: 0, history: 0, activity: 0, stake: 0, conduct: 0, updatedAt: 0n, inputsHash: `0x${'00'.repeat(32)}`, exists: true };
    }
    if (addr === USDG.toLowerCase() && fn === 'balanceOf') return senderBalance;
    if (addr === POLYDASH.toLowerCase() && fn === 'balanceOf') return senderPolydashBalance;
    if (addr === BOW.toLowerCase() && fn === 'balanceOf') return senderBowBalance;
    if (addr === MODULE.toLowerCase()) {
      if (fn === 'agentKeyOf') return '0x0000000000000000000000000000000000000000';
      if (fn === 'getPolicy') return { key: '0x0', expiry: 0n, startHour: 0, endHour: 24, exists: false };
      if (fn === 'getPolicyTokens') return [];
      if (fn === 'frozen') return false;
      if (fn === 'isKeyActive') return false;
    }
    throw new Error(`mock: unexpected readContract ${fn} on ${addr}`);
  };
  return {
    readContract,
    getBlockNumber: async () => 120300000n,
    getLogs: async () => [],
    call: async () => ({ data: '0x' }),
    estimateGas: async () => 65_000n,
  } as unknown as PublicClient;
}

const results: { name: string; ok: boolean; detail: string }[] = [];
function check(name: string, ok: boolean, detail: string) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

const META = { client: 'dry-run', tier: 'free' as const, keyId: null, ref: 'dry-run' };
const payTool = TOOLS.find((t) => t.name === 'polypad_pay_agent')!;

async function callPay(input: Record<string, unknown>) {
  return runTool(makeCtx(mockClient()), payTool, input, META as never, false);
}

async function expectCode(name: string, p: Promise<unknown>, code: string) {
  try {
    await p;
    check(name, false, `expected ${code}, call succeeded`);
  } catch (e) {
    check(name, (e as { code?: string }).code === code, `got ${(e as { code?: string }).code ?? (e as Error).message}`);
  }
}

async function main(): Promise<void> {
  // 1. Flag off: hidden + refused.
  process.env.PAY_AGENT_ENABLED = 'false';
  check('flag off: hidden from tools/list', !visibleTools().some((t) => t.name === 'polypad_pay_agent'), `visible=${visibleTools().length}`);
  await expectCode('flag off: call refused 409', callPay({ from: SENDER, recipient: 'Quant Trader', amountUsd: '10' }), 'pay_agent_disabled');
  process.env.PAY_AGENT_ENABLED = 'true';
  check('flag on: visible in tools/list', visibleTools().some((t) => t.name === 'polypad_pay_agent'), `visible=${visibleTools().length}`);

  // 2. Prepare by name, id, address.
  const byName = (await callPay({ from: SENDER, recipient: 'Quant Trader', amountUsd: '10' })) as Record<string, unknown>;
  const txs = byName.transactions as { to: string; data: string; value: string }[];
  check('by name: one unsigned USDG transfer', byName.ok === true && txs.length === 1 && txs[0].to.toLowerCase() === USDG.toLowerCase() && txs[0].data.slice(0, 10) === '0xa9059cbb' && txs[0].value === '0', `to=${txs[0]?.to}`);
  check('by name: recipient enriched', (byName.recipient as { agentId: number; score: number }).agentId === 1 && (byName.recipient as { score: number }).score === 432, JSON.stringify(byName.recipient));
  const byId = (await callPay({ from: SENDER, recipient: '2', amountUsd: '5' })) as Record<string, unknown>;
  check('by id: resolves agent 2', (byId.recipient as { agentId: number }).agentId === 2, '');
  const byAddress = (await callPay({ from: SENDER, recipient: '0x2222222222222222222222222222222222222222', amountUsd: '5' })) as Record<string, unknown>;
  check('by address: resolves agent 3', (byAddress.recipient as { agentId: number }).agentId === 3, '');

  // 3. Digest matches the recomputed checksum.
  const signing = byName.signing as { checksum: string };
  const recomputed = checksumOf({ to: getAddress(USDG), data: txs[0].data as `0x${string}`, value: 0n });
  check('digest: returned digest matches checksum', byName.digest === signing.checksum && signing.checksum === recomputed, `digest=${byName.digest}`);

  // 4-8. Guards.
  await expectCode('over-cap 25,001 refused', callPay({ from: SENDER, recipient: 'Quant Trader', amountUsd: '25001' }), 'amount_too_large');
  await expectCode('1,001 needs confirmLarge', callPay({ from: SENDER, recipient: 'Quant Trader', amountUsd: '1001' }), 'confirm_large_required');
  const confirmed = (await callPay({ from: SENDER, recipient: 'Quant Trader', amountUsd: '1001', confirmLarge: true })) as Record<string, unknown>;
  check('1,001 with confirmLarge passes', confirmed.ok === true, '');
  await expectCode('unknown name 404', callPay({ from: SENDER, recipient: 'Nobody Here', amountUsd: '10' }), 'agent_not_found');
  await expectCode('ambiguous prefix 409', callPay({ from: SENDER, recipient: 'Test', amountUsd: '10' }), 'ambiguous_agent');
  await expectCode('self-pay refused', callPay({ from: SENDER, recipient: SENDER, amountUsd: '10' }), 'invalid_params');
  senderBalance = 5n * 10n ** 6n;
  await expectCode('insufficient balance refused', callPay({ from: SENDER, recipient: 'Quant Trader', amountUsd: '10' }), 'insufficient_balance');

  // 9. POLYDASH (build #2): the mock sender is a plain wallet (no session
  // key), so no cap enforcement applies — the transfer itself is the check.
  senderBalance = 30_000n * 10n ** 6n;
  const poly = (await callPay({ from: SENDER, recipient: 'Quant Trader', token: 'POLYDASH', amountToken: '50000' })) as Record<string, unknown>;
  const polyTxs = poly.transactions as { to: string; data: string; value: string }[];
  check('polydash: one unsigned POLYDASH transfer', poly.ok === true && polyTxs.length === 1 && polyTxs[0].to.toLowerCase() === POLYDASH.toLowerCase() && polyTxs[0].data.slice(0, 10) === '0xa9059cbb' && polyTxs[0].value === '0', `to=${polyTxs[0]?.to}`);
  check('polydash: amount is 50,000 in 18-decimal base units', BigInt(`0x${polyTxs[0].data.slice(74, 138)}`) === 50_000n * 10n ** 18n, `amount=${poly.amount}`);
  check('polydash: signing link carries tk=POLYDASH', ((poly.signing as { url: string }).url ?? '').includes('tk=POLYDASH'), (poly.signing as { url: string }).url ?? '');
  await expectCode('polydash: unknown token refused', callPay({ from: SENDER, recipient: 'Quant Trader', token: 'NOPE', amountToken: '10' }), 'token_not_supported');
  await expectCode('polydash: amountUsd is USDG-only', callPay({ from: SENDER, recipient: 'Quant Trader', token: 'POLYDASH', amountUsd: '10' }), 'invalid_params');
  await expectCode('polydash: over per-payment cap refused', callPay({ from: SENDER, recipient: 'Quant Trader', token: 'POLYDASH', amountToken: '1000001' }), 'amount_too_large');

  // 10. Priced fund token (Dec 4 extension): BOW prepares at the live
  // price, with the USD value and the live recipient score inline.
  stubPriceFetch();
  const bow = (await callPay({ from: SENDER, recipient: 'Quant Trader', token: 'BOW', amountToken: '100' })) as Record<string, unknown>;
  const bowTxs = bow.transactions as { to: string; data: string; value: string }[];
  check('bow: one unsigned BOW transfer', bow.ok === true && bowTxs.length === 1 && bowTxs[0].to.toLowerCase() === BOW.toLowerCase() && bowTxs[0].data.slice(0, 10) === '0xa9059cbb' && bowTxs[0].value === '0', `to=${bowTxs[0]?.to}`);
  check('bow: live price + USD value + live score', bow.tokenPriceUsd === 0.002398 && bow.amountUsdValue === '0.24' && (bow.recipient as { score: number }).score === 432, `price=${bow.tokenPriceUsd} usd=${bow.amountUsdValue} score=${(bow.recipient as { score: number }).score}`);
  check('bow: signing link carries tk=BOW', ((bow.signing as { url: string }).url ?? '').includes('tk=BOW'), (bow.signing as { url: string }).url ?? '');
  check('bow: the tool lists 53 payable tokens with caps', Array.isArray(bow.payableTokens) && bow.payableTokens.length === 53 && (bow.payableTokens as { symbol: string }[]).some((t) => t.symbol === 'BOW'), `count=${(bow.payableTokens as unknown[])?.length}`);
  await expectCode('bow: 11,000,000 BOW ($26,378) over the $25,000 cap', callPay({ from: SENDER, recipient: 'Quant Trader', token: 'BOW', amountToken: '11000000' }), 'amount_too_large');
  await expectCode('bow: 5,000,000 BOW ($11,990) needs confirmLarge', callPay({ from: SENDER, recipient: 'Quant Trader', token: 'BOW', amountToken: '5000000' }), 'confirm_large_required');
  const bowBig = (await callPay({ from: SENDER, recipient: 'Quant Trader', token: 'BOW', amountToken: '5000000', confirmLarge: true })) as Record<string, unknown>;
  check('bow: 5,000,000 BOW with confirmLarge passes', bowBig.ok === true && bowBig.amountUsdValue === '11990.00', `usd=${bowBig.amountUsdValue}`);
  await expectCode('rnj: no live price, refused', callPay({ from: SENDER, recipient: 'Quant Trader', token: 'RNJ', amountToken: '10' }), 'token_not_supported');
  priceDown = true;
  await expectCode('bow: price outage refuses price_unavailable', callPay({ from: SENDER, recipient: 'Quant Trader', token: 'BOW', amountToken: '100' }), 'price_unavailable');
  priceDown = false;

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} scenarios passed. $0 spent, no network, no transactions sent.`);
  if (failed.length > 0) process.exit(1);
}

main().catch((e) => {
  console.error('dry run crashed:', e);
  process.exit(1);
});
