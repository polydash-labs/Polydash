/**
 * Wormhole dry run — the full verify + settle-gate flow against a LOCAL mock
 * Wormhole server. Never touches the live API, never spends anything.
 *
 *   npx tsx scripts/wormhole-dry-run.ts
 *
 * The mock returns the recorded Nov 28 PoC response shape (decision allow,
 * receipt v1, Ed25519 signature) — but re-signed with a throwaway test
 * keypair, and with request_digest recomputed from the request it actually
 * receives, so the signature + digest checks run for real. Scenarios:
 *   1. allow + valid receipt  -> settle gate settles (verified)
 *   2. refuse                -> settle gate refuses (BLOCK)
 *   3. 402 insufficient_credit ($0.003 quoted) -> pays the quoted amount
 *      from the test payer wallet, retries with X-PAYMENT, allow
 *   4. 503 (Wormhole down)   -> settle gate fails open (settle, unavailable)
 *   5. delivery check (local) -> 200 JSON allows, 500 refuses X402-401
 *   6. runTool gating        -> tools visible + callable with the flag on
 * Exit code 0 only if every scenario passes.
 */
import { createServer } from 'node:http';
import { generateKeyPairSync, sign as edSign, randomBytes } from 'node:crypto';
import { privateKeyToAccount } from 'viem/accounts';
import {
  __resetWormholeStateForTests, applyWormholeSettleGate, canonicalReceipt,
  verifyDeliveryWormhole, verifyPaymentWormhole, wormholeRequestDigest,
} from '../lib/agents-api/v2/wormhole';
import { TOOLS, runTool, visibleTools } from '../lib/agents-api/v2/tools';

process.env.DATABASE_URL = '';
process.env.WORMHOLE_VERIFY_ENABLED = 'true';
process.env.WORMHOLE_API_KEY = 'dry-run-test-key';

const { publicKey: mockPub, privateKey: mockPriv } = generateKeyPairSync('ed25519');
process.env.WORMHOLE_RECEIPT_PUBLIC_KEY = mockPub.export({ type: 'spki', format: 'der' }).toString('base64');
const payerKey = `0x${randomBytes(32).toString('hex')}`;
process.env.WORMHOLE_PAYER_KEY = payerKey;
const payer = privateKeyToAccount(payerKey as `0x${string}`);


const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
const PAY_TO = '0x9a21c75aC263cC43125E70200636f6397f8776d0';
const WORMHOLE_PAYEE = '0x4C097f1D075275D01D16c76c0febe058c830f96A';

const results: { name: string; ok: boolean; detail: string }[] = [];
function check(name: string, ok: boolean, detail: string) {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

let scenario: 'allow' | 'refuse' | '402' | 'down' = 'allow';
let paidSeen: { amount: string; payTo: string; from: string } | null = null;

const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
  const reqForDigest = { network: body.network as string, quote: body.quote, payload: body.payload };
  const digest = wormholeRequestDigest(reqForDigest as never);
  const receipt = {
    v: 1, decision: scenario === 'refuse' ? 'refuse' : 'allow',
    codes: scenario === 'refuse' ? ['X402-101'] : [], amount_bucket: 'amt:1e3-1e6',
    chain_id: 4663, lane: 'evm', quote_provenance: 'caller_asserted',
    request_digest: digest, issued_at: new Date().toISOString(),
  };
  const signature = edSign(null, Buffer.from(canonicalReceipt(receipt as never), 'utf8'), mockPriv).toString('base64');
  const send = (status: number, obj: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  if (scenario === 'down') return send(503, { error: 'mock down' });
  if (scenario === 'refuse') {
    return send(200, { decision: 'refuse', findings: [{ code: 'X402-101', severity: 'high', message: 'to is not the quoted payTo' }], receipt, signature, billable: false });
  }
  if (scenario === '402') {
    const xPayment = req.headers['x-payment'];
    if (!xPayment) {
      return send(402, {
        code: 'insufficient_credit',
        accepts: [{ scheme: 'exact', network: 'eip155:4663', amount: '3000', asset: USDG, payTo: WORMHOLE_PAYEE, maxTimeoutSeconds: 120 }],
      });
    }
    const paid = JSON.parse(Buffer.from(xPayment as string, 'base64').toString('utf8')) as Record<string, unknown>;
    const auth = (paid.payload as Record<string, unknown>).authorization as Record<string, unknown>;
    paidSeen = { amount: auth.value as string, payTo: auth.to as string, from: auth.from as string };
    return send(200, { decision: 'allow', findings: [], receipt, signature, billable: true });
  }
  return send(200, { decision: 'allow', findings: [], receipt, signature, billable: false });
});

