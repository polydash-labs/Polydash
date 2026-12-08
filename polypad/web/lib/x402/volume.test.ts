// x402 settle-volume counting — unit tests.
// Run from the polypad/web root:  npx tsx lib/x402/volume.test.ts
// No network, no DB: the pure counter only. Fixtures are the REAL fee-wallet
// inbound transfer lists, pulled from Blockscout on Dec 8, 2026 and verified
// by hand (see the /proof vs /x402 reconciliation report, Dec 8 2026):
// Hood 11 inbound (7 x $0.01 product + $10.21 escrow funding + $0.25 escrow
// fee + $0.50/$0.25 test-card transfers), Base 10 inbound (all product).

import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeVolumeTransfers } from './volume';

// "Now" for the 7-day window: Dec 8, 2026 14:00 UTC — the same moment the
// live pages were read for the reconciliation.
const NOW_MS = Date.parse('2026-12-08T14:00:00.000Z');
const WEEK_START_MS = NOW_MS - 7 * 24 * 60 * 60 * 1000; // Dec 1, 2026 14:00 UTC

const HOOD_INBOUND = [
  { timestamp: '2026-12-06T16:23:58.000000Z', value: 250_000 }, // $0.25 test-card — not a payment
  { timestamp: '2026-12-06T16:23:54.000000Z', value: 500_000 }, // $0.50 test-card — not a payment
  { timestamp: '2026-12-01T13:47:20.000000Z', value: 250_000 }, // $0.25 escrow fee — not a payment
  { timestamp: '2026-12-01T13:46:42.000000Z', value: 10_212_517 }, // $10.21 escrow funding — not a payment
  { timestamp: '2026-11-28T22:13:30.000000Z', value: 10_000 },
  { timestamp: '2026-11-28T22:03:47.000000Z', value: 10_000 },
  { timestamp: '2026-11-28T22:01:59.000000Z', value: 10_000 },
  { timestamp: '2026-11-28T21:50:43.000000Z', value: 10_000 },
  { timestamp: '2026-11-22T21:22:42.000000Z', value: 10_000 },
  { timestamp: '2026-11-18T04:13:18.000000Z', value: 10_000 }, // pre-launch test
  { timestamp: '2026-11-18T04:12:55.000000Z', value: 10_000 }, // pre-launch test
];

const BASE_INBOUND = [
  { timestamp: '2026-12-05T18:34:01.000000Z', value: 10_000 },
  { timestamp: '2026-11-26T09:20:21.000000Z', value: 10_000 },
  { timestamp: '2026-11-24T18:38:09.000000Z', value: 50_000 },
  { timestamp: '2026-11-24T18:38:07.000000Z', value: 10_000 },
  { timestamp: '2026-11-24T18:38:04.000000Z', value: 10_000 },
  { timestamp: '2026-11-22T21:35:20.000000Z', value: 10_000 },
  { timestamp: '2026-11-22T18:38:21.000000Z', value: 50_000 },
  { timestamp: '2026-11-22T18:38:17.000000Z', value: 10_000 },
  { timestamp: '2026-11-22T18:30:59.000000Z', value: 10_000 },
  { timestamp: '2026-11-22T18:25:43.000000Z', value: 10_000 },
];

test('Hood fixture: 7 product payments, $0.07 — non-product excluded', () => {
  const s = summarizeVolumeTransfers(HOOD_INBOUND, WEEK_START_MS);
  assert.deepEqual(s, { settledUsd: 0.07, count: 7, weekUsd: 0, weekCount: 0 });
});

test('Base fixture: 10 product payments, $0.18 — one in the last 7 days', () => {
  const s = summarizeVolumeTransfers(BASE_INBOUND, WEEK_START_MS);
  assert.deepEqual(s, { settledUsd: 0.18, count: 10, weekUsd: 0.01, weekCount: 1 });
});

test('both chains together reconcile with /proof: 17 payments, $0.25', () => {
  // /proof counts the same way (product-price transfers only). The two pages
  // must agree — this is the regression test for the Dec 8 divergence
  // (/x402 showed $0.19 / 21; /proof showed $0.25 / 17).
  const hood = summarizeVolumeTransfers(HOOD_INBOUND, WEEK_START_MS)!;
  const base = summarizeVolumeTransfers(BASE_INBOUND, WEEK_START_MS)!;
  assert.equal(hood.count + base.count, 17);
  assert.equal(Math.round((hood.settledUsd + base.settledUsd) * 100) / 100, 0.25);
  // And the week is a subset of all-time by construction — it can never
  // exceed it, which is what /x402 showed before the fix ($0.76 > $0.19).
  const weekUsd = Math.round((hood.weekUsd + base.weekUsd) * 100) / 100;
  assert.ok(weekUsd <= 0.25, `week $${weekUsd} must not exceed all-time $0.25`);
  assert.equal(weekUsd, 0.01);
});

test('failed transfer read degrades to null, never to the all-time total', () => {
  assert.equal(summarizeVolumeTransfers(null, WEEK_START_MS), null);
});

test('empty list is zeros, not null', () => {
  assert.deepEqual(summarizeVolumeTransfers([], WEEK_START_MS), {
    settledUsd: 0,
    count: 0,
    weekUsd: 0,
    weekCount: 0,
  });
});

test('a transfer exactly at the week boundary counts in the week', () => {
  const s = summarizeVolumeTransfers(
    [{ timestamp: new Date(WEEK_START_MS).toISOString(), value: 10_000 }],
    WEEK_START_MS,
  );
  assert.deepEqual(s, { settledUsd: 0.01, count: 1, weekUsd: 0.01, weekCount: 1 });
});

test('non-product-only list counts zero payments', () => {
  const s = summarizeVolumeTransfers(
    [
      { timestamp: '2026-12-06T16:23:58.000000Z', value: 250_000 },
      { timestamp: '2026-12-01T13:46:42.000000Z', value: 10_212_517 },
    ],
    WEEK_START_MS,
  );
  assert.deepEqual(s, { settledUsd: 0, count: 0, weekUsd: 0, weekCount: 0 });
});
