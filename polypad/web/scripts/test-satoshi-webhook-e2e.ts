/**
 * End-to-end Satoshi webhook test (real chain data, local delivery).
 *
 * Verifies the full poller path — scanBlock -> event -> save -> deliverAlert
 * -> local webhook — against ONE real early-coinbase spend, verified by
 * hand on mempool.space before this script was written:
 *
 *   coinbase dc8439aaa56d0b1046ead384c8fb4aed3c601d45c152c13695a5795ceba76051
 *   block 30,178, mined 2009-12-18T00:56:39Z, vout 0 = 50 BTC P2PK
 *   (source address 16pLdM4yWFkW4XSGJv5RT9HzL7J8bUapjM, derived P2PKH)
 *   spent by 31fa458a6a5abf63a74c832ca904f2207a56cfa6fa1c8f73ff486e1f2dd93140
 *   block 978,871, 2026-12-05T10:53:51Z, fee 1,219 sats, to new P2WSH
 *   bc1qtsua306cz56dkgty77d6klr86sz0segh8sul8lcavrecclyn4xmsldkaul
 *   (Arkham: an early miner, NOT Satoshi — same entity behind the 130+
 *   50 BTC moves since Dec 3.)
 *
 * The subscription row is inserted directly into the memory store: the
 * subscribe handler rejects localhost webhooks by design (SSRF guard —
 * webhookUrl must be public), so the handler path is tested separately
 * below for the localhost rejection. deliverAlert itself just POSTs.
 *
 * Run from the repo root: npx tsx scripts/test-satoshi-webhook-e2e.ts
 * Exits 0 on PASS, 1 on any failed assertion. Needs network access to
 * mempool.space + Kraken (price; null is fine).
 */
import http from 'node:http';
import { makeCtx } from '../lib/agents-api/v2/core';
import {
  __setSatoshiStore,
  __setWatchlistForTests,
  memoryStore,
  NEVER_QUANTUM_LINE,
  NEVER_SATOSHI_LINE,
  satoshiWatchSubscribe,
  type WatchRow,
} from '../lib/agents-api/v2/satoshi';
import { pollNewBlocks } from '../lib/agents-api/v2/satoshi-scan';

const COINBASE_TXID = 'dc8439aaa56d0b1046ead384c8fb4aed3c601d45c152c13695a5795ceba76051';
const SPEND_TXID = '31fa458a6a5abf63a74c832ca904f2207a56cfa6fa1c8f73ff486e1f2dd93140';
const SOURCE_ADDRESS = '16pLdM4yWFkW4XSGJv5RT9HzL7J8bUapjM';
const DEST_ADDRESS = 'bc1qtsua306cz56dkgty77d6klr86sz0segh8sul8lcavrecclyn4xmsldkaul';
const SPEND_HEIGHT = 978_871;

const failures: string[] = [];
function check(name: string, cond: boolean, detail = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures.push(name);
}

