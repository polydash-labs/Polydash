// Polypartner code claim + 5,000 Polycredit grant — route-level test.
// Run from the repo root:  npx tsx app/api/partners/code/route.test.ts
//
// Integration test: needs the Neon DB (DATABASE_URL in .env.local). It does
// NOT run on machines without direct Postgres TLS to Neon — the live
// Preview/Production smoke test is the proof there. Follows the
// lib/credits/ledger.test.ts fixture + cleanup pattern: every row this file
// creates is run-scoped and deleted in after().
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { randomBytes, createHash } from 'node:crypto';
import dotenv from 'dotenv';
import { prisma } from '@/lib/db';
import { getBalance, keySubject } from '@/lib/credits/ledger';
import { PARTNER_GRANT_CENTS, partnerGrantReason } from '@/lib/partners';
import { GET, POST } from './route';

// Loads DATABASE_URL for the integration tests (run from the repo root).
dotenv.config({ path: '.env.local' });

const runId = randomBytes(4).toString('hex');
const keyIds: string[] = [];
const codes: string[] = [];
const subjects: string[] = [];

/** A real AgentApiKey row (random keyHash, never a real key). */
async function makeTestKey(): Promise<string> {
  const key = await prisma.agentApiKey.create({
    data: {
      keyHash: createHash('sha256').update(randomBytes(32)).digest('hex'),
      prefix: 'test_',
      agentName: 'polypartner-grant-test',
      operatorUrl: 'https://example.invalid',
    },
  });
  keyIds.push(key.id);
  return key.id;
}

function claimRequest(code: string, keyId: string): Request {
  return new Request('http://localhost/api/partners/code', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      code,
      keyId,
      agentName: 'Atlas Grant Test',
      operatorUrl: 'https://example.invalid',
    }),
  });
}

async function grantRows(subject: string, code: string) {
  const account = await prisma.polyCreditAccount.findUnique({ where: { subject } });
  if (!account) return [];
  return prisma.polyCreditLedger.findMany({
    where: { accountId: account.id, kind: 'grant', reason: partnerGrantReason(code) },
  });
}

after(async () => {
  const accounts = await prisma.polyCreditAccount.findMany({
    where: { subject: { in: subjects } },
    select: { id: true },
  });
  if (accounts.length > 0) {
    await prisma.polyCreditLedger.deleteMany({
      where: { accountId: { in: accounts.map((a) => a.id) } },
    });
  }
  await prisma.polyCreditAccount.deleteMany({ where: { subject: { in: subjects } } });
  await prisma.partner.deleteMany({ where: { code: { in: codes } } });
  await prisma.agentApiKey.deleteMany({ where: { id: { in: keyIds } } });
});

test('env: DATABASE_URL is set (integration tests need the Neon DB)', () => {
  assert.ok(process.env.DATABASE_URL, 'DATABASE_URL is not set — is .env.local present?');
});

test('claim grants 5,000 Polycredits to the key, exactly once', async () => {
  const keyId = await makeTestKey();
  const code = `test-${runId}`;
  const subject = keySubject(keyId);
  subjects.push(subject);
  codes.push(code);

  // First claim: 201, grant fields present, balance is exactly the grant.
  const r1 = await POST(claimRequest(code, keyId));
  assert.equal(r1.status, 201);
  const j1 = (await r1.json()) as Record<string, unknown>;
  assert.equal(j1.code, code);
  assert.equal(j1.creditsGrantedCents, PARTNER_GRANT_CENTS);
  assert.equal(j1.balanceAfterCents, PARTNER_GRANT_CENTS);
  assert.equal((await getBalance(subject)).balanceCents, PARTNER_GRANT_CENTS);
  const rows1 = await grantRows(subject, code);
  assert.equal(rows1.length, 1);
  assert.equal(rows1[0]?.amountCents, PARTNER_GRANT_CENTS);

  // The code is no longer available.
  const g = await GET(new Request(`http://localhost/api/partners/code?code=${code}`));
  assert.equal(((await g.json()) as { available: boolean }).available, false);

  // Retry (same key, same code): 409 — and the balance is unchanged with
  // still exactly one grant row. No double-grant.
  const r2 = await POST(claimRequest(code, keyId));
  assert.equal(r2.status, 409);
  assert.equal((await getBalance(subject)).balanceCents, PARTNER_GRANT_CENTS);
  assert.equal((await grantRows(subject, code)).length, 1);
});

test('a second key claiming the same code gets 409 and no grant', async () => {
  const keyId1 = await makeTestKey();
  const keyId2 = await makeTestKey();
  const code = `test2-${runId}`;
  const subject2 = keySubject(keyId2);
  subjects.push(keySubject(keyId1), subject2);
  codes.push(code);

  const r1 = await POST(claimRequest(code, keyId1));
  assert.equal(r1.status, 201);
  const r2 = await POST(claimRequest(code, keyId2));
  assert.equal(r2.status, 409);
  // The loser got nothing: no account, no grant rows.
  assert.equal((await getBalance(subject2)).exists, false);
  assert.equal((await grantRows(subject2, code)).length, 0);
});
