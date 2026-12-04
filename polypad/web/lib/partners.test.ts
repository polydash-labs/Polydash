// Polypartner code helpers.
// Run from the repo root:  npx tsx lib/partners.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DIRECTORY_SEED,
  PARTNER_GRANT_CENTS,
  PARTNER_GRANT_DISPLAY,
  isValidPartnerCode,
  normalizePartnerCode,
  partnerGrantReason,
  partnerRef,
  suggestPartnerCode,
} from './partners';

test('code format matches the ERC-8021 ref alphabet', () => {
  assert.equal(isValidPartnerCode('acme-terminal'), true);
  assert.equal(isValidPartnerCode('a'), true);
  assert.equal(isValidPartnerCode('a'.repeat(24)), true);
  assert.equal(isValidPartnerCode('a'.repeat(25)), false);
  assert.equal(isValidPartnerCode(''), false);
  assert.equal(isValidPartnerCode('Acme'), false);
  assert.equal(isValidPartnerCode('acme terminal'), false);
  assert.equal(isValidPartnerCode('acme.terminal'), false);
  assert.equal(isValidPartnerCode('acme/terminal'), false);
});

test('suggestPartnerCode derives a usable code from a project name', () => {
  assert.equal(suggestPartnerCode('Acme Terminal'), 'acme-terminal');
  assert.equal(suggestPartnerCode('  My Cool App! v2 '), 'my-cool-app-v2');
  assert.equal(suggestPartnerCode('UPPER_case-name'), 'upper_case-name');
  assert.equal(suggestPartnerCode('a'.repeat(40)), 'a'.repeat(24));
  assert.equal(suggestPartnerCode('!!!'), 'partner');
});

test('normalizePartnerCode strips and truncates', () => {
  assert.equal(normalizePartnerCode('Foo Bar/Baz'), 'foo-bar-baz');
  assert.equal(normalizePartnerCode('--x--'), 'x');
});

test('partnerRef stamps polypad,<code>', () => {
  assert.equal(partnerRef('acme'), 'polypad,acme');
});

test('partner grant is 5,000 Polycredits (1 credit = 1 cent)', () => {
  assert.equal(PARTNER_GRANT_CENTS, 5000);
  assert.equal(PARTNER_GRANT_DISPLAY, '5,000 Polycredits');
  assert.equal(partnerGrantReason('acme'), 'partner-grant:acme');
  assert.equal(partnerGrantReason('acme-terminal'), 'partner-grant:acme-terminal');
});

test('directory seed is honest: 10 live integrations, no Coinbase Wallet', () => {
  assert.equal(DIRECTORY_SEED.length, 10);
  const names = DIRECTORY_SEED.map((e) => e.name);
  assert.ok(!names.some((n) => /coinbase wallet/i.test(n)), 'Coinbase Wallet must not be seeded as live');
  for (const name of ['Uniswap', 'ParaSwap', 'KyberSwap', 'Agent Wormhole', 'Robinhood Chain', 'Safe', 'Longbow', 'Privy', 'Coinbase CDP', 'Bitget Wallet']) {
    assert.ok(names.includes(name), `missing seed: ${name}`);
  }
  for (const e of DIRECTORY_SEED) {
    assert.ok(e.description.length > 0 && e.description.length <= 280, e.name);
    assert.ok(/live/i.test(e.tag), `${e.name} must be labeled live`);
  }
});