async function main() {
  const received: { headers: Record<string, unknown>; body: string }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      received.push({ headers: req.headers as Record<string, unknown>, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const webhookUrl = `http://127.0.0.1:${port}/hook`;

  const ctx = makeCtx({} as never);
  const proMeta = { client: 'e2e-test', ip: 'test', tier: 'pro', keyId: 'test-key', ref: 'e2e' } as never;
  const store = memoryStore();
  __setSatoshiStore(store);
  try {
    // 1. Localhost webhooks are rejected by the subscribe handler (SSRF guard).
    try {
      await satoshiWatchSubscribe(ctx, { webhookUrl } as never, proMeta);
      check('subscribe handler rejects localhost webhookUrl', false, 'no error thrown');
    } catch (e) {
      const code = (e as { code?: string }).code;
      check('subscribe handler rejects localhost webhookUrl', code === 'invalid_params', `code=${code}`);
    }

    // 2. Insert the subscription directly (the row the handler would create).
    const sub = await store.saveSubscription({ keyId: 'test-key', webhookUrl, label: 'e2e' });
    check('subscription row saved', typeof sub.id === 'string' && sub.active === true, `id=${sub.id}`);

    // 3. One-row watchlist: the verified block-30178 coinbase output.
    const row: WatchRow = [COINBASE_TXID, 0, 30_178, SOURCE_ADDRESS, 5_000_000_000];
    __setWatchlistForTests([row]);

    // 4. Poll state just below the spend block; scan through it.
    await store.savePollState(SPEND_HEIGHT - 1);
    const summary = await pollNewBlocks(store, ctx, { maxBlocks: 5 });
    check('poller scanned the spend block', summary.blocksScanned >= 1 && summary.toHeight >= SPEND_HEIGHT, `blocks=${summary.blocksScanned} to=${summary.toHeight}`);
    check('poller found exactly 1 event', summary.eventsFound === 1, `found=${summary.eventsFound}`);
    check('poller saved exactly 1 event', summary.eventsSaved === 1, `saved=${summary.eventsSaved}`);
    check('poller delivery ok', summary.deliveries.attempted === 1 && summary.deliveries.ok === 1 && summary.deliveries.failed === 0, JSON.stringify(summary.deliveries));

    // 5. The webhook received exactly one POST with the right shape.
    check('webhook got exactly 1 POST', received.length === 1, `received=${received.length}`);
    if (received.length === 1) {
      const payload = JSON.parse(received[0].body) as Record<string, unknown>;
      const ev = payload.event as Record<string, unknown>;
      check('payload type is satoshi_movement', payload.type === 'satoshi_movement');
      check('event txid is the real spend', ev.txid === SPEND_TXID, String(ev.txid));
      check('event blockHeight is 978871', ev.blockHeight === SPEND_HEIGHT, String(ev.blockHeight));
      const spent = ev.spentOutput as Record<string, unknown>;
      check('event amount is 50 BTC', ev.amountBtc === 50 && spent.amountBtc === 50, `amountBtc=${String(ev.amountBtc)}`);
      check('event spentOutput.address matches', spent.address === SOURCE_ADDRESS, String(spent.address));
      check('event spentOutput.minedHeight is 30178', spent.minedHeight === 30_178, String(spent.minedHeight));
      const dests = ev.destinations as { address: string; type: string; isNew: boolean }[];
      check('event destination is the new P2WSH address', Array.isArray(dests) && dests.some((d) => d.address === DEST_ADDRESS && d.type === 'segwit' && d.isNew === true), JSON.stringify(dests));
      check('event destinationSummary is new-segwit', ev.destinationSummary === 'new-segwit', String(ev.destinationSummary));
      const card = String(payload.card ?? '');
      check('card carries the never-quantum line', card.includes(NEVER_QUANTUM_LINE));
      check('card carries the never-Satoshi line', card.includes(NEVER_SATOSHI_LINE));
      check('card names the spend txid', card.includes(SPEND_TXID));
      check('card does not claim Satoshi moved (no bare claim)', !/Satoshi moved/i.test(card.replace(NEVER_SATOSHI_LINE, '')));
    }

    // 6. Idempotency: a second poll over the same range saves nothing, delivers nothing.
    await store.savePollState(SPEND_HEIGHT - 1);
    const again = await pollNewBlocks(store, ctx, { maxBlocks: 5 });
    check('second poll saves 0 events', again.eventsSaved === 0, `saved=${again.eventsSaved}`);
    check('second poll delivers nothing', again.deliveries.attempted === 0, `attempted=${again.deliveries.attempted}`);
    check('webhook still has exactly 1 POST', received.length === 1, `received=${received.length}`);
  } finally {
    __setSatoshiStore(null);
    __setWatchlistForTests(null);
    server.close();
  }

  console.log(failures.length === 0 ? '\nE2E PASS' : `\nE2E FAIL (${failures.length} failures)`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('E2E ERROR', e);
  process.exit(1);
});
