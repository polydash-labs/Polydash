import assert from 'node:assert/strict';
import test from 'node:test';
import { centsFromUsd6, getPolydashUsdForTopup, getPolydashUsdFromPool, isFresh, polydashWethFromSqrtPrice, quoteTopup, usd6FromWei } from './pricing';

const ETHER = 10n ** 18n;
const Q96 = 2n ** 96n;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The same math as lib/total-tvl.ts, written the way total-tvl states it:
 * WETH per POLYDASH = (2^96 / sqrtPriceX96)^2, so
 * wethWei = polydashWei * (2^96)^2 / sqrtPriceX96^2.
 * polydashWethFromSqrtPrice states it as amount * 2^192 / sqrtPriceX96^2 —
 * the two must agree exactly.
 */
function totalTvlWeth(sqrtPriceX96: bigint, amountWei: bigint): bigint {
  return (amountWei * Q96 * Q96) / (sqrtPriceX96 * sqrtPriceX96);
}

test('sqrtPriceX96 = 2^96 means 1 POLYDASH = 1 WETH (matches total-tvl math)', () => {
  // sqrtPriceX96 = 2^96 -> (2^96 / 2^96)^2 = 1, so 1 POLYDASH buys 1 WETH.
  assert.equal(polydashWethFromSqrtPrice(Q96, ETHER), ETHER);
  assert.equal(polydashWethFromSqrtPrice(Q96, ETHER), totalTvlWeth(Q96, ETHER));
});

test('sqrtPriceX96 hand-computed ratios: 2^97 -> 1/4, 3*2^96 -> 1/9', () => {
  // sqrtPriceX96 = 2^97 -> (2^96 / 2^97)^2 = (1/2)^2 = 1/4.
  // 4 POLYDASH -> 1 WETH.
  assert.equal(polydashWethFromSqrtPrice(2n * Q96, 4n * ETHER), ETHER);
  assert.equal(polydashWethFromSqrtPrice(2n * Q96, 4n * ETHER), totalTvlWeth(2n * Q96, 4n * ETHER));
  // sqrtPriceX96 = 3 * 2^96 -> (1/3)^2 = 1/9. 9 POLYDASH -> 1 WETH.
  assert.equal(polydashWethFromSqrtPrice(3n * Q96, 9n * ETHER), ETHER);
  assert.equal(polydashWethFromSqrtPrice(3n * Q96, 9n * ETHER), totalTvlWeth(3n * Q96, 9n * ETHER));
});

test('sqrtPriceX96 edge cases: zero price, zero amount, sqrtPriceX96 = 1', () => {
  assert.equal(polydashWethFromSqrtPrice(0n, ETHER), 0n);
  assert.equal(polydashWethFromSqrtPrice(Q96, 0n), 0n);
  // sqrtPriceX96 = 1 -> amount * 2^192 / 1.
  assert.equal(polydashWethFromSqrtPrice(1n, 1n), 2n ** 192n);
});

test('doubling sqrtPriceX96 quarters the WETH out', () => {
  const amount = 8n * ETHER;
  const atBase = polydashWethFromSqrtPrice(Q96, amount);
  const atDouble = polydashWethFromSqrtPrice(2n * Q96, amount);
  assert.equal(atBase, amount);
  assert.equal(atDouble, amount / 4n);
});

test('usd6FromWei: 1 ETH at $2000 is $2000.000000', () => {
  assert.equal(usd6FromWei(ETHER, 2000), 2_000_000_000n);
  assert.equal(usd6FromWei(ETHER / 2n, 2000), 1_000_000_000n);
});

test('usd6FromWei: POLYDASH-scale dust price keeps 12-dp precision', () => {
  // 1 POLYDASH at $0.000000194 is worth $0.000000194 = 0.194 usd6 units,
  // which floors to 0 — but the 12-dp price must survive: at 6 dp the
  // price itself would round to $0 and even a huge amount would be 0.
  assert.equal(usd6FromWei(ETHER, 0.000000194), 0n);
  // 10 POLYDASH = $0.00000194 -> 1.94 usd6 units -> 1n (floored).
  assert.equal(usd6FromWei(10n * ETHER, 0.000000194), 1n);
  // 1,000,000 POLYDASH = $0.194 -> 194_000 usd6 units.
  assert.equal(usd6FromWei(10n ** 24n, 0.000000194), 194_000n);
});

