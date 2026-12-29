// Satoshi-wallet tools — unit tests.
// Run from the repo root:  npx tsx lib/agents-api/v2/satoshi.test.ts
// No network, no DB: global fetch is stubbed in every test and the store
// is the in-memory store. Live vectors come from the Dec 5, 2026 build:
// - Genesis coinbase tx 4a5e1e4b…eda33b pays 50 BTC to
//   1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa (P2PK; the address is DERIVED
//   from the pubkey — mempool.space returns no address for P2PK).
// - Block 100,000 coinbase 8c14f0db…06d87, 50 BTC, P2PK.
// - The two verified example 50 BTC moves are filled in by the backfill
//   scan (satoshi-context.ts VERIFIED_EXAMPLES); until then the examples
//   list is empty and the tools say so — they never invent examples.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, makeCtx } from './core';
import { TOOLS, runTool, visibleTools } from './tools';
import {
  __setSatoshiStore, __setWatchlistForTests, buildAlertCard, btcPrice,
  classifyDestination, destSummary, eventViewFromParts, isBtcAddress,
  memoryStore, satoshiMovements, satoshiQuantumContext, satoshiWallet,
  satoshiWatchSubscribe, satoshiWatchUnsubscribe, validateWebhookUrl,
  watchlistStats, NEVER_QUANTUM_LINE, NEVER_SATOSHI_LINE, DEC3_TS,
  type DestinationView, type SatoshiEventRow, type WatchRow,
} from './satoshi';
import { scanBlock } from './satoshi-scan';
import { p2pkhAddress } from '../../../scripts/build-satoshi-watchlist.mjs';
import { QUANTUM_STATEMENTS, QUANTUM_STANDING_FACTS } from './satoshi-context';

// --- fetch stub -------------------------------------------------------------

type FetchCall = { url: string; init: Record<string, unknown> };
let fetchCalls: FetchCall[] = [];
let fetchImpl: (call: FetchCall) => Promise<{ status: number; text: string }>;

function stubFetch() {
  fetchCalls = [];
  (globalThis as Record<string, unknown>).fetch = async (url: string, init: Record<string, unknown>) => {
    const call = { url, init };
    fetchCalls.push(call);
    const r = await fetchImpl(call);
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: { get: () => null },
      text: async () => r.text,
      json: async () => JSON.parse(r.text) as unknown,
    };
  };
}

const origFetch = globalThis.fetch;

function json(status: number, body: unknown) {
  return { status, text: JSON.stringify(body) };
}

function text(status: number, body: string) {
  return { status, text: body };
}

test.beforeEach(() => {
  stubFetch();
  __setSatoshiStore(memoryStore());
  __setWatchlistForTests(null);
});

test.afterEach(() => {
  (globalThis as Record<string, unknown>).fetch = origFetch;
  __setSatoshiStore(null);
  __setWatchlistForTests(null);
});

function ctx() {
  return makeCtx({} as never);
}

function proMeta(keyId = 'key_test_1') {
  return { ip: '127.0.0.1', client: null, ref: 'test', tier: 'pro' as const, keyId };
}

function freeMeta() {
  return { ip: '127.0.0.1', client: null, ref: 'test', tier: 'free' as const, keyId: null };
}

// --- fixtures ---------------------------------------------------------------

const GENESIS_TXID = '4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b';
const GENESIS_ADDR = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa';
const GENESIS_PUBKEY = '04678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5f';

function genesisRow(): WatchRow {
  return [GENESIS_TXID, 0, 0, GENESIS_ADDR, 5_000_000_000];
}

