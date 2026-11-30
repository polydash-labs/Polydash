// Wormhole verify wiring — unit + settle-path tests.
// Run from the repo root:  npx tsx lib/agents-api/v2/wormhole.test.ts
// No network, no DB, no live Wormhole calls: global fetch is stubbed in
// every test, and DATABASE_URL is blanked so no Prisma call can reach a
// shared database (log writes fail fast and are swallowed by design).
// The one live vector is the Nov 28 live probe: a real allow receipt +
// signature from POST /v1/verify, verified here against the pinned
// production key. Its EIP-3009 authorization expired Nov 28 21:01 UTC and
// was never submitted on-chain, so it cannot move funds.
process.env.DATABASE_URL = '';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign as edSign } from 'node:crypto';
import { privateKeyToAccount } from 'viem/accounts';
import { randomBytes } from 'node:crypto';
import { prisma } from '@/lib/db';
import {
  __resetWormholeStateForTests, applyWormholeSettleGate, canonicalDeliveryReceipt, canonicalReceipt,
  deliveryMatches, isWormholeTool, pickPayable402Entry, receiptMatchesRequest,
  verifyDeliveryWormhole, verifyPaymentWormhole, verifyWormholeReceipt,
  wormholeEnabled, wormholeRequestDigest, WormholeError, WORMHOLE_PAYEE,
} from './wormhole';
import { TOOLS, runTool, visibleTools } from './tools';

test.after(async () => {
  await prisma.$disconnect().catch(() => undefined);
});

// --- fixtures ---------------------------------------------------------------

const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const PAY_TO = '0x9a21c75aC263cC43125E70200636f6397f8776d0';

function quote(amount = '10000'): Record<string, unknown> {
  return {
    scheme: 'exact', network: 'eip155:4663', amount, asset: USDG, payTo: PAY_TO,
    maxTimeoutSeconds: 120,
    resource: { url: 'https://polypad.family/api/x402/products/token-report', description: 'test', mimeType: 'application/json' },
    description: 'test', mimeType: 'application/json',
    extra: { assetTransferMethod: 'eip3009', name: 'Global Dollar', version: '1' },
  };
}

function payload(from: string, value = '10000', nonceHex = '22'.repeat(32)): Record<string, unknown> {
  return {
    signature: `0x${'11'.repeat(65)}`,
    authorization: {
      from, to: PAY_TO, value, validAfter: '0',
      validBefore: String(Math.floor(Date.now() / 1000) + 120),
      nonce: `0x${nonceHex}`,
    },
  };
}

const TEST_PAYER = '0x0E03f180C18352Cc96704242A88aA20578E3750E';

function verifyReq(over: Record<string, unknown> = {}) {
  return { network: 'eip155:4663', quote: quote(), payload: payload(TEST_PAYER), ...over };
}

// A generated Ed25519 keypair stands in for Wormhole's key in the mocked
// tests: receipts are signed with it and verified against its public key.
const { publicKey: testPub, privateKey: testPriv } = generateKeyPairSync('ed25519');
const TEST_PUB_B64 = testPub.export({ type: 'spki', format: 'der' }).toString('base64');

function signReceipt(receipt: Record<string, unknown>): string {
  const canonical = canonicalReceipt(receipt as never);
  return edSign(null, Buffer.from(canonical, 'utf8'), testPriv).toString('base64');
}

function receiptFor(req: ReturnType<typeof verifyReq>, decision = 'allow', codes: string[] = []): Record<string, unknown> {
  return {
    v: 1, decision, codes, amount_bucket: 'amt:1e3-1e6', chain_id: 4663, lane: 'evm',
    quote_provenance: 'caller_asserted', request_digest: wormholeRequestDigest(req),
    issued_at: new Date().toISOString(),
  };
}

function verifyBody(req: ReturnType<typeof verifyReq>, decision = 'allow', opts: { codes?: string[]; billable?: boolean; policy?: unknown; tamper?: boolean } = {}) {
  const receipt = receiptFor(req, decision, opts.codes ?? []);
  const signature = signReceipt(receipt);
  if (opts.tamper) receipt.codes = ['X402-999'];
  return {
    decision, findings: (opts.codes ?? []).map((code) => ({ code, severity: 'high', message: code })),
    receipt, signature, billable: opts.billable ?? false,
    ...(opts.policy ? { policy: opts.policy } : {}),
  };
}

