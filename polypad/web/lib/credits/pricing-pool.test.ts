import assert from 'node:assert/strict';
import test from 'node:test';
import { getPolydashUsdFromPool, polydashWethFromSqrtPrice } from './pricing';
import { POLYDASH_ADDRESS } from '../x402/constants';

// Tuple-form slot0 + exact-ratio price math for the on-chain POLYDASH
// price path (Defect 2 fix). Separate file so it runs in its own process
// with a fresh getPolydashUsdFromPool cache — pricing.test.ts already
// populates that cache with the live pool reading.

const ETHER = 10n ** 18n;
const Q96 = 2n ** 96n;

test('token ordering: WETH sorts below POLYDASH, so currency0 is WETH', () => {
  // WETH 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73 (lib/total-tvl.ts).
  // This ordering is what makes WETH-per-POLYDASH = 2^192 / sqrtPriceX96^2
  // the correct direction — if POLYDASH were currency0 the formula would
  // invert and the price would come out ~1e17x too high.
  const WETH = '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73';
  assert.ok(WETH.toLowerCase() < POLYDASH_ADDRESS.toLowerCase());
});

test('getPolydashUsdFromPool: tuple-form slot0, exact ratio 2^96 * 10^5', async () => {
  // sqrtPriceX96 = 2^96 * 10^5 -> (2^96 / sqrtPriceX96)^2 = 1e-10, so
  // 1 POLYDASH = 1e-10 WETH. At stubbed ETH/USD $2000 that is $2e-7.
  // viem returns slot0 as an array-like tuple; pricing.ts reads
  // slot0.sqrtPriceX96 ?? slot0[0] — this mock returns a plain array, so
  // it exercises the slot0[0] branch.
  const sqrtPriceX96 = Q96 * 100_000n;
  assert.equal(polydashWethFromSqrtPrice(sqrtPriceX96, ETHER), 10n ** 8n); // 1e-10 WETH
  const client = { readContract: async () => [sqrtPriceX96, 0, 0, 0] } as never;
  const orig = globalThis.fetch;
  globalThis.fetch = (async (url: unknown) => {
    if (String(url).includes('api.coinbase.com')) {
      return { json: async () => ({ data: { amount: '2000' } }) } as unknown as Response;
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  }) as unknown as typeof fetch;
  try {
    const price = await getPolydashUsdFromPool(client);
    assert.ok(Math.abs(price - 2e-7) / 2e-7 < 1e-9, `expected $2e-7, got ${price}`);
  } finally {
    globalThis.fetch = orig;
  }
});
