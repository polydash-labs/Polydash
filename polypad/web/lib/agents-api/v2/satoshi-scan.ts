/**
 * Satoshi block scanning (v2.7.0) — shared by the Vercel cron poller
 * (app/api/cron/satoshi-poll) and the backfill script
 * (scripts/scan-satoshi-movements.ts).
 *
 * One block at a time: page through /block/:hash/txs/:start_index (25 txs
 * per page), match every input's prevout against the watchlist, and build
 * an event per spent early-coinbase output. Destination "new" status comes
 * from the address's total tx count (1 = this spend is its only tx).
 *
 * Alert rule: only confirmed blocks are scanned (the poller reads the
 * confirmed tip), so every event here already has 1 confirmation.
 * Nothing in this file claims a quantum break or that Satoshi moved —
 * the card footer (satoshi.ts) carries both lines on every alert.
 */
import { cached, type Ctx } from './core';
import {
  btcPrice, buildAlertCard, classifyDestination, destSummary, deliverAlert,
  eventViewFromParts, getBlockTime, getSatoshiStore, getWatchlist, isoDate,
  memGet, memText, type DestinationView, type SatoshiEventRow, type SatoshiStore,
  type WatchRow,
} from './satoshi';

function asObj(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function numOf(o: Record<string, unknown>, keys: string[]): number | null {
  for (const k of keys) {
    if (typeof o[k] === 'number' && Number.isFinite(o[k] as number)) return o[k] as number;
    if (typeof o[k] === 'string' && (o[k] as string) !== '' && Number.isFinite(Number(o[k]))) return Number(o[k]);
  }
  return null;
}

function strOf(o: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) if (typeof o[k] === 'string' && (o[k] as string) !== '') return o[k] as string;
  return '';
}

/** Confirmed chain tip height, from mempool.space (Blockstream fallback). */
export async function tipHeight(): Promise<number> {
  const h = await memGet('/blocks/tip/height');
  if (typeof h !== 'number' || !Number.isFinite(h)) throw new Error('tip height did not parse');
  return h;
}

/** Destination views for one spend tx, with isNew from live address stats. */
async function destinationsFor(ctx: Ctx, tx: Record<string, unknown>): Promise<DestinationView[]> {
  const vouts = Array.isArray(tx.vout) ? (tx.vout as unknown[]) : [];
  const out: DestinationView[] = [];
  for (const rawV of vouts) {
    const o = asObj(rawV);
    const addr = strOf(o, ['scriptpubkey_address']);
    if (addr === '') continue; // OP_RETURN / exotic scripts carry no address
    const stats = asObj(
      await cached(ctx, `satoshi:addr:${addr}`, 60_000, () => memGet(`/address/${encodeURIComponent(addr)}`)),
    );
    const cs = asObj(stats.chain_stats);
    const ms = asObj(stats.mempool_stats);
    const txCount = (numOf(cs, ['tx_count']) ?? 0) + (numOf(ms, ['tx_count']) ?? 0);
    out.push({
      address: addr,
      type: classifyDestination(addr),
      isNew: txCount <= 1,
      amountBtc: (numOf(o, ['value']) ?? 0) / 1e8,
    });
  }
  return out;
}

async function eventFromSpend(
  ctx: Ctx, tx: Record<string, unknown>, watched: WatchRow,
  block: { height: number; time: number },
): Promise<SatoshiEventRow> {
  const [spentTxid, spentVout, minedHeight, sourceAddress, sats] = watched;
  const spendTxid = strOf(tx, ['txid']);
  const destinations = await destinationsFor(ctx, tx);
  const minedTs = await getBlockTime(minedHeight);
  void minedTs; // minedDate is resolved by the view builder; the row keeps the height
  return {
    txid: spendTxid,
    blockHeight: block.height,
    blockTime: block.time,
    spentTxid,
    spentVout,
    sourceAddress: sourceAddress ?? '',
    minedHeight,
    amountSats: sats,
    destinations,
    destSummary: destSummary(destinations),
    firstSeenAt: new Date(),
    deliveredTo: 0,
    deliveryErrors: [],
  };
}

/**
 * Scan one confirmed block for spends of watched outputs. Returns the
 * events found (unsaved) and the tx count scanned.
 */
export async function scanBlock(height: number, ctx: Ctx): Promise<{ events: SatoshiEventRow[]; txCount: number }> {
  const watch = getWatchlist();
  const hash = await memText(`/block-height/${height}`);
  if (!hash) throw new Error(`no block hash for height ${height}`);
  const block = asObj(await memGet(`/block/${hash}`));
  const blockTime = numOf(block, ['timestamp']) ?? 0;
  const events: SatoshiEventRow[] = [];
  let txCount = 0;
  let start = 0;
  for (;;) {
    const txs = await memGet(`/block/${hash}/txs/${start}`);
    if (!Array.isArray(txs) || txs.length === 0) break;
    txCount += txs.length;
    for (const rawTx of txs) {
      const tx = asObj(rawTx);
      const vin = Array.isArray(tx.vin) ? (tx.vin as unknown[]) : [];
      for (const rawVin of vin) {
        const v = asObj(rawVin);
        const prevTxid = strOf(v, ['txid']);
        const prevVout = numOf(v, ['vout']);
        if (prevTxid === '' || prevVout === null) continue; // coinbase input
        const watched = watch.byOutpoint.get(`${prevTxid}:${prevVout}`);
        if (!watched) continue;
        events.push(await eventFromSpend(ctx, tx, watched, { height, time: blockTime }));
      }
    }
    if (txs.length < 25) break;
    start += 25;
  }
  return { events, txCount };
}