function eventRow(over: Partial<SatoshiEventRow> = {}): SatoshiEventRow {
  return {
    txid: 'spendtxid000000000000000000000000000000000000000000000000000001',
    blockHeight: 978900,
    blockTime: 1796412345,
    spentTxid: GENESIS_TXID,
    spentVout: 0,
    sourceAddress: GENESIS_ADDR,
    minedHeight: 0,
    amountSats: 5_000_000_000,
    destinations: [{ address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', type: 'segwit', isNew: true, amountBtc: 50 }],
    destSummary: 'new-segwit',
    firstSeenAt: new Date('2026-12-05T10:00:00Z'),
    deliveredTo: 0,
    deliveryErrors: [],
    ...over,
  };
}

// --- address derivation -----------------------------------------------------

test('p2pkhAddress derives the genesis address from the P2PK pubkey', () => {
  assert.equal(p2pkhAddress(GENESIS_PUBKEY), GENESIS_ADDR);
});

// --- classification ---------------------------------------------------------

test('classifyDestination names segwit, taproot, legacy, nested-segwit, other', () => {
  assert.equal(classifyDestination('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'), 'segwit');
  assert.equal(classifyDestination('bc1p5cyxnuxjv8x4v6v0p2y3x4z5w6e7r8t9y0u1i2o3p4q5r6s7t8u9v0w'), 'taproot');
  assert.equal(classifyDestination('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa'), 'legacy');
  assert.equal(classifyDestination('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'), 'nested-segwit');
  assert.equal(classifyDestination('not-an-address'), 'other');
});

test('destSummary: new-segwit only when every destination is new segwit', () => {
  const segwitNew: DestinationView = { address: 'bc1qaaa', type: 'segwit', isNew: true, amountBtc: 25 };
  const segwitOld: DestinationView = { address: 'bc1qbbb', type: 'segwit', isNew: false, amountBtc: 25 };
  const legacy: DestinationView = { address: '1aaa', type: 'legacy', isNew: true, amountBtc: 50 };
  assert.equal(destSummary([segwitNew, { ...segwitNew, address: 'bc1qccc' }]), 'new-segwit');
  assert.equal(destSummary([segwitNew, segwitOld]), 'segwit');
  assert.equal(destSummary([segwitNew, legacy]), 'mixed');
  assert.equal(destSummary([legacy]), 'other');
  assert.equal(destSummary([]), 'other');
});

test('isBtcAddress accepts legacy and bech32, rejects garbage', () => {
  assert.equal(isBtcAddress(GENESIS_ADDR), true);
  assert.equal(isBtcAddress('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'), true);
  assert.equal(isBtcAddress('bc1p5cyxnuxjv8x4v6v0p2y3x4z5w6e7r8t9y0u1i2o3p4q5r6s7t8u9v0w'), true);
  assert.equal(isBtcAddress('not an address'), false);
  assert.equal(isBtcAddress('0x9a21c75aC263cC43125E70200636f6397f8776d0'), false);
  assert.equal(isBtcAddress(''), false);
});

// --- alert card ---------------------------------------------------------------

test('buildAlertCard never claims a quantum break or that Satoshi moved', () => {
  const ev = eventViewFromParts({
    txid: eventRow().txid, blockHeight: 978900, blockTime: 1796412345,
    spentTxid: GENESIS_TXID, spentVout: 0, sourceAddress: GENESIS_ADDR,
    minedHeight: 0, minedDate: '2009-01-03', amountSats: 5_000_000_000,
    destinations: eventRow().destinations, firstSeenAt: '2026-12-05T10:00:00Z',
  });
  const card = buildAlertCard(ev, 44000);
  assert.match(card, /Early-miner reward moved — 50 BTC/);
  assert.match(card, /mempool\.space\/tx\/spendtxid/);
  assert.match(card, /~\$2,200,000 at \$44,000\/BTC/);
  assert.ok(card.includes(NEVER_QUANTUM_LINE));
  assert.ok(card.includes(NEVER_SATOSHI_LINE));
  assert.match(card, /does not mean Satoshi moved/);
  // No USD line without a price — never invent one.
  assert.ok(!buildAlertCard(ev).includes('$2,200,000'));
});

// --- webhook validation -------------------------------------------------------

test('validateWebhookUrl accepts public https, refuses the rest', () => {
  assert.equal(validateWebhookUrl('https://example.com/hook'), 'https://example.com/hook');
  assert.throws(() => validateWebhookUrl('http://example.com/hook'), /https/);
  assert.throws(() => validateWebhookUrl('https://localhost:3000/hook'), /public host/);
  assert.throws(() => validateWebhookUrl('https://192.168.1.5/hook'), /public host/);
  assert.throws(() => validateWebhookUrl('https://10.0.0.1/hook'), /public host/);
  assert.throws(() => validateWebhookUrl('https://user:pass@example.com/hook'), /username or password/);
  assert.throws(() => validateWebhookUrl('https://example.com/hook#frag'), /fragment/);
  assert.throws(() => validateWebhookUrl(''), /required/);
  assert.throws(() => validateWebhookUrl('https://example.com/' + 'x'.repeat(600)), /at most 500/);
});

// --- store --------------------------------------------------------------------

test('memory store round-trips events and subscriptions, pauses after 5 failed deliveries', async () => {
  const store = memoryStore();
  const ev = eventRow();
  await store.saveEvent(ev);
  assert.equal((await store.getEvent(ev.txid))?.txid, ev.txid);
  assert.equal((await store.getEventBySpent(GENESIS_TXID, 0))?.blockHeight, 978900);
  assert.equal((await store.listEvents(10)).length, 1);
  const totals = await store.countEventsSince(DEC3_TS);
  assert.equal(totals?.count, 1);
  assert.equal(totals?.totalSats, 5_000_000_000);

  const sub = await store.saveSubscription({ keyId: 'key_1', webhookUrl: 'https://example.com/hook', label: 'test' });
  assert.equal((await store.findSubscription('key_1', 'https://example.com/hook'))?.id, sub.id);
  assert.equal((await store.findSubscription('key_2', 'https://example.com/hook')), null);
  for (let i = 0; i < 4; i++) await store.updateSubscriptionDelivery(sub.id, false);
  assert.equal((await store.getSubscription(sub.id))?.active, true);
  await store.updateSubscriptionDelivery(sub.id, false);
  assert.equal((await store.getSubscription(sub.id))?.active, false);
  await store.deleteSubscription(sub.id);
  assert.equal(await store.getSubscription(sub.id), null);
});

// --- movements handler ----------------------------------------------------------

test('satoshiMovements lists recorded events and counts Dec 3 rewards', async () => {
  const store = memoryStore();
  __setSatoshiStore(store);
  __setWatchlistForTests([genesisRow()]);
  await store.saveEvent(eventRow({ blockTime: DEC3_TS - 1000, txid: 'a'.repeat(64) }));
  await store.saveEvent(eventRow({ blockTime: DEC3_TS + 1000, txid: 'b'.repeat(64) }));
  fetchImpl = async () => text(200, '1');
  const out = await satoshiMovements(ctx(), { limit: 10 });
  assert.equal(out.ok, true);
  assert.equal((out.events as unknown[]).length, 2);
  const since = out.sinceDec3 as { rewards: number; btc: number; status: string };
  assert.equal(since.rewards, 1);
  assert.equal(since.btc, 50);
  assert.equal(since.status, 'verified');
  assert.equal((out.watchlist as { outputs: number }).outputs, 1);
});

// --- wallet handler ---------------------------------------------------------------

test('satoshiWallet reports an unspent early output from live mempool reads', async () => {
  __setWatchlistForTests([genesisRow()]);
  fetchImpl = async ({ url }) => {
    if (url.includes('/address/1A1zP1')) {
      return json(200, { chain_stats: { tx_count: 1, funded_txo_sum: 5000000000, spent_txo_sum: 0 }, mempool_stats: { tx_count: 0 } });
    }
    if (url.includes('/outspend/')) return json(200, { spent: false });
    if (url.includes('/block-height/0')) return text(200, '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f');
    if (url.includes('/block/000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f')) {
      return json(200, { timestamp: 1231006505 });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const out = await satoshiWallet(ctx(), { address: GENESIS_ADDR });
  assert.equal(out.ok, true);
  assert.equal(out.inEarlySet, true);
  const outputs = out.outputs as { spent: boolean; amountBtc: number; minedDate: string }[];
  assert.equal(outputs.length, 1);
  assert.equal(outputs[0].spent, false);
  assert.equal(outputs[0].amountBtc, 50);
  assert.equal(outputs[0].minedDate, '2009-01-03');
});

test('satoshiWallet reports a spent output with classified destinations', async () => {
  __setWatchlistForTests([genesisRow()]);
  const spendTxid = 'c'.repeat(64);
  fetchImpl = async ({ url }) => {
    if (url.includes('/address/1A1zP1')) {
      return json(200, { chain_stats: { tx_count: 2, funded_txo_sum: 5000000000, spent_txo_sum: 5000000000 }, mempool_stats: { tx_count: 0 } });
    }
    if (url.includes('/outspend/')) return json(200, { spent: true, txid: spendTxid, vin: 0 });
    if (url.includes(`/tx/${spendTxid}`)) {
      return json(200, {
        txid: spendTxid,
        status: { confirmed: true, block_height: 978900, block_time: 1796412345 },
        vout: [
          { scriptpubkey_address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', value: 5000000000, scriptpubkey_type: 'v0_p2wpkh' },
        ],
      });
    }
    if (url.includes('/address/bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq')) {
      return json(200, { chain_stats: { tx_count: 1 }, mempool_stats: { tx_count: 0 } });
    }
    if (url.includes('/block-height/0')) return text(200, '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f');
    if (url.includes('/block/000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f')) {
      return json(200, { timestamp: 1231006505 });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const out = await satoshiWallet(ctx(), { address: GENESIS_ADDR });
  const outputs = out.outputs as { spent: boolean; destinations: DestinationView[]; destinationSummary: string }[];
  assert.equal(outputs[0].spent, true);
  assert.equal(outputs[0].destinations[0].type, 'segwit');
  assert.equal(outputs[0].destinations[0].isNew, true);
  assert.equal(outputs[0].destinationSummary, 'new-segwit');
});

test('satoshiWallet rejects a bad address and answers not-early for other addresses', async () => {
  await assert.rejects(() => satoshiWallet(ctx(), { address: 'not-an-address' }), (e: unknown) => e instanceof ApiError && e.code === 'invalid_params');
  fetchImpl = async ({ url }) => {
    if (url.includes('/address/')) return json(200, { chain_stats: { tx_count: 3, funded_txo_sum: 1000, spent_txo_sum: 500 }, mempool_stats: { tx_count: 0 } });
    throw new Error(`unexpected fetch ${url}`);
  };
  const out = await satoshiWallet(ctx(), { address: '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2' });
  assert.equal(out.inEarlySet, false);
  assert.equal((out.outputs as unknown[]).length, 0);
});

// --- subscribe / unsubscribe ------------------------------------------------------

test('subscribe is idempotent per key+url, requires a key, and unsubscribes only with the same key', async () => {
  fetchImpl = async () => json(200, {});
  const first = await satoshiWatchSubscribe(ctx(), { webhookUrl: 'https://example.com/hook', label: 'alerts' }, proMeta());
  assert.equal(first.ok, true);
  assert.equal(first.created, true);
  const subId = (first.subscription as { id: string }).id;
  const second = await satoshiWatchSubscribe(ctx(), { webhookUrl: 'https://example.com/hook' }, proMeta());
  assert.equal(second.created, false);
  assert.equal((second.subscription as { id: string }).id, subId);

  await assert.rejects(
    () => satoshiWatchSubscribe(ctx(), { webhookUrl: 'https://example.com/other' }, freeMeta()),
    (e: unknown) => e instanceof ApiError && e.status === 401,
  );
  await assert.rejects(
    () => satoshiWatchSubscribe(ctx(), { webhookUrl: 'http://example.com/hook' }, proMeta()),
    (e: unknown) => e instanceof ApiError && e.code === 'invalid_params',
  );

  await assert.rejects(
    () => satoshiWatchUnsubscribe(ctx(), { subscriptionId: subId }, proMeta('key_other')),
    (e: unknown) => e instanceof ApiError && e.status === 403,
  );
  const gone = await satoshiWatchUnsubscribe(ctx(), { subscriptionId: subId }, proMeta());
  assert.equal(gone.unsubscribed, true);
  const again = await satoshiWatchUnsubscribe(ctx(), { subscriptionId: subId }, proMeta());
  assert.equal(again.found, false);
});

// --- quantum context ------------------------------------------------------------

test('satoshiQuantumContext carries live price, statements, and standing facts', async () => {
  const store = memoryStore();
  __setSatoshiStore(store);
  await store.saveEvent(eventRow({ blockTime: DEC3_TS + 5000 }));
  fetchImpl = async ({ url }) => {
    if (url.includes('api.kraken.com')) {
      return json(200, { error: [], result: { XXBTZUSD: { c: ['44000.0'], o: '45500.0', h: ['46000.0'], l: ['40832.9'] } } });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const out = await satoshiQuantumContext(ctx(), {});
  assert.equal(out.ok, true);
  const price = out.price as { usd: number; change24hPct: number };
  assert.equal(price.usd, 44000);
  assert.ok(Math.abs(price.change24hPct - ((44000 - 45500) / 45500) * 100) < 0.01);
  const statements = out.statements as { org: string }[];
  assert.ok(statements.some((s) => s.org.includes('Anthropic + OpenAI')));
  const facts = out.standingFacts as string[];
  assert.ok(facts.some((f) => f.includes('Satoshi\'s roughly 1.1M BTC has not moved')));
  assert.ok(facts.some((f) => f.includes('NOT named as affected')));
  const migration = out.migration as { status: string; value: string }[];
  assert.equal(migration[0].status, 'verified');
  assert.match(migration[0].value, /1 rewards \(50 BTC\)/);
  assert.ok((out.examples as unknown[]).length === 0, 'examples stay empty until the backfill verifies them');
  assert.ok(QUANTUM_STATEMENTS.length > 0 && QUANTUM_STANDING_FACTS.length > 0);
});

test('btcPrice degrades to null when Kraken is down', async () => {
  fetchImpl = async () => ({ status: 500, text: 'boom' });
  assert.equal(await btcPrice(ctx()), null);
});

// --- block scan -------------------------------------------------------------------

test('scanBlock finds a spend of a watched output and classifies new SegWit destinations', async () => {
  __setWatchlistForTests([genesisRow()]);
  const spendTxid = 'd'.repeat(64);
  const blockHash = 'e'.repeat(64);
  fetchImpl = async ({ url }) => {
    if (url.includes('/block-height/978900')) return text(200, blockHash);
    if (url.endsWith(`/block/${blockHash}`)) return json(200, { timestamp: 1796412345 });
    if (url.includes(`/block/${blockHash}/txs/0`)) {
      return json(200, [
        { txid: 'coinbase', vin: [{ is_coinbase: true }], vout: [] },
        {
          txid: spendTxid,
          vin: [{ txid: GENESIS_TXID, vout: 0, prevout: { scriptpubkey_address: GENESIS_ADDR, value: 5000000000 } }],
          vout: [{ scriptpubkey_address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', value: 5000000000, scriptpubkey_type: 'v0_p2wpkh' }],
        },
      ]);
    }
    if (url.includes('/address/bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq')) {
      return json(200, { chain_stats: { tx_count: 1 }, mempool_stats: { tx_count: 0 } });
    }
    if (url.includes('/block-height/0')) return text(200, '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f');
    if (url.includes('/block/000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f')) {
      return json(200, { timestamp: 1231006505 });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const { events, txCount } = await scanBlock(978900, ctx());
  assert.equal(txCount, 2);
  assert.equal(events.length, 1);
  assert.equal(events[0].txid, spendTxid);
  assert.equal(events[0].spentTxid, GENESIS_TXID);
  assert.equal(events[0].amountSats, 5_000_000_000);
  assert.equal(events[0].destSummary, 'new-segwit');
  assert.equal(events[0].destinations[0].isNew, true);
});

// --- registry ---------------------------------------------------------------------

test('all five Satoshi tools are registered and visible', () => {
  const names = [
    'polypad_satoshi_movements',
    'polypad_satoshi_wallet',
    'polypad_satoshi_watch_subscribe',
    'polypad_satoshi_watch_unsubscribe',
    'polypad_quantum_context',
  ];
  for (const n of names) {
    assert.ok(TOOLS.some((t) => t.name === n), `${n} registered`);
    assert.ok(visibleTools().some((t) => t.name === n), `${n} visible`);
  }
  const keyed = TOOLS.filter((t) => t.name.startsWith('polypad_satoshi_watch_'));
  assert.ok(keyed.every((t) => t.requiresApiKey === true), 'watch tools require an API key');
});

test('runTool routes polypad_quantum_context end to end (memory store, stubbed Kraken)', async () => {
  const store = memoryStore();
  __setSatoshiStore(store);
  fetchImpl = async ({ url }) => {
    if (url.includes('api.kraken.com')) {
      return json(200, { error: [], result: { XXBTZUSD: { c: ['44000.0'], o: '45000.0', h: ['46000.0'], l: ['41000.0'] } } });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const tool = TOOLS.find((t) => t.name === 'polypad_quantum_context');
  assert.ok(tool);
  const out = await runTool(ctx(), tool, {}, freeMeta(), false);
  assert.equal(out.ok, true);
  assert.equal((out.price as { usd: number }).usd, 44000);
});
