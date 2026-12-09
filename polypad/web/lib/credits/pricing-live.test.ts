import assert from 'node:assert/strict';
import test from 'node:test';
import { getPolydashUsdFromPool } from './pricing';

// Dec 4, 2026 live pool read, pinned as a regression test. Separate file
// so it runs in its own process with a fresh getPolydashUsdFromPool cache
// — pricing.test.ts and pricing-pool.test.ts already populate that cache
// with their own live readings, and a second success read in the same
// process would return the first file's cached price instead of this one.

test('getPolydashUsdFromPool: Dec 4 2026 live slot0 prices POLYDASH at $2.405e-7', async () => {
  // Live StateView.getSlot0 read Dec 4 2026 22:44 PST via drpc
  // (robinhood.drpc.org) on the POLYDASH/WETH V4 1% pool:
  // sqrtPriceX96 = 6048155978974654189687855089681824 (tick 224869,
  // protocolFee 0, lpFee 10000), ETH/USD $1,401.72 (Coinbase spot, same
  // minute) -> WETH per POLYDASH 1.71598387e-10 -> POLYDASH/USD
  // 2.4053289130228771e-7. Same dust scale as the Dec 3 read ($2.788e-7)
  // — the price moved, the order of magnitude did not.
  const liveSqrt = 6048155978974654189687855089681824n;
  const slot0 = { sqrtPriceX96: liveSqrt, tick: 224869, protocolFee: 0, lpFee: 10000 };
  const client = { readContract: async () => slot0 } as never;
  const orig = globalThis.fetch;
  globalThis.fetch = (async (url: unknown) => {
    if (String(url).includes('api.coinbase.com')) {
      return { json: async () => ({ data: { amount: '1401.72' } }) } as unknown as Response;
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  }) as unknown as typeof fetch;
  try {
    const price = await getPolydashUsdFromPool(client);
    assert.ok(price > 0 && price < 1e-5, `expected dust-scale price, got ${price}`);
    assert.ok(
      Math.abs(price - 2.4053289130228771e-7) / 2.4053289130228771e-7 < 0.01,
      `expected ~2.405e-7, got ${price}`,
    );
  } finally {
    globalThis.fetch = orig;
  }
});
