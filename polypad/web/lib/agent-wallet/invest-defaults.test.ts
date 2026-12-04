// Wallet-wizard defaults: the earn -> invest loop targets.
// Run from the repo root:  npx tsx lib/agent-wallet/invest-defaults.test.ts
// A wallet created in the wizard must be able to claim/deliver earn jobs
// AND invest its earnings into the Polyfund without a separate allowlist
// step for the Polypad-owned targets. The swap router / Permit2 cannot be
// defaulted (picked per quote), and the ETH daily cap starts at zero —
// the owner sets it, so defaulting the fund never lets an agent move ETH
// value on its own. See DEFAULT_ALLOWED_TARGETS in ./client.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ALLOWED_TARGETS, POLYFUND_ADDRESS } from './client';

const lower = (a: string) => a.toLowerCase();

test('defaults include the Polyfund and the earn escrow', () => {
  const targets = DEFAULT_ALLOWED_TARGETS.map(lower);
  assert.ok(targets.includes(lower(POLYFUND_ADDRESS)), 'Polyfund must be allowlisted by default');
  assert.equal(POLYFUND_ADDRESS, '0x7C1D31629AC68AebE83F230eDbc7eacFC26285ef');
  assert.ok(targets.includes('0x4fce4b5f7f3ce323861883a2449b172ca792918b'), 'earn escrow must be allowlisted by default');
  assert.equal(new Set(targets).size, targets.length, 'no duplicate default targets');
  // NOTE: the registry / score / spend-vault entries are env-resolved, so
  // they drop out when the env vars are unset (as in this test process).
  // The two hardcoded Polypad targets above are always present.
});