async function main(): Promise<void> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  process.env.WORMHOLE_VERIFY_URL = `http://127.0.0.1:${port}/api/v1/verify`;

  const quote = {
    scheme: 'exact', network: 'eip155:4663', amount: '10000', asset: USDG, payTo: PAY_TO,
    maxTimeoutSeconds: 120,
    resource: { url: 'https://polypad.family/api/x402/products/token-report', description: 'dry run', mimeType: 'application/json' },
    description: 'dry run', mimeType: 'application/json',
    extra: { assetTransferMethod: 'eip3009', name: 'Global Dollar', version: '1' },
  };
  const payload = {
    signature: `0x${'11'.repeat(65)}`,
    authorization: {
      from: '0x0E03f180C18352Cc96704242A88aA20578E3750E', to: PAY_TO, value: '10000',
      validAfter: '0', validBefore: String(Math.floor(Date.now() / 1000) + 120),
      nonce: `0x${randomBytes(32).toString('hex')}`,
    },
  };
  const req = { network: 'eip155:4663', quote, payload };

  try {
    // 1. allow + valid receipt -> settle, verified
    scenario = 'allow';
    __resetWormholeStateForTests();
    const gate1 = await applyWormholeSettleGate({ network: req.network, quote: req.quote, payload: req.payload });
    check('1 allow settles (verified)', gate1.action === 'settle' && gate1.action === 'settle' && (gate1 as { wormhole: { status: string } }).wormhole.status === 'verified', JSON.stringify(gate1.wormhole));

    // 2. refuse -> settle gate refuses (BLOCK)
    scenario = 'refuse';
    __resetWormholeStateForTests();
    const gate2 = await applyWormholeSettleGate({ network: req.network, quote: req.quote, payload: req.payload });
    check('2 refuse blocks settlement', gate2.action === 'refuse', JSON.stringify(gate2));

    // 3. 402 -> pays quoted $0.003, retries, allow
    scenario = '402';
    __resetWormholeStateForTests();
    paidSeen = null;
    const v3 = await verifyPaymentWormhole(req);
    const paid = paidSeen as { amount: string; payTo: string; from: string } | null;
    check(
      '3 402 pays quoted amount only + allow',
      v3.decision === 'allow' && v3.paidUsd6 === 3000 && paid?.amount === '3000' && paid?.payTo === WORMHOLE_PAYEE && paid?.from === payer.address,
      `paid=${JSON.stringify(paidSeen)} costUsd6=${v3.costUsd6} receiptVerified=${v3.receiptVerified} digestMatches=${v3.receiptDigestMatches}`,
    );

    // 4. down -> fail open
    scenario = 'down';
    __resetWormholeStateForTests();
    const gate4 = await applyWormholeSettleGate({ network: req.network, quote: req.quote, payload: req.payload });
    check('4 Wormhole down fails open', gate4.action === 'settle' && (gate4 as { wormhole: { status: string } }).wormhole.status === 'unavailable', JSON.stringify(gate4.wormhole));

    // 5. delivery (local, no server involved)
    const okDelivery = verifyDeliveryWormhole({
      quote: { mimeType: 'application/json' },
      response: { status: 200, contentType: 'application/json', bodyText: JSON.stringify({ ok: true }) },
      requestDigest: 'dry-run-digest',
    });
    const badDelivery = verifyDeliveryWormhole({
      quote: { mimeType: 'application/json' },
      response: { status: 500, contentType: 'application/json', bodyText: '{}' },
    });
    check('5 delivery: 200 JSON allows, 500 refuses X402-401', okDelivery.decision === 'allow' && badDelivery.decision === 'refuse' && badDelivery.findings[0]?.code === 'X402-401', `ok=${okDelivery.decision} bad=${badDelivery.decision}/${badDelivery.findings[0]?.code}`);

    // 6. tools visible + callable with the flag on (delivery tool, no network)
    const visible = visibleTools().some((t: { name: string }) => t.name === 'polypad_verify_delivery');
    const tool = TOOLS.find((t: { name: string }) => t.name === 'polypad_verify_delivery') as never;
    const out = await runTool({} as never, tool, { quote: { mimeType: 'application/json' }, response: { status: 200, contentType: 'application/json', bodyText: '{}' } }, { client: 'test', tier: 'free', keyId: null, ref: 'dry-run' } as never, false) as Record<string, unknown>;
    check('6 tools visible + delivery callable via runTool', visible && out.decision === 'allow', `visible=${visible} decision=${String(out.decision)}`);
  } finally {
    server.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(failed.length === 0 ? `\nAll ${results.length} dry-run scenarios passed. $0 spent, no live calls.` : `\n${failed.length} of ${results.length} scenarios FAILED.`);
  if (failed.length > 0) throw new Error(`${failed.length} dry-run scenario(s) failed`);

}

main().then(
  () => process.exit(0),
  (err) => { console.error(err); process.exit(1); },
);
