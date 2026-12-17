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
