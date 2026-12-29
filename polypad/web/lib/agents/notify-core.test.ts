import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSettingsAuth, cronAuthorized, pctChange, rankChange } from './notify-core';

test('rejects a non-owner settings save', () => {
  const r = checkSettingsAuth({
    signer: '0x1111111111111111111111111111111111111111',
    ownerWallet: '0x2222222222222222222222222222222222222222',
    timestamp: Date.now(),
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'not_owner');
});

test('rejects a stale settings signature', () => {
  const now = Date.now();
  const r = checkSettingsAuth({
    signer: '0x1111111111111111111111111111111111111111',
    ownerWallet: '0x1111111111111111111111111111111111111111',
    timestamp: now - 6 * 60_000,
    now,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, 'signature_expired');
});

test('digest rank and percent change', () => {
  assert.equal(rankChange(2, 5), 3);
  assert.equal(rankChange(4, 1), -3);
  assert.equal(rankChange(null, 2), null);
  assert.equal(pctChange(36.4, 30), 6.4);
  assert.equal(pctChange(10, 12.5), -2.5);
  assert.equal(pctChange(10, null), null);
});

test('cron rejects unauthenticated calls', () => {
  assert.equal(cronAuthorized({ authorization: null, userAgent: 'Mozilla/5.0', secret: undefined }), false);
  assert.equal(cronAuthorized({ authorization: null, userAgent: 'vercel-cron/1.0', secret: undefined }), true);
  assert.equal(cronAuthorized({ authorization: 'Bearer nope', userAgent: 'vercel-cron/1.0', secret: 'secret' }), false);
  assert.equal(cronAuthorized({ authorization: 'Bearer secret', userAgent: 'Mozilla/5.0', secret: 'secret' }), true);
});
