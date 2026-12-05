/**
 * Pay-agent LIVE verification — the updated prepare flow against the LIVE
 * Robinhood Chain RPC (drpc) and the LIVE DexScreener price endpoint.
 * Prepare-only: nothing is signed, nothing moves, $0 spent.
 *
 *   NEXT_PUBLIC_RPC_URL=https://robinhood.drpc.org npx tsx scripts/pay-agent-live-verify.ts
 *
 * Checks:
 *   (a) a BOW payment (a non-USDG fund token) prepares, and the response
 *       carries the recipient's LIVE on-chain credit score + the live
 *       price + the USD value
 *   (b) the tool lists the payable tokens + per-token caps (payableTokens)
 *   (c) an unlisted token (RNJ, WETH) is refused token_not_supported
 *   (d) a USDG payment through the updated flow still works and still
 *       shows the recipient score
 * Exit code 0 only if every check passes.
 *
 * Senders are read-only stand-ins whose balances are read, never spent:
 * the Ramses BOW/USDG pool holds ~8.6M BOW (a V3 pool contract), and the
 * Pilot Safe holds 9.75 USDG. The recipients are the real registered
 * agents (Quant Trader #1, Pilot #6) so the scores are the live on-chain
 * values.
 */
process.env.DATABASE_URL = '';
process.env.PAY_AGENT_ENABLED = 'true';
process.env.NEXT_PUBLIC_AGENT_REGISTRY_ADDRESS = '0x514e352A12F3DB3d4cA649dD328776390e1725eF';
process.env.NEXT_PUBLIC_AGENT_SCORE_ADDRESS = '0x1F7ebaAf16aEAa2F519D2Cc69B6091f908C6C92b';

import { makeCtx, defaultClient } from '../lib/agents-api/v2/core';
import { TOOLS, runTool } from '../lib/agents-api/v2/tools';

const BOW_POOL = '0x95D1b62891531b9207aD9C79a021bDf6BE452920'; // Ramses BOW/USDG V3 pool — holds ~8.6M BOW
const PILOT_SAFE = '0x655E6F7B3392e20F77FFFA40Db2D755F0294065F'; // Pilot Agent #6 — holds 9.75 USDG
const QUANT_WALLET = '0x825E0D093D584b3dc0E28AFC1Bebf39a95B693Da'; // Quant Trader #1
const RNJ = '0x66e3F409c0bf871b26977a85f7287839748699dD';
const WETH = '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73';

const results: { name: string; ok: boolean; detail: string }[] = [];
function check(name: string, ok: boolean, detail: string) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

const META = { client: 'live-verify', tier: 'free' as const, keyId: null, ref: 'live-verify' };
const payTool = TOOLS.find((t) => t.name === 'polypad_pay_agent')!;

async function callPay(input: Record<string, unknown>) {
  return runTool(makeCtx(defaultClient()), payTool, input, META as never, false);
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
  // (a) BOW from the Ramses pool to Pilot Agent #6 — the non-USDG prepare.
  const bow = (await callPay({ from: BOW_POOL, recipient: 'Pilot', token: 'BOW', amountToken: '100' })) as Record<string, unknown>;
  const bowRecipient = bow.recipient as { agentId: number; name: string; score: number | null; scored: boolean };
  check('(a) BOW prepares: one unsigned BOW transfer', bow.ok === true && (bow.transactions as unknown[]).length === 1, `ok=${bow.ok}`);
  check('(a) BOW: recipient is Pilot Agent #6 with a LIVE score', bowRecipient.agentId === 6 && bowRecipient.scored === true && typeof bowRecipient.score === 'number', `agentId=${bowRecipient.agentId} score=${bowRecipient.score} scored=${bowRecipient.scored}`);
  check('(a) BOW: live price + USD value in the response', typeof bow.tokenPriceUsd === 'number' && bow.tokenPriceUsd > 0 && typeof bow.amountUsdValue === 'string', `price=$${bow.tokenPriceUsd} usdValue=$${bow.amountUsdValue}`);
  const bowLines = (bow.summary as { lines: string[] }).lines.join('\n');
  check('(a) BOW: summary shows the USD value at the live price', /Worth about \$/.test(bowLines), bowLines.split('\n').find((l) => l.includes('Worth about')) ?? '');

  // (b) The tool lists the payable tokens + per-token caps.
  const payable = bow.payableTokens as { symbol: string; maxPerPayment: string }[];
  check('(b) payableTokens lists 53 tokens with caps', Array.isArray(payable) && payable.length === 53 && payable.some((t) => t.symbol === 'BOW' && t.maxPerPayment.includes('$25,000')), `count=${payable?.length}`);
  check('(b) RNJ is not in the payable list', !payable.some((t) => t.symbol === 'RNJ'), '');

  // (c) Unlisted tokens are refused.
  await expectCode('(c) RNJ refused token_not_supported', callPay({ from: BOW_POOL, recipient: 'Pilot', token: 'RNJ', amountToken: '10' }), 'token_not_supported');
  await expectCode('(c) WETH (not on the pay allowlist) refused', callPay({ from: BOW_POOL, recipient: 'Pilot', token: WETH, amountToken: '10' }), 'token_not_supported');

  // (d) USDG from the Pilot Safe to Quant Trader #1 — the updated flow still works.
  const usdg = (await callPay({ from: PILOT_SAFE, recipient: 'Quant Trader', amountUsd: '5' })) as Record<string, unknown>;
  const usdgRecipient = usdg.recipient as { agentId: number; score: number | null; scored: boolean };
  const usdgSender = usdg.sender as { agentId: number; score: number | null } | null;
  check('(d) USDG prepares: one unsigned USDG transfer', usdg.ok === true && (usdg.transactions as unknown[]).length === 1, `ok=${usdg.ok}`);
  check('(d) USDG: recipient Quant Trader #1 with a LIVE score', usdgRecipient.agentId === 1 && usdgRecipient.scored === true && typeof usdgRecipient.score === 'number', `agentId=${usdgRecipient.agentId} score=${usdgRecipient.score}`);
  check('(d) USDG: sender Pilot #6 score inline', usdgSender?.agentId === 6 && typeof usdgSender.score === 'number', `sender agentId=${usdgSender?.agentId} score=${usdgSender?.score}`);
  check('(d) USDG: no live price (static-cap token)', usdg.tokenPriceUsd === null && usdg.amountUsdValue === null, '');

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} live checks passed. $0 spent, nothing signed, nothing sent.`);
  if (failed.length > 0) process.exit(1);
}

main().catch((e) => {
  console.error('live verify crashed:', e);
  process.exit(1);
});
