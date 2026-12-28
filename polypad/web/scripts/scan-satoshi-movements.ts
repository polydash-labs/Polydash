/**
 * Backfill / verification scan for the Satoshi watchlist.
 *
 * Scans a Bitcoin height range for spends of watched early-coinbase
 * outputs, saves every event found (idempotent), and reports the
 * aggregate — this is what verifies the as-reported Dec 3–5 counts
 * (~131–137 rewards) from chain data, and what produces the two verified
 * example 50 BTC moves for the alert card.
 *
 * Usage (from the repo root; DATABASE_URL is read from .env.local, the
 * same file the migrate scripts use — quotes stripped):
 *   npx tsx scripts/scan-satoshi-movements.ts --from-date 2026-12-03 --to-height 978916
 *   npx tsx scripts/scan-satoshi-movements.ts --from-height 978300 --to-height 978916 --dry-run
 *
 * --from-date is an ISO date (UTC midnight). --to-height defaults to the
 * current tip. --dry-run scans without saving (memory store). --out writes
 * the found events as JSON.
 */
import { readFileSync, writeFileSync } from 'node:fs';

// --- env first: Prisma reads DATABASE_URL at client construction, and
// imports are hoisted, so load .env.local before importing anything
// that touches the database.
function loadEnvLocal(): void {
  try {
    const env = readFileSync(new URL('../.env.local', import.meta.url), 'utf8');
    for (const line of env.split('\n')) {
      const m = line.match(/^([A-Z_]+)=(.*)$/);
      if (!m) continue;
      if (process.env[m[1]] !== undefined) continue;
      let v = m[2].trim();
      if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1);
      process.env[m[1]] = v;
    }
  } catch {
    // No .env.local — fall back to whatever the shell provides.
  }
}
loadEnvLocal();

const { getSatoshiStore, getWatchlist, memoryStore, watchlistStats } = await import('../lib/agents-api/v2/satoshi');
const { scanBlockRange, tipHeight } = await import('../lib/agents-api/v2/satoshi-scan');
const { defaultCtx } = await import('../lib/agents-api/v2/core');
const { memGet, memText } = await import('../lib/agents-api/v2/satoshi');
import type { SatoshiEventRow } from '../lib/agents-api/v2/satoshi';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a.startsWith('--')) {
    const next = process.argv[i + 1];
    args.set(a.slice(2), next && !next.startsWith('--') ? next : '1');
    if (next && !next.startsWith('--')) i++;
  }
}

const DRY_RUN = args.has('dry-run');
const OUT = args.get('out');

async function heightAtTimestamp(ts: number): Promise<number> {
  // Binary search: first height whose block timestamp is >= ts.
  const tip = await tipHeight();
  let lo = 900_000;
  let hi = tip;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const hash = await memText(`/block-height/${mid}`);
    const block = hash ? await memGet(`/block/${hash}`) as { timestamp?: number } : null;
    const t = block?.timestamp ?? 0;
    if (t < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

async function main(): Promise<void> {
  const stats = watchlistStats();
  console.log(`watchlist: ${stats.outputs} outputs, blocks ${stats.blocks}, complete=${stats.complete}`);
  if (!stats.complete) {
    console.error('ABORT: the watchlist is not complete yet (enumeration still running or placeholder). Run the backfill after scripts/build-satoshi-watchlist.mjs finishes.');
    process.exit(1);
  }
  const tip = await tipHeight();
  const toHeight = args.has('to-height') ? Number(args.get('to-height')) : tip;
  let fromHeight: number;
  if (args.has('from-height')) {
    fromHeight = Number(args.get('from-height'));
  } else if (args.has('from-date')) {
    const ts = Math.floor(Date.parse(`${args.get('from-date')}T00:00:00Z`) / 1000);
    if (!Number.isFinite(ts)) throw new Error('--from-date must be an ISO date, e.g. 2026-12-03');
    fromHeight = await heightAtTimestamp(ts);
    console.log(`from-date ${args.get('from-date')} => height ${fromHeight}`);
  } else {
    throw new Error('pass --from-height or --from-date');
  }
  if (!Number.isFinite(fromHeight) || !Number.isFinite(toHeight) || fromHeight > toHeight) {
    throw new Error(`bad range: ${fromHeight}..${toHeight} (tip ${tip})`);
  }
  console.log(`scanning blocks ${fromHeight}..${toHeight} (${toHeight - fromHeight + 1} blocks, tip ${tip})${DRY_RUN ? ' — DRY RUN, nothing saved' : ''}`);

  const store = DRY_RUN ? memoryStore() : getSatoshiStore();
  const ctx = defaultCtx();
  const found: SatoshiEventRow[] = [];
  const t0 = Date.now();
  const res = await scanBlockRange(store, ctx, fromHeight, toHeight, (ev) => {
    console.log(
      `EVENT block ${ev.blockHeight} tx ${ev.txid} spent ${ev.spentTxid}:${ev.spentVout} ` +
        `(mined ${ev.minedHeight}, ${ev.amountSats / 1e8} BTC) -> ${ev.destSummary} ` +
        `[${ev.destinations.map((d) => `${d.address.slice(0, 12)}…(${d.type}${d.isNew ? ',new' : ''})`).join(', ')}]`,
    );
    found.push(ev);
  });
  const totalBtc = found.reduce((s, e) => s + e.amountSats / 1e8, 0);
  console.log(
    `DONE: ${res.blocksScanned} blocks, ${res.txsScanned} txs, ${res.eventsFound} events found, ` +
      `${res.eventsSaved} saved, ${totalBtc} BTC total, ${((Date.now() - t0) / 1000).toFixed(0)}s`,
  );
  // The two most recent 50 BTC events, for the alert-card examples.
  const fifties = found
    .filter((e) => e.amountSats === 5_000_000_000)
    .sort((a, b) => b.blockHeight - a.blockHeight)
    .slice(0, 2);
  console.log('two most recent 50 BTC example txids:');
  for (const e of fifties) console.log(`  ${e.txid} (block ${e.blockHeight})`);
  if (OUT) {
    writeFileSync(OUT, JSON.stringify(found, null, 2));
    console.log(`wrote ${found.length} events to ${OUT}`);
  }
}

main().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
