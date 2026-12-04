// Proof-page settled-payment helpers — unit tests.
// Run from the repo root:  npx tsx lib/proof/settled.test.ts
// No network, no DB: pure functions only. The live vectors are the
// Dec 3, 2026 fee-wallet transfer lists, verified by hand against
// Blockscout + the escrow event scan (see the proof-page report).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatEth,
  formatUsd,
  isX402Payment,
  netPaidUsd,
  shortHash,
  summarizeNonProductInflows,
  summarizeSettledPayments,
} from './settled';

test('isX402Payment: only exact product prices count', () => {
  assert.equal(isX402Payment(10_000), true); // $0.01 token-report / fund-nav
  assert.equal(isX402Payment(50_000), true); // $0.05 cto-report
  assert.equal(isX402Payment(250_000), false); // $0.25 escrow fee — not x402
  assert.equal(isX402Payment(10_212_517), false); // $10.21 escrow funding — not x402
  assert.equal(isX402Payment(0), false);
  assert.equal(isX402Payment(9_999), false);
});

test('summarizeSettledPayments: Hood Dec 3 transfer list', () => {
  // The real Hood fee-wallet inbound list, Dec 3 2026: 7 x $0.01 payments,
  // plus the $0.25 escrow fee and the $10.212517 escrow funding.
  const transfers = [
    { value: 250_000 },
    { value: 10_212_517 },
    { value: 10_000 },
    { value: 10_000 },
    { value: 10_000 },
    { value: 10_000 },
    { value: 10_000 },
    { value: 10_000 },
    { value: 10_000 },
  ];
  const s = summarizeSettledPayments(transfers);
  assert.equal(s.count, 7);
  assert.equal(s.totalUsd, 0.07);
});

test('summarizeNonProductInflows: explains balance > settled volume', () => {
  const transfers = [
    { value: 250_000 },
    { value: 10_212_517 },
    { value: 10_000 },
    { value: 10_000 },
  ];
  const s = summarizeNonProductInflows(transfers);
  assert.equal(s.count, 2);
  assert.equal(s.totalUsd, 10.46);
});

test('summarizeSettledPayments: empty list is zero, not an error', () => {
  assert.deepEqual(summarizeSettledPayments([]), { count: 0, totalUsd: 0 });
  assert.deepEqual(summarizeNonProductInflows([]), { count: 0, totalUsd: 0 });
});

test('netPaidUsd: pilot lock is $9.75, not the $10.00 gross', () => {
  // The pilot lock: agentShare 10,000,000, feePaid 250,000 (6dp USDG).
  // The release receipt confirms $9.75 to the agent, $0.25 to the fee wallet.
  assert.equal(netPaidUsd(10_000_000n, 250_000n), 9.75);
  assert.equal(netPaidUsd(10_000_000n, 0n), 10);
  assert.equal(netPaidUsd(5_000_000n, 125_000n), 4.88); // panel split, rounded
});

test('formatUsd / formatEth / shortHash', () => {
  assert.equal(formatUsd(0.07), '$0.07');
  assert.equal(formatUsd(9.75), '$9.75');
  assert.equal(formatUsd(1359), '$1,359.00');
  assert.equal(formatEth(20_000_000_000_000_000n), '0.02 ETH');
  assert.equal(formatEth(9_980_000_000_000_000n), '0.00998 ETH');
  assert.equal(shortHash('0x9a21c75aC263cC43125E70200636f6397f8776d0'), '0x9a21…76d0');
  assert.equal(shortHash('0xabc'), '0xabc');
});