test('usd6FromWei: invalid or too-small prices credit nothing', () => {
  assert.equal(usd6FromWei(ETHER, 0), 0n);
  assert.equal(usd6FromWei(ETHER, -5), 0n);
  assert.equal(usd6FromWei(ETHER, Number.NaN), 0n);
  assert.equal(usd6FromWei(ETHER, Number.POSITIVE_INFINITY), 0n);
  // $1e-13 rounds to 0 at 12 dp, so even 1 ETH is worth 0 usd6.
  assert.equal(usd6FromWei(ETHER, 1e-13), 0n);
  assert.equal(usd6FromWei(0n, 2000), 0n);
});

test('centsFromUsd6 floors: dust under 1 cent is 0', () => {
  assert.equal(centsFromUsd6(0n), 0);
  assert.equal(centsFromUsd6(9_999n), 0); // $0.009999 -> dust
  assert.equal(centsFromUsd6(10_000n), 1); // exactly $0.01
  assert.equal(centsFromUsd6(19_999n), 1); // $0.019999 floors to 1c
  assert.equal(centsFromUsd6(25_000n), 2);
  assert.equal(centsFromUsd6(2_000_000_000n), 200_000); // $2000
});

test('cents round-trip: 1M POLYDASH at $0.000000194 is 19 cents, 1 token is dust', () => {
  assert.equal(centsFromUsd6(usd6FromWei(10n ** 24n, 0.000000194)), 19); // $0.194 -> 19c
  assert.equal(centsFromUsd6(usd6FromWei(ETHER, 0.000000194)), 0); // 1 token = $0.000000194
  assert.equal(centsFromUsd6(usd6FromWei(1n, 3000)), 0); // 1 wei at $3000 < 1c
  assert.equal(centsFromUsd6(usd6FromWei(10n ** 13n, 2000)), 2); // 0.00001 ETH at $2000 = $0.02
});

test('isFresh: exactly 24h old is fresh, 1s older is stale', () => {
  const nowMs = 1_800_000_000_000; // fixed "now"
  const nowSec = nowMs / 1000;
  assert.equal(isFresh(nowSec - DAY_MS / 1000, nowMs, DAY_MS), true);
  assert.equal(isFresh(nowSec - DAY_MS / 1000 - 1, nowMs, DAY_MS), false);
  assert.equal(isFresh(nowSec, nowMs, DAY_MS), true);
  assert.equal(isFresh(nowSec - 100, nowMs, DAY_MS), true);
});

test('isFresh: zero window only accepts the current second', () => {
  const nowMs = 1_800_000_000_000;
  const nowSec = nowMs / 1000;
  assert.equal(isFresh(nowSec, nowMs, 0), true);
  assert.equal(isFresh(nowSec - 1, nowMs, 0), false);
});

test('isFresh: a block timestamp in the future counts as fresh (current behaviour)', () => {
  // now - blockTimestamp is negative, which is <= the window. Documented
  // here so a future change to reject future blocks shows up as a failure.
  const nowMs = 1_800_000_000_000;
  assert.equal(isFresh(nowMs / 1000 + 3600, nowMs, DAY_MS), true);
});

// ---------------------------------------------------------------------------
// On-chain POLYDASH price path: StateView.getSlot0 on the POLYDASH/WETH V4
// pool is the ONLY price source — there is no DexScreener fallback (it
// returns zero pairs for POLYDASH). These tests run in file order —
// node:test runs them sequentially — because getPolydashUsdFromPool keeps
// a 60 s module cache: the no-cache failure tests must run before the
// success test populates it, and the cached-fallback tests after it.
// ---------------------------------------------------------------------------

/** ETH/USD the stubbed Coinbase spot price returns ($, Dec 3 2026 live). */
const STUB_ETH_USD = 1606.835;

/**
 * Stub global fetch: Coinbase spot -> STUB_ETH_USD. Any other fetch —
 * including DexScreener — throws, so a test fails loudly if the price
 * path ever calls an aggregator again.
 */
function stubFetch() {
  const orig = globalThis.fetch;
  globalThis.fetch = (async (url: unknown) => {
    const u = String(url);
    if (u.includes('api.coinbase.com')) {
      return { json: async () => ({ data: { amount: String(STUB_ETH_USD) } }) } as unknown as Response;
    }
    throw new Error(`unexpected fetch in test: ${u}`);
  }) as unknown as typeof fetch;
  return () => { globalThis.fetch = orig; };
}

