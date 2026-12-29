import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPinAuth, statSourceFor } from './passport-core';

test('maps stat sources', () => {
  assert.equal(statSourceFor('creditScore'), 'Onchain · Robinhood Chain');
  assert.equal(statSourceFor('receipts'), 'Onchain · Robinhood Chain');
  assert.equal(statSourceFor('launches'), 'Onchain · Robinhood Chain');
  assert.equal(statSourceFor('posts'), 'Polypad data');
  assert.equal(statSourceFor('mindshare'), 'Polypad data');
  assert.equal(statSourceFor('bio'), 'Self-reported');
});

test('rejects a non-owner pin', () => {
  const r = checkPinAuth({
    signer: '0x1111111111111111111111111111111111111111',
    ownerWallet: '0x2222222222222222222222222222222222222222',
    timestamp: Date.now(),
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'not_owner');
});

test('rejects a stale pin signature', () => {
  const now = Date.now();
  const r = checkPinAuth({
    signer: '0x1111111111111111111111111111111111111111',
    ownerWallet: '0x1111111111111111111111111111111111111111',
    timestamp: now - 6 * 60_000,
    now,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'signature_expired');
});

test('accepts the owner within 5 minutes', () => {
  const now = Date.now();
  const r = checkPinAuth({
    signer: '0x1111111111111111111111111111111111111111',
    ownerWallet: '0x1111111111111111111111111111111111111111',
    timestamp: now - 60_000,
    now,
  });
  assert.equal(r.ok, true);
});