// --- fetch stub -------------------------------------------------------------

type FetchCall = { url: string; init: Record<string, unknown> };
let fetchCalls: FetchCall[] = [];
let fetchImpl: (call: FetchCall) => Promise<{ status: number; body: unknown; headers?: Record<string, string> }>;

function stubFetch() {
  fetchCalls = [];
  (globalThis as Record<string, unknown>).fetch = async (url: string, init: Record<string, unknown>) => {
    const call = { url, init };
    fetchCalls.push(call);
    const r = await fetchImpl(call);
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: { get: (name: string) => r.headers?.[name.toLowerCase()] ?? null },
      json: async () => r.body,
    };
  };
}

const origFetch = globalThis.fetch;
const origEnv = { ...process.env };

function setWormholeEnv(over: Record<string, string | undefined> = {}) {
  process.env.WORMHOLE_VERIFY_ENABLED = 'true';
  process.env.WORMHOLE_API_KEY = 'awk_test';
  process.env.WORMHOLE_RECEIPT_PUBLIC_KEY = TEST_PUB_B64;
  process.env.WORMHOLE_PAYER_KEY = `0x${randomBytes(32).toString('hex')}`;
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

test.beforeEach(() => {
  stubFetch();
  __resetWormholeStateForTests();
  setWormholeEnv();
});

test.afterEach(() => {
  (globalThis as Record<string, unknown>).fetch = origFetch;
  for (const k of Object.keys(process.env)) {
    if (!(k in origEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(origEnv)) process.env[k] = v;
  process.env.DATABASE_URL = '';
});

// --- live probe vector (real production receipt, Nov 28) --------------------

const LIVE_REQ = {
  network: 'eip155:4663',
  quote: {
    scheme: 'exact', network: 'eip155:4663', amount: '10000',
    asset: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168',
    payTo: '0x9a21c75aC263cC43125E70200636f6397f8776d0',
    maxTimeoutSeconds: 120,
    resource: { url: 'https://polypad.family/api/x402/products/token-report', description: 'live verify probe', mimeType: 'application/json' },
    description: 'live verify probe', mimeType: 'application/json',
    extra: { assetTransferMethod: 'eip3009', name: 'Global Dollar', version: '1' },
  },
  payload: {
    // Expired Nov 28 21:01 UTC, never submitted — digest input only.
    signature: '0x7723c0c9d893c429dee5d6d7a03e05b775d43e62473b8f9dc6e2d98101336393756cc1ed8a08cace8c3727256fa4f1888c63ddf89c1297ab4acc3dadae9616d41c',
    authorization: {
      from: '0x9e0541356E817317982F1CB4b8e4541ada77723F',
      to: '0x9a21c75aC263cC43125E70200636f6397f8776d0',
      value: '10000', validAfter: '0', validBefore: '1795899683',
      nonce: '0xe39bf83e16db6ece798c888848f64e6a655da6ff01d6834a34d2040d2f49c8ea',
    },
  },
};
const LIVE_RECEIPT = {
  v: 1, decision: 'allow', codes: [], amount_bucket: 'amt:1e3-1e6', chain_id: 4663, lane: 'evm',
  quote_provenance: 'caller_asserted',
  request_digest: '62da388170991348c15940181e7dc9099137344a2b3932c8b124239eb32caa7b',
  issued_at: '2026-11-28T20:59:25.972Z',
};
const LIVE_SIGNATURE = 'GeUnvRGE2XGSdvKmYcIGOfhyJHIIJSTxNftLoKYjYQJUm6wAKkDc6er8gDVe1JX0ww75N6I7n2H+RJO0ILrNAA==';

test('live probe vector: real allow receipt verifies against the pinned production key, and its request_digest recomputes exactly', () => {
  // Default key (no env override): the pinned key from GET /api/v1/key.
  delete process.env.WORMHOLE_RECEIPT_PUBLIC_KEY;
  const check = verifyWormholeReceipt(LIVE_RECEIPT, LIVE_SIGNATURE);
  assert.equal(check.valid, true, check.reason ?? 'receipt should verify');
  assert.equal(receiptMatchesRequest(LIVE_RECEIPT as never, LIVE_REQ as never), true);
  assert.equal(wormholeRequestDigest(LIVE_REQ as never), LIVE_RECEIPT.request_digest);
});

test('receipt signature: generated keypair signs and verifies; tampered receipt, wrong key, bad base64 all fail', () => {
  const req = verifyReq();
  const receipt = receiptFor(req);
  const sig = signReceipt(receipt);
  assert.equal(verifyWormholeReceipt(receipt, sig, TEST_PUB_B64).valid, true);
  const tampered = { ...receipt, codes: ['X402-101'] };
  assert.equal(verifyWormholeReceipt(tampered, sig, TEST_PUB_B64).valid, false);
  const other = generateKeyPairSync('ed25519');
  const otherB64 = other.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  assert.equal(verifyWormholeReceipt(receipt, sig, otherB64).valid, false);
  assert.equal(verifyWormholeReceipt(receipt, 'not-base64!!!', TEST_PUB_B64).valid, false);
  assert.equal(verifyWormholeReceipt(receipt, Buffer.alloc(10).toString('base64'), TEST_PUB_B64).valid, false);
  assert.equal(verifyWormholeReceipt({ ...receipt, extra: 'unsigned' }, sig, TEST_PUB_B64).valid, false);
  assert.equal(verifyWormholeReceipt(receipt, undefined, TEST_PUB_B64).valid, false);
});

// --- decision matrix: standalone tool path ----------------------------------

test('verifyPayment: allow with a valid receipt returns the verdict + receipt', async () => {
  const req = verifyReq();
  fetchImpl = async () => ({ status: 200, body: verifyBody(req, 'allow', { billable: true }) });
  const v = await verifyPaymentWormhole(req);
  assert.equal(v.decision, 'allow');
  assert.equal(v.receiptVerified, true);
  assert.equal(v.receiptDigestMatches, true);
  assert.equal(v.costUsd6, 3000);
  assert.equal(v.cached, false);
  assert.equal(fetchCalls.length, 1);
});

test('verifyPayment: allow with a tampered receipt is flagged, not trusted', async () => {
  const req = verifyReq();
  fetchImpl = async () => ({ status: 200, body: verifyBody(req, 'allow', { tamper: true }) });
  const v = await verifyPaymentWormhole(req);
  assert.equal(v.decision, 'allow');
  assert.equal(v.receiptVerified, false);
});

test('verifyPayment: allow with no receipt is flagged', async () => {
  const req = verifyReq();
  fetchImpl = async () => ({ status: 200, body: { decision: 'allow', findings: [], billable: false } });
  const v = await verifyPaymentWormhole(req);
  assert.equal(v.decision, 'allow');
  assert.equal(v.receiptVerified, false);
  assert.equal(v.receiptDigestMatches, false);
});

test('verifyPayment: refuse / abstain / needs_approval come back as results, not throws', async () => {
  for (const decision of ['refuse', 'abstain', 'needs_approval'] as const) {
    __resetWormholeStateForTests();
    const req = verifyReq({ payload: payload(TEST_PAYER, '10000', `0${decision.length}3`.repeat(16).slice(0, 64)) });
    fetchImpl = async () => ({
      status: 200,
      body: verifyBody(req, decision, {
        codes: ['X402-101'],
        policy: decision === 'needs_approval' ? { decision: 'needs_approval', code: 'POL-001', reason: 'over threshold', approval_id: 'apr_x', approve_url: 'https://dashboard.agentwormhole.com/approvals' } : undefined,
      }),
    });
    const v = await verifyPaymentWormhole(req);
    assert.equal(v.decision, decision);
    assert.equal(v.findings[0]?.code, 'X402-101');
    if (decision === 'needs_approval') assert.equal(v.policy?.approval_id, 'apr_x');
  }
});

test('verifyPayment: timeout / 5xx / 429 throw wormhole_unavailable / wormhole_rate_limited', async () => {
  const req = verifyReq();
  fetchImpl = async () => { throw new Error('fetch failed'); };
  await assert.rejects(verifyPaymentWormhole(req), (e: unknown) => e instanceof WormholeError && e.code === 'wormhole_unavailable');
  __resetWormholeStateForTests();
  fetchImpl = async () => ({ status: 503, body: { error: 'down' } });
  await assert.rejects(verifyPaymentWormhole(req), (e: unknown) => e instanceof WormholeError && e.code === 'wormhole_unavailable');
  __resetWormholeStateForTests();
  fetchImpl = async () => ({ status: 429, body: { error: 'slow down' }, headers: { 'retry-after': '5' } });
  await assert.rejects(verifyPaymentWormhole(req), (e: unknown) => e instanceof WormholeError && e.code === 'wormhole_rate_limited' && (e as WormholeError).retryAfterMs === 5000);
});

test('verifyPayment: unknown decision throws wormhole_invalid_response', async () => {
  const req = verifyReq();
  fetchImpl = async () => ({ status: 200, body: { decision: 'maybe', findings: [] } });
  await assert.rejects(verifyPaymentWormhole(req), (e: unknown) => e instanceof WormholeError && e.code === 'wormhole_invalid_response');
});

// --- cache ------------------------------------------------------------------

test('cache: same quote+payload twice calls fetch once; a different payload calls again', async () => {
  const req = verifyReq();
  fetchImpl = async () => ({ status: 200, body: verifyBody(req, 'allow') });
  const first = await verifyPaymentWormhole(req);
  const second = await verifyPaymentWormhole(req);
  assert.equal(first.cached, false);
  assert.equal(second.cached, true);
  assert.equal(second.decision, 'allow');
  assert.equal(fetchCalls.length, 1);
  const other = verifyReq({ payload: payload(TEST_PAYER, '10000', '33'.repeat(32)) });
  fetchImpl = async () => ({ status: 200, body: verifyBody(other, 'refuse', { codes: ['X402-102'] }) });
  const third = await verifyPaymentWormhole(other);
  assert.equal(third.cached, false);
  assert.equal(fetchCalls.length, 2);
});

// --- budget -----------------------------------------------------------------

test('budget: daily count cap trips on the second verify and the settle path fails open on it', async () => {
  setWormholeEnv({ WORMHOLE_DAILY_VERIFY_CAP: '1' });
  const req = verifyReq();
  fetchImpl = async () => ({ status: 200, body: verifyBody(req, 'allow') });
  const first = await verifyPaymentWormhole(req);
  assert.equal(first.decision, 'allow');
  const other = verifyReq({ payload: payload(TEST_PAYER, '10000', '44'.repeat(32)) });
  await assert.rejects(verifyPaymentWormhole(other), (e: unknown) => e instanceof WormholeError && e.code === 'wormhole_budget_exceeded');
  // Same cap, settle path: fail open, do not refuse.
  const gate = await applyWormholeSettleGate({ network: 'eip155:4663', quote: quote(), payload: payload(TEST_PAYER) });
  assert.equal(gate.action, 'settle');
  if (gate.action === 'settle') assert.equal(gate.wormhole.status, 'unavailable');
});

test('budget: monthly USD cap trips once recorded spend exceeds it', async () => {
  setWormholeEnv({ WORMHOLE_MONTHLY_BUDGET_USD: '0.002' }); // $0.002 < one $0.003 billable verify
  const req = verifyReq();
  fetchImpl = async () => ({ status: 200, body: verifyBody(req, 'allow', { billable: true }) });
  const first = await verifyPaymentWormhole(req);
  assert.equal(first.costUsd6, 3000);
  const other = verifyReq({ payload: payload(TEST_PAYER, '10000', '55'.repeat(32)) });
  await assert.rejects(verifyPaymentWormhole(other), (e: unknown) => e instanceof WormholeError && e.code === 'wormhole_budget_exceeded');
});

// --- 402 pay-and-retry ------------------------------------------------------

function accepts402(amount = '3000', over: Record<string, unknown> = {}) {
  return [{ scheme: 'exact', network: 'eip155:4663', amount, asset: USDG, payTo: WORMHOLE_PAYEE, maxTimeoutSeconds: 120, ...over }];
}

test('402 handler: pays the quoted amount only, to the validated payee/asset, and retries with X-PAYMENT', async () => {
  const req = verifyReq();
  const payerKey = process.env.WORMHOLE_PAYER_KEY as string;
  const payer = privateKeyToAccount(payerKey as `0x${string}`);
  let seenPayment: Record<string, unknown> | null = null;
  fetchImpl = async (call) => {
    const headers = (call.init.headers ?? {}) as Record<string, string>;
    if (!headers['x-payment']) return { status: 402, body: { code: 'insufficient_credit', accepts: accepts402('3000') } };
    seenPayment = JSON.parse(Buffer.from(headers['x-payment'], 'base64').toString('utf8')) as Record<string, unknown>;
    return { status: 200, body: verifyBody(req, 'allow') };
  };
  const v = await verifyPaymentWormhole(req);
  assert.equal(v.decision, 'allow');
  assert.equal(v.paidUsd6, 3000);
  assert.equal(v.costUsd6, 3000);
  assert.equal(fetchCalls.length, 2);
  const auth = ((seenPayment as Record<string, unknown> | null)?.payload as Record<string, unknown>).authorization as Record<string, unknown>;
  assert.equal(auth.from, payer.address);
  assert.equal(auth.to, WORMHOLE_PAYEE);
  assert.equal(auth.value, '3000');
  assert.equal(((seenPayment as Record<string, unknown> | null)?.accepted as Record<string, unknown>).amount, '3000');
});

test('402 handler: refuses a 402 whose payee or asset differs — no payment is ever signed', async () => {
  for (const over of [{ payTo: PAY_TO }, { asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' }, { network: 'eip155:8453' }]) {
    __resetWormholeStateForTests();
    const req = verifyReq();
    const before = fetchCalls.length;
    fetchImpl = async () => ({ status: 402, body: { code: 'insufficient_credit', accepts: accepts402('3000', over) } });
    await assert.rejects(verifyPaymentWormhole(req), (e: unknown) => e instanceof WormholeError && e.code === 'wormhole_payment_invalid');
    assert.equal(fetchCalls.length - before, 1, 'must not retry with a payment for a mismatched quote');
  }
});

test('402 handler: refuses a 402 quoting above the $1 single-payment bound', async () => {
  const req = verifyReq();
  fetchImpl = async () => ({ status: 402, body: { code: 'insufficient_credit', accepts: accepts402('2000000') } });
  await assert.rejects(verifyPaymentWormhole(req), (e: unknown) => e instanceof WormholeError && e.code === 'wormhole_payment_invalid');
  assert.equal(fetchCalls.length, 1);
});

test('402 handler: payment_pending on the first 402 retries the bare request before paying', async () => {
  const req = verifyReq();
  let calls = 0;
  fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return { status: 402, body: { code: 'payment_pending', accepts: accepts402('3000') } };
    return { status: 200, body: verifyBody(req, 'allow') };
  };
  const v = await verifyPaymentWormhole(req);
  assert.equal(v.decision, 'allow');
  assert.equal(v.paidUsd6, undefined);
  assert.equal(fetchCalls.length, 2);
  assert.equal('x-payment' in ((fetchCalls[1]?.init.headers ?? {}) as Record<string, unknown>), false);
});

test('402 handler: payment_invalid stops with no payment attempt', async () => {
  const req = verifyReq();
  fetchImpl = async () => ({ status: 402, body: { code: 'payment_invalid', accepts: accepts402('3000') } });
  await assert.rejects(verifyPaymentWormhole(req), (e: unknown) => e instanceof WormholeError && e.code === 'wormhole_payment_invalid');
  assert.equal(fetchCalls.length, 1);
});

test('402 handler: a second 402 after paying surfaces as unavailable (settle fails open on it)', async () => {
  const req = verifyReq();
  fetchImpl = async (call) => {
    const headers = (call.init.headers ?? {}) as Record<string, string>;
    if (!headers['x-payment']) return { status: 402, body: { code: 'insufficient_credit', accepts: accepts402('3000') } };
    return { status: 402, body: { code: 'insufficient_credit', accepts: accepts402('3000') } };
  };
  await assert.rejects(verifyPaymentWormhole(req), (e: unknown) => e instanceof WormholeError && e.code === 'wormhole_unavailable');
  const gate = await applyWormholeSettleGate({ network: 'eip155:4663', quote: quote(), payload: payload(TEST_PAYER) });
  assert.equal(gate.action, 'settle');
});

test('pickPayable402Entry: accepts only the exact USDG/Hood/payee entry at the quoted amount', () => {
  const entry = pickPayable402Entry(accepts402('1234'));
  assert.equal(entry.amount, '1234');
  assert.throws(() => pickPayable402Entry([{ scheme: 'exact', network: 'eip155:4663', amount: '0', asset: USDG, payTo: WORMHOLE_PAYEE }]), /zero amount/);
  assert.throws(() => pickPayable402Entry([]), /no USDG/);
  assert.throws(() => pickPayable402Entry('nope'), /accepts list/);
});

// --- settle gate decision table ---------------------------------------------

test('settle gate: flag off skips Wormhole entirely (no fetch)', async () => {
  process.env.WORMHOLE_VERIFY_ENABLED = 'false';
  assert.equal(wormholeEnabled(), false);
  const gate = await applyWormholeSettleGate({ network: 'eip155:4663', quote: quote(), payload: payload(TEST_PAYER) });
  assert.equal(gate.action, 'settle');
  if (gate.action === 'settle') assert.equal(gate.wormhole.status, 'disabled');
  assert.equal(fetchCalls.length, 0);
});

test('settle gate: allow + valid receipt settles; refuse / abstain / needs_approval refuse (BLOCK)', async () => {
  const cases: { decision: 'allow' | 'refuse' | 'abstain' | 'needs_approval'; action: 'settle' | 'refuse' }[] = [
    { decision: 'allow', action: 'settle' },
    { decision: 'refuse', action: 'refuse' },
    { decision: 'abstain', action: 'refuse' },
    { decision: 'needs_approval', action: 'refuse' },
  ];
  for (const c of cases) {
    __resetWormholeStateForTests();
    const req = verifyReq({ payload: payload(TEST_PAYER, '10000', createHash('sha256').update(c.decision).digest('hex').slice(0, 64)) });
    fetchImpl = async () => ({ status: 200, body: verifyBody(req, c.decision, { codes: c.decision === 'allow' ? [] : ['X402-101'] }) });
    const gate = await applyWormholeSettleGate({ network: req.network, quote: req.quote, payload: req.payload });
    assert.equal(gate.action, c.action, `${c.decision} should ${c.action}`);
    if (c.action === 'settle' && gate.action === 'settle') assert.equal(gate.wormhole.status, 'verified');
    if (c.action === 'refuse' && gate.action === 'refuse') assert.equal(gate.wormhole.decision, c.decision);
  }
});

test('settle gate: allow with a bad receipt signature refuses (strict enforcement)', async () => {
  const req = verifyReq();
  fetchImpl = async () => ({ status: 200, body: verifyBody(req, 'allow', { tamper: true }) });
  const gate = await applyWormholeSettleGate({ network: req.network, quote: req.quote, payload: req.payload });
  assert.equal(gate.action, 'refuse');
  if (gate.action === 'refuse') assert.deepEqual(gate.wormhole.codes, ['receipt_unverified']);
});

test('settle gate: Wormhole down fails open (settle proceeds, wormhole_unavailable)', async () => {
  const req = verifyReq();
  fetchImpl = async () => { throw new Error('connection refused'); };
  const gate = await applyWormholeSettleGate({ network: req.network, quote: req.quote, payload: req.payload });
  assert.equal(gate.action, 'settle');
  if (gate.action === 'settle') {
    assert.equal(gate.wormhole.status, 'unavailable');
    assert.equal(gate.wormhole.code, 'wormhole_unavailable');
  }
});

test('settle gate: missing API key fails open, never blocks settlement', async () => {
  delete process.env.WORMHOLE_API_KEY;
  const gate = await applyWormholeSettleGate({ network: 'eip155:4663', quote: quote(), payload: payload(TEST_PAYER) });
  assert.equal(gate.action, 'settle');
  assert.equal(fetchCalls.length, 0);
});

// --- tools registry gating ---------------------------------------------------

test('tools: the two Wormhole tools are hidden when the flag is off and refused with 409 when called', async () => {
  process.env.WORMHOLE_VERIFY_ENABLED = 'false';
  assert.equal(visibleTools().some((t) => isWormholeTool(t.name)), false);
  assert.equal(TOOLS.some((t) => t.name === 'polypad_verify_payment'), true);
  assert.equal(TOOLS.some((t) => t.name === 'polypad_verify_delivery'), true);
  assert.equal(TOOLS.some((t) => t.name === 'polypad_check_token'), false);
  const tool = TOOLS.find((t) => t.name === 'polypad_verify_payment') as never;
  await assert.rejects(
    runTool({} as never, tool, { network: 'eip155:4663', quote: {}, payload: {} }, { client: 'test', tier: 'free', keyId: null, ref: 'test' } as never),
    (e: unknown) => (e as { code?: string }).code === 'wormhole_verify_disabled',
  );
});

test('tools: the two Wormhole tools appear when the flag is on', () => {
  assert.equal(visibleTools().some((t) => t.name === 'polypad_verify_payment'), true);
  assert.equal(visibleTools().some((t) => t.name === 'polypad_verify_delivery'), true);
  const payment = TOOLS.find((t) => t.name === 'polypad_verify_payment') as { description: string };
  assert.match(payment.description, /caller_asserted/);
});

// --- delivery check (local) -------------------------------------------------

test('delivery: 200 JSON matching the quote allows, with a replayable resource_digest', () => {
  const body = JSON.stringify({ ok: true });
  const v = verifyDeliveryWormhole({
    quote: { mimeType: 'application/json' },
    response: { status: 200, contentType: 'application/json; charset=utf-8', bodyText: body },
    requestDigest: 'abc123',
  });
  assert.equal(v.decision, 'allow');
  assert.equal(v.receipt.resource_digest, createHash('sha256').update(body).digest('hex'));
  assert.equal(v.receipt.request_digest, 'abc123');
  assert.equal(deliveryMatches(v.receipt, Buffer.from(body)), true);
  assert.equal(deliveryMatches(v.receipt, Buffer.from('tampered')), false);
  assert.equal(canonicalDeliveryReceipt(v.receipt).includes('"resource_digest"'), true);
});

test('delivery: 500 refuses X402-401, second 402 refuses X402-402, wrong type X402-403, empty X402-404, bad JSON X402-406', () => {
  const cases = [
    { response: { status: 500, contentType: 'application/json', bodyText: '{}' }, code: 'X402-401' },
    { response: { status: 402, contentType: 'application/json', bodyText: '{}' }, code: 'X402-402' },
    { response: { status: 200, contentType: 'text/html', bodyText: '<html></html>' }, code: 'X402-403' },
    { response: { status: 200, contentType: 'application/json', bodyText: '' }, code: 'X402-404' },
    { response: { status: 200, contentType: 'application/json', bodyText: '<html>not json</html>' }, code: 'X402-406' },
  ];
  for (const c of cases) {
    const v = verifyDeliveryWormhole({ quote: { mimeType: 'application/json' }, response: c.response });
    assert.equal(v.decision, 'refuse', JSON.stringify(c.response));
    assert.equal(v.findings[0]?.code, c.code);
  }
});

test('delivery: unreadable status abstains without a resource digest', () => {
  const v = verifyDeliveryWormhole({ quote: {}, response: { status: 'junk' } });
  assert.equal(v.decision, 'abstain');
  assert.equal(v.receipt.resource_digest, null);
});
