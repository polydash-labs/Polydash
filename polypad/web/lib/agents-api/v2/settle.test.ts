import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertSettleAllowed, decodeInvoice, encodeInvoice, type SettleInvoice } from './settle';
import type { Meta } from './core';

const inv: SettleInvoice = {
  v: 1, id: 'inv_test', payee: '0x1111111111111111111111111111111111111111',
  amountUsd: 250, memo: 'API bill', createdAt: '2026-12-16T00:00:00.000Z', dueAt: null,
};
const meta = (country: string | null): Meta => ({ ip: 'test', country, client: null, ref: 'grok', tier: 'free' });

test('invoice code round-trips', () => {
  assert.deepEqual(decodeInvoice(encodeInvoice(inv)), inv);
});

test('tampered invoice code is refused', () => {
  const code = encodeInvoice(inv);
  assert.throws(() => decodeInvoice(code.slice(0, -1) + (code.endsWith('a') ? 'b' : 'a')), /does not check out|could not be read/);
  assert.throws(() => decodeInvoice('garbage'), /invoice/);
});

test('US geo is refused even with attestation', () => {
  assert.throws(() => assertSettleAllowed(meta('US'), { nonUsPerson: true }), /not available in the United States/);
  assert.throws(() => assertSettleAllowed(meta('PR'), { nonUsPerson: true }), /not available/);
});

test('attestation is required; non-US geo + attestation passes', () => {
  assert.throws(() => assertSettleAllowed(meta('DE'), {}), /non-US persons only/);
  assert.throws(() => assertSettleAllowed(meta(null), {}), /non-US persons only/);
  assertSettleAllowed(meta('DE'), { nonUsPerson: true });
  assertSettleAllowed(meta(null), { nonUsPerson: true });
});

import { arbSymbolKind, tokenBaseForUsd, ARB_RTOKENS } from './settle-arbitrum';

test('arbitrum symbol kinds: rToken, xStock, bare ticker, unknown refused', () => {
  assert.deepEqual(arbSymbolKind('rNVDA'), { kind: 'rtoken', symbol: 'rNVDA' });
  assert.deepEqual(arbSymbolKind('NVDA'), { kind: 'rtoken', symbol: 'rNVDA' });
  assert.deepEqual(arbSymbolKind('nvdax'), { kind: 'xstock', symbol: 'NVDAx' });
  assert.throws(() => arbSymbolKind('DOGE'), /Unknown Arbitrum stock token/);
  assert.throws(() => arbSymbolKind(''), /symbol is required/);
  for (const [sym, t] of Object.entries(ARB_RTOKENS)) {
    assert.match(t.address, /^0x[0-9a-f]{40}$/, sym);
  }
});

test('tokenBaseForUsd rounds up and respects decimals', () => {
  // $250 at $125 = exactly 2 tokens (18dp)
  assert.equal(tokenBaseForUsd(250, 125, 18), 2n * 10n ** 18n);
  // $100 at $127.15 = 0.7865... rounds up, never short
  const got = tokenBaseForUsd(100, 127.15, 18);
  assert.ok(got * 12715n >= 100n * 100n * 10n ** 18n);
  assert.ok((got - 1n) * 12715n < 100n * 100n * 10n ** 18n);
});

test('invoice chain round-trips; legacy invoice has no chain', () => {
  const arb = { ...inv, chain: 'arbitrum' as const };
  assert.deepEqual(decodeInvoice(encodeInvoice(arb)), arb);
  assert.equal(decodeInvoice(encodeInvoice(inv)).chain, undefined);
});