function throwingClient() {
  return { readContract: async () => { throw new Error('rpc down'); } } as never;
}

test('getPolydashUsdFromPool: StateView failure returns 0 (no stale cache yet)', async () => {
  const restore = stubFetch();
  try {
    assert.equal(await getPolydashUsdFromPool(throwingClient()), 0);
  } finally { restore(); }
});

test('getPolydashUsdForTopup: pool failure with no cache returns 0 and never calls DexScreener', async () => {
  // stubFetch throws on any DexScreener fetch, so this test fails if an
  // aggregator fallback is ever reintroduced. 0 here means "price
  // unavailable" — every caller treats it that way, never as a real $0.
  const restore = stubFetch();
  try {
    assert.equal(await getPolydashUsdForTopup(throwingClient()), 0);
  } finally { restore(); }
});

test('quoteTopup: POLYDASH quote fails price_unavailable when the pool read fails and there is no cache', async () => {
  const restore = stubFetch();
  try {
    assert.deepEqual(await quoteTopup('POLYDASH', ETHER, throwingClient()), { ok: false, reason: 'price_unavailable' });
  } finally { restore(); }
});

test('getPolydashUsdFromPool: live pool sqrtPriceX96 prices POLYDASH at dust scale', async () => {
  // Token ordering / decimals — why the formula runs this way round:
  // WETH 0x0Bd7… < POLYDASH 0x3195…, so in the V4 pool currency0 = WETH,
  // currency1 = POLYDASH, both 18 dp. sqrtPriceX96 = sqrt(POLYDASH/WETH) *
  // 2^96, so WETH per POLYDASH = 2^192 / sqrtPriceX96^2. The direction
  // matters: inverted math would price POLYDASH at ~$9e15, not ~$3e-7.
  //
  // Live slot0 read Dec 3 2026 16:14 PST: sqrtPriceX96 =
  // 6014548335736676659588664903425884 (tick 224758), ETH/USD $1,606.835
  // -> WETH per POLYDASH 1.73521434e-10 -> POLYDASH/USD 2.7882031340139e-7.
  const liveSqrt = 6014548335736676659588664903425884n;
  const slot0 = { sqrtPriceX96: liveSqrt, tick: 224758, protocolFee: 0, lpFee: 0 };
  const client = { readContract: async () => slot0 } as never;
  const restore = stubFetch();
  try {
    const price = await getPolydashUsdFromPool(client);
    // Same order as the documented ~$0.000000194 (Nov 17) — dust, not dollars.
    assert.ok(price > 0 && price < 1e-5, `expected dust-scale price, got ${price}`);
    assert.ok(Math.abs(price - 2.7882031340139e-7) / 2.7882031340139e-7 < 0.01, `expected ~2.788e-7, got ${price}`);
  } finally { restore(); }
});

test('getPolydashUsdFromPool: pool failure returns the last good cached price, not 0', async () => {
  // Runs after the live test above populated the 60 s module cache: the
  // RPC is down, but the last good pool price is served instead of a
  // zero — the dollar figures keep showing the last live price while
  // the pool read is unavailable.
  const restore = stubFetch();
  try {
    const price = await getPolydashUsdFromPool(throwingClient());
    assert.ok(Math.abs(price - 2.7882031340139e-7) / 2.7882031340139e-7 < 0.01, `expected cached ~2.788e-7, got ${price}`);
  } finally { restore(); }
});

test('getPolydashUsdForTopup: pool failure returns the last good cached price, not 0', async () => {
  const restore = stubFetch();
  try {
    const price = await getPolydashUsdForTopup(throwingClient());
    assert.ok(Math.abs(price - 2.7882031340139e-7) / 2.7882031340139e-7 < 0.01, `expected cached ~2.788e-7, got ${price}`);
  } finally { restore(); }
});

test('quoteTopup: POLYDASH quote succeeds at the last good cached price when the pool read fails', async () => {
  const restore = stubFetch();
  try {
    const q = await quoteTopup('POLYDASH', 10n ** 24n, throwingClient());
    assert.equal(q.ok, true);
    if (q.ok) {
      assert.ok(Math.abs(q.priceUsd - 2.7882031340139e-7) / 2.7882031340139e-7 < 0.01, `expected cached ~2.788e-7, got ${q.priceUsd}`);
      assert.equal(q.cents, 27); // 1M POLYDASH at ~$2.788e-7 = ~$0.279 -> 27c
    }
  } finally { restore(); }
});