export type PollSummary = {
  tip: number;
  fromHeight: number | null;
  toHeight: number;
  blocksScanned: number;
  txsScanned: number;
  eventsFound: number;
  eventsSaved: number;
  deliveries: { attempted: number; ok: number; failed: number };
  errors: { height: number; error: string }[];
};

/**
 * Poll new confirmed blocks since the stored poll state (or from the tip
 * on the first run — history is the backfill script's job, not the
 * cron's). At most maxBlocks per run; the state advances per block, so a
 * failed block is retried on the next run instead of being skipped.
 * Each new event is saved, then delivered to every active subscription
 * (JSON + card), with delivery bookkeeping on the event row.
 */
export async function pollNewBlocks(store: SatoshiStore, ctx: Ctx, opts: { maxBlocks?: number } = {}): Promise<PollSummary> {
  const maxBlocks = opts.maxBlocks ?? 12;
  const tip = await tipHeight();
  const state = await store.getPollState();
  const fromHeight = state ? state.lastHeight + 1 : tip;
  const toHeight = Math.min(tip, fromHeight + maxBlocks - 1);
  const summary: PollSummary = {
    tip, fromHeight: fromHeight > tip ? null : fromHeight, toHeight,
    blocksScanned: 0, txsScanned: 0, eventsFound: 0, eventsSaved: 0,
    deliveries: { attempted: 0, ok: 0, failed: 0 }, errors: [],
  };
  if (fromHeight > tip) return summary;
  const price = await btcPrice(ctx);
  const subs = await store.listSubscriptions(true);
  for (let h = fromHeight; h <= toHeight; h++) {
    try {
      const { events, txCount } = await scanBlock(h, ctx);
      summary.blocksScanned += 1;
      summary.txsScanned += txCount;
      summary.eventsFound += events.length;
      for (const ev of events) {
        const existing = await store.getEventBySpent(ev.spentTxid, ev.spentVout);
        if (existing) continue; // idempotent: already recorded
        await store.saveEvent(ev);
        summary.eventsSaved += 1;
        const minedTs = await getBlockTime(ev.minedHeight);
        const view = eventViewFromParts({
          txid: ev.txid,
          blockHeight: ev.blockHeight,
          blockTime: ev.blockTime,
          spentTxid: ev.spentTxid,
          spentVout: ev.spentVout,
          sourceAddress: ev.sourceAddress,
          minedHeight: ev.minedHeight,
          minedDate: isoDate(minedTs),
          amountSats: ev.amountSats,
          destinations: ev.destinations,
          firstSeenAt: ev.firstSeenAt instanceof Date ? ev.firstSeenAt.toISOString() : String(ev.firstSeenAt),
        });
        const payload = {
          type: 'satoshi_movement',
          event: view,
          card: buildAlertCard(view, price?.usd ?? null),
          deliveredAt: new Date().toISOString(),
        };
        let delivered = 0;
        const errs: unknown[] = [];
        for (const sub of subs) {
          summary.deliveries.attempted += 1;
          const r = await deliverAlert(sub.webhookUrl, payload);
          await store.updateSubscriptionDelivery(sub.id, r.ok);
          if (r.ok) { delivered += 1; summary.deliveries.ok += 1; }
          else { summary.deliveries.failed += 1; errs.push({ subscriptionId: sub.id, status: r.status }); }
        }
        await store.updateEventDelivery(`${ev.txid}:${ev.spentVout}`, delivered, errs);
      }
    } catch (e) {
      summary.errors.push({ height: h, error: String((e as Error)?.message ?? e) });
      break; // do not advance past a failed block
    }
    await store.savePollState(h);
  }
  return summary;
}

/**
 * Backfill: scan a height range (inclusive), save every event found, and
 * leave the poll state at the end height. Idempotent — events already in
 * the store are skipped. Used by scripts/scan-satoshi-movements.ts to
 * verify the as-reported Dec 3–5 counts from chain data.
 */
export async function scanBlockRange(
  store: SatoshiStore, ctx: Ctx, fromHeight: number, toHeight: number,
  onEvent?: (ev: SatoshiEventRow) => void,
): Promise<{ blocksScanned: number; txsScanned: number; eventsFound: number; eventsSaved: number }> {
  let blocksScanned = 0;
  let txsScanned = 0;
  let eventsFound = 0;
  let eventsSaved = 0;
  for (let h = fromHeight; h <= toHeight; h++) {
    const { events, txCount } = await scanBlock(h, ctx);
    blocksScanned += 1;
    txsScanned += txCount;
    eventsFound += events.length;
    for (const ev of events) {
      onEvent?.(ev);
      const existing = await store.getEventBySpent(ev.spentTxid, ev.spentVout);
      if (existing) continue;
      await store.saveEvent(ev);
      eventsSaved += 1;
    }
    if (h % 50 === 0) await store.savePollState(h);
  }
  await store.savePollState(toHeight);
  return { blocksScanned, txsScanned, eventsFound, eventsSaved };
}
