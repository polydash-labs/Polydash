/**
 * Satoshi-wallet tools (v2.7.0) — early-miner movements + quantum context.
 *
 * Five tools: polypad_satoshi_movements, polypad_satoshi_wallet,
 * polypad_satoshi_watch_subscribe / _unsubscribe, polypad_quantum_context.
 *
 * Scope (decided Dec 5, 2026 — see the build brief):
 * - Early = Bitcoin blocks 0..100,000 (mined through 2010-12-29, the
 *   Satoshi era). Mining rewards (coinbase outputs) only, v1.
 * - The watchlist is generated data: scripts/build-satoshi-watchlist.mjs
 *   enumerates every coinbase output ≤ block 100,000 from mempool.space
 *   (Blockstream fallback) into satoshi-watchlist.json. The poller matches
 *   new-block inputs against it; nothing here rescans history per call.
 * - Alerts fire only after 1 confirmation. A movement is a movement —
 *   it is NOT proof of a quantum break, and it does NOT mean Satoshi
 *   moved. Satoshi's roughly 1.1M BTC has not moved.
 * - Webhook subscriptions require a Polypad API key (requiresApiKey on
 *   the subscribe/unsubscribe tools + a keyId ownership check in the
 *   handlers). The read tools are public: the data is public chain data.
 * - Data: mempool.space (primary) + Blockstream (fallback). No key, no
 *   paid service. BTC price: Kraken public ticker (same as markets.ts).
 *
 * Storage: events, subscriptions, and poll state live in Neon (Prisma
 * models SatoshiEvent / SatoshiSubscription / SatoshiPollState — see
 * scripts/migrate-satoshi-tables.mjs). Reads degrade through withTimeout
 * like the rest of the v2 API; writes fail closed with satoshi_unavailable.
 */
import { ApiError, cached, optUint, type Ctx, type Meta } from './core';
import { prisma, withTimeout } from '@/lib/db';
import watchlistRowsRaw from './satoshi-watchlist.json';
import {
  QUANTUM_CORPORATE, QUANTUM_MARKET_REPORTED, QUANTUM_MIGRATION,
  QUANTUM_STANDING_FACTS, QUANTUM_STATEMENTS, VERIFIED_EXAMPLES,
} from './satoshi-context';

const MEMPOOL_API = 'https://mempool.space/api';
const BLOCKSTREAM_API = 'https://blockstream.info/api';
const KRAKEN_TICKER = 'https://api.kraken.com/0/public/Ticker?pair=XBTUSD';
const UA = 'Polypad/2.7 (+https://polypad.family)';
const FETCH_TIMEOUT_MS = 8_000;

/** Dec 3, 2026 00:00 UTC — the start of the current early-miner move wave. */
export const DEC3_TS = 1796256000;
/** Last block of the v1 watchlist (mined 2010-12-29). */
export const EARLY_END_HEIGHT = 100_000;

export const NEVER_QUANTUM_LINE =
  'A movement is a movement: it shows an old wallet spent coins. It is not proof of a quantum break — no quantum break of today\'s encryption has been demonstrated by anyone.';
export const NEVER_SATOSHI_LINE =
  'It does not mean Satoshi moved — Satoshi\'s roughly 1.1M BTC has not moved.';

// ---------------------------------------------------------------- types

/** One watchlist row: [coinbase txid, vout, mined height, address|null, sats]. */
export type WatchRow = [string, number, number, string | null, number];

export type DestinationView = {
  address: string;
  type: 'segwit' | 'taproot' | 'legacy' | 'nested-segwit' | 'other';
  isNew: boolean;
  amountBtc: number;
};

export type SatoshiEventView = {
  txid: string;
  blockHeight: number;
  blockTime: number;
  blockDate: string;
  spentOutput: {
    txid: string;
    vout: number;
    address: string | null;
    minedHeight: number;
    minedDate: string | null;
    amountBtc: number;
  };
  amountBtc: number;
  destinations: DestinationView[];
  destinationSummary: 'new-segwit' | 'segwit' | 'mixed' | 'other';
  mempoolUrl: string;
  firstSeenAt: string | null;
};

// ---------------------------------------------------------------- watchlist

export type WatchlistStats = {
  loaded: boolean;
  outputs: number;
  blocks: number;
  totalBtc: number;
  complete: boolean;
  range: string;
  note: string;
};

type WatchIndexes = {
  byOutpoint: Map<string, WatchRow>;
  byAddress: Map<string, WatchRow[]>;
  stats: WatchlistStats;
};

let watchlistOverride: WatchRow[] | null = null;
/** Test seam: replace the watchlist with in-memory rows. */
export function __setWatchlistForTests(rows: WatchRow[] | null): void {
  watchlistOverride = rows;
  watchIndexes = null;
}

let watchIndexes: WatchIndexes | null = null;

function buildIndexes(rows: WatchRow[]): WatchIndexes {
  const byOutpoint = new Map<string, WatchRow>();
  const byAddress = new Map<string, WatchRow[]>();
  const heights = new Set<number>();
  let totalSats = 0;
  let valid = 0;
  for (const r of rows) {
    if (!Array.isArray(r) || r.length !== 5 || typeof r[0] !== 'string' || r[0].length !== 64) continue;
    valid++;
    byOutpoint.set(`${r[0]}:${r[1]}`, r);
    if (typeof r[3] === 'string' && r[3] !== '') {
      const list = byAddress.get(r[3]) ?? [];
      list.push(r);
      byAddress.set(r[3], list);
    }
    heights.add(r[2]);
    totalSats += typeof r[4] === 'number' ? r[4] : 0;
  }
  const maxHeight = heights.size > 0 ? Math.max(...heights) : -1;
  const complete = valid > 90_000 && maxHeight === EARLY_END_HEIGHT;
  return {
    byOutpoint,
    byAddress,
    stats: {
      loaded: valid > 0,
      outputs: valid,
      blocks: heights.size,
      totalBtc: totalSats / 1e8,
      complete,
      range: `blocks 0–${EARLY_END_HEIGHT}`,
      note:
        valid === 0
          ? 'The early-coinbase watchlist has not been built yet (enumeration in progress) — movements and wallet lookups fall back to live mempool.space reads only.'
          : complete
            ? `Complete: every coinbase output in blocks 0–${EARLY_END_HEIGHT}.`
            : `Partial watchlist (${valid} outputs, max height ${maxHeight}) — enumeration incomplete, do not treat counts as final.`,
    },
  };
}

/** The watchlist indexes (cached per process; test override wins). */
export function getWatchlist(): WatchIndexes {
  if (!watchIndexes) {
    const rows = (watchlistOverride ?? watchlistRowsRaw) as unknown as WatchRow[];
    watchIndexes = buildIndexes(Array.isArray(rows) ? rows : []);
  }
  return watchIndexes;
}

export function watchlistStats(): WatchlistStats {
  return getWatchlist().stats;
}

// ---------------------------------------------------------------- mempool client

function unavailable(detail?: string): ApiError {
  return new ApiError(
    503,
    'satoshi_unavailable',
    detail ?? 'mempool.space and Blockstream did not answer. Try again shortly.',
  );
}

type FetchResult = { status: number; text: string };

async function fetchRaw(url: string): Promise<FetchResult> {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/json', 'user-agent': UA } });
  } catch {
    throw unavailable();
  }
  return { status: res.status, text: await res.text() };
}

/**
 * GET with mempool.space primary + Blockstream fallback. Returns null on
 * 404 (a lookup miss is a normal outcome, not an error). Any other
 * failure on both sources is a 503.
 */
export async function memGet(path: string): Promise<unknown> {
  let first: FetchResult | null = null;
  for (const base of [MEMPOOL_API, BLOCKSTREAM_API]) {
    try {
      const r = await fetchRaw(`${base}${path}`);
      first = r;
      if (r.status === 404) return null;
      if (r.status >= 400) continue;
      if (r.text === '') return null;
      return JSON.parse(r.text) as unknown;
    } catch (e) {
      if (e instanceof ApiError) continue;
      throw e;
    }
  }
  void first;
  throw unavailable();
}

/** Plain-text GET (block-height lookups return a bare hash, not JSON). */
export async function memText(path: string): Promise<string | null> {
  for (const base of [MEMPOOL_API, BLOCKSTREAM_API]) {
    try {
      const r = await fetchRaw(`${base}${path}`);
      if (r.status === 404) return null;
      if (r.status >= 400) continue;
      return r.text.trim();
    } catch (e) {
      if (e instanceof ApiError) continue;
      throw e;
    }
  }
  throw unavailable();
}

// ---------------------------------------------------------------- helpers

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

function reqStr(input: Record<string, unknown>, field: string, what: string): string {
  const v = typeof input[field] === 'string' ? (input[field] as string).trim() : '';
  if (!v) throw new ApiError(400, 'invalid_params', `${field} is required: ${what}.`, { field });
  return v;
}

const BTC_ADDRESS_RE = /^(1[a-km-zA-HJ-NP-Z1-9]{25,34}|3[a-km-zA-HJ-NP-Z1-9]{25,34}|bc1[qp][a-z0-9]{38,59})$/;

export function isBtcAddress(s: string): boolean {
  return BTC_ADDRESS_RE.test(s);
}

/** Block timestamps never change: cache them for the life of the process. */
const blockTimeCache = new Map<number, number>();

export async function getBlockTime(height: number): Promise<number | null> {
  const hit = blockTimeCache.get(height);
  if (hit !== undefined) return hit;
  const hash = await memText(`/block-height/${height}`);
  if (!hash) return null;
  const block = asObj(await memGet(`/block/${hash}`));
  const ts = numOf(block, ['timestamp']);
  if (ts === null) return null;
  blockTimeCache.set(height, ts);
  return ts;
}

export function isoDate(ts: number | null): string | null {
  if (ts === null || !Number.isFinite(ts)) return null;
  return new Date(ts * 1000).toISOString().slice(0, 10);
}

export function classifyDestination(address: string): DestinationView['type'] {
  if (address.startsWith('bc1q')) return 'segwit';
  if (address.startsWith('bc1p')) return 'taproot';
  if (address.startsWith('3')) return 'nested-segwit';
  if (address.startsWith('1')) return 'legacy';
  return 'other';
}

export function destSummary(dests: DestinationView[]): SatoshiEventView['destinationSummary'] {
  if (dests.length === 0) return 'other';
  const allSegwit = dests.every((d) => d.type === 'segwit' || d.type === 'taproot');
  const allNew = dests.every((d) => d.isNew);
  if (allSegwit && allNew) return 'new-segwit';
  if (allSegwit) return 'segwit';
  const anySegwit = dests.some((d) => d.type === 'segwit' || d.type === 'taproot');
  return anySegwit ? 'mixed' : 'other';
}

/** Short display form of an address for the card (full address stays in the JSON). */
function shortAddr(a: string): string {
  return a.length > 16 ? `${a.slice(0, 10)}…${a.slice(-4)}` : a;
}

export function eventViewFromParts(parts: {
  txid: string;
  blockHeight: number;
  blockTime: number;
  spentTxid: string;
  spentVout: number;
  sourceAddress: string | null;
  minedHeight: number;
  minedDate: string | null;
  amountSats: number;
  destinations: DestinationView[];
  firstSeenAt: string | null;
}): SatoshiEventView {
  return {
    txid: parts.txid,
    blockHeight: parts.blockHeight,
    blockTime: parts.blockTime,
    blockDate: isoDate(parts.blockTime) ?? '',
    spentOutput: {
      txid: parts.spentTxid,
      vout: parts.spentVout,
      address: parts.sourceAddress,
      minedHeight: parts.minedHeight,
      minedDate: parts.minedDate,
      amountBtc: parts.amountSats / 1e8,
    },
    amountBtc: parts.amountSats / 1e8,
    destinations: parts.destinations,
    destinationSummary: destSummary(parts.destinations),
    mempoolUrl: `https://mempool.space/tx/${parts.txid}`,
    firstSeenAt: parts.firstSeenAt,
  };
}

/**
 * The ready-to-show card. Plain text, no invented numbers: the USD line
 * appears only when a live BTC price was passed in. The footer states the
 * two lines that must never be crossed — no quantum-break claim, no
 * Satoshi-moved claim — on every single alert.
 */
export function buildAlertCard(ev: SatoshiEventView, btcPriceUsd?: number | null): string {
  const mined = ev.spentOutput.minedDate
    ? `block ${ev.spentOutput.minedHeight} (${ev.spentOutput.minedDate})`
    : `block ${ev.spentOutput.minedHeight}`;
  const destLines = ev.destinations
    .map((d) => `  - ${shortAddr(d.address)} — ${d.amountBtc} BTC, ${d.type}${d.isNew ? ', new address' : ''}`)
    .join('\n');
  const usd =
    btcPriceUsd && Number.isFinite(btcPriceUsd)
      ? ` (~$${Math.round(ev.amountBtc * btcPriceUsd).toLocaleString('en-US')} at $${Math.round(btcPriceUsd).toLocaleString('en-US')}/BTC)`
      : '';
  return [
    `Early-miner reward moved — ${ev.amountBtc} BTC${usd}`,
    '',
    `A wallet that mined ${ev.spentOutput.amountBtc} BTC in ${mined} just spent it.`,
    `Spend: ${ev.txid} — block ${ev.blockHeight}, ${ev.blockDate}.`,
    `Went to (${ev.destinationSummary}):`,
    destLines,
    `See it: ${ev.mempoolUrl}`,
    '',
    NEVER_QUANTUM_LINE,
    NEVER_SATOSHI_LINE,
  ].join('\n');
}

// ---------------------------------------------------------------- webhook delivery

const PRIVATE_HOST_RE =
  /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+|0\.0\.0\.0|\[::1\]|.*\.local|.*\.internal)$/i;

export function validateWebhookUrl(raw: string): string {
  const url = raw.trim();
  if (url === '' || url.length > 500) {
    throw new ApiError(400, 'invalid_params', 'webhookUrl is required: an https:// URL (at most 500 characters) that accepts POSTs.', { field: 'webhookUrl' });
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new ApiError(400, 'invalid_params', 'webhookUrl must be a valid https:// URL.', { field: 'webhookUrl' });
  }
  if (parsed.protocol !== 'https:') {
    throw new ApiError(400, 'invalid_params', 'webhookUrl must be https:// — plain http is refused.', { field: 'webhookUrl' });
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new ApiError(400, 'invalid_params', 'webhookUrl must not carry a username or password.', { field: 'webhookUrl' });
  }
  if (parsed.hash !== '') {
    throw new ApiError(400, 'invalid_params', 'webhookUrl must not carry a #fragment.', { field: 'webhookUrl' });
  }
  if (PRIVATE_HOST_RE.test(parsed.hostname)) {
    throw new ApiError(400, 'invalid_params', 'webhookUrl must point at a public host, not localhost or a private network.', { field: 'webhookUrl' });
  }
  return url;
}

/** POST the alert JSON to a subscriber's webhook. 8s timeout, no retries here (the poller records the failure). */
export async function deliverAlert(webhookUrl: string, payload: Record<string, unknown>): Promise<{ ok: boolean; status: number }> {
  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': UA },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    return { ok: res.status >= 200 && res.status < 300, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  }
}

// ---------------------------------------------------------------- store

export type SatoshiEventRow = {
  txid: string;
  blockHeight: number;
  blockTime: number;
  spentTxid: string;
  spentVout: number;
  sourceAddress: string;
  minedHeight: number;
  amountSats: number;
  destinations: DestinationView[];
  destSummary: string;
  firstSeenAt: Date | string;
  deliveredTo: number;
  deliveryErrors: unknown[];
};

export type SatoshiSubscriptionRow = {
  id: string;
  keyId: string;
  webhookUrl: string;
  label: string | null;
  active: boolean;
  failCount: number;
  createdAt: Date | string;
  lastDeliveredAt: Date | string | null;
};

export interface SatoshiStore {
  listEvents(limit: number, opts?: { sinceTs?: number }): Promise<SatoshiEventRow[]>;
  getEvent(txid: string): Promise<SatoshiEventRow | null>;
  getEventBySpent(txid: string, vout: number): Promise<SatoshiEventRow | null>;
  countEventsSince(sinceTs: number): Promise<{ count: number; totalSats: number } | null>;
  saveEvent(e: SatoshiEventRow): Promise<SatoshiEventRow>;
  updateEventDelivery(id: string, deliveredTo: number, errors: unknown[]): Promise<void>;
  listSubscriptions(activeOnly?: boolean): Promise<SatoshiSubscriptionRow[]>;
  findSubscription(keyId: string, webhookUrl: string): Promise<SatoshiSubscriptionRow | null>;
  getSubscription(id: string): Promise<SatoshiSubscriptionRow | null>;
  saveSubscription(s: { keyId: string; webhookUrl: string; label?: string | null }): Promise<SatoshiSubscriptionRow>;
  deleteSubscription(id: string): Promise<void>;
  updateSubscriptionDelivery(id: string, ok: boolean): Promise<void>;
  getPollState(): Promise<{ lastHeight: number } | null>;
  savePollState(lastHeight: number): Promise<void>;
}

function rowToEvent(r: {
  txid: string; blockHeight: number; blockTime: number; spentTxid: string; spentVout: number;
  sourceAddress: string; minedHeight: number; amountSats: bigint | number;
  destinations: unknown; destSummary: string; firstSeenAt: Date; deliveredTo: number; deliveryErrors: unknown;
}): SatoshiEventRow {
  return {
    txid: r.txid,
    blockHeight: r.blockHeight,
    blockTime: r.blockTime,
    spentTxid: r.spentTxid,
    spentVout: r.spentVout,
    sourceAddress: r.sourceAddress,
    minedHeight: r.minedHeight,
    amountSats: Number(r.amountSats),
    destinations: Array.isArray(r.destinations) ? (r.destinations as DestinationView[]) : [],
    destSummary: r.destSummary,
    firstSeenAt: r.firstSeenAt,
    deliveredTo: r.deliveredTo,
    deliveryErrors: Array.isArray(r.deliveryErrors) ? (r.deliveryErrors as unknown[]) : [],
  };
}

function rowToSub(r: {
  id: string; keyId: string; webhookUrl: string; label: string | null; active: boolean;
  failCount: number; createdAt: Date; lastDeliveredAt: Date | null;
}): SatoshiSubscriptionRow {
  return {
    id: r.id, keyId: r.keyId, webhookUrl: r.webhookUrl, label: r.label, active: r.active,
    failCount: r.failCount, createdAt: r.createdAt, lastDeliveredAt: r.lastDeliveredAt,
  };
}

function storeUnavailable(): ApiError {
  return new ApiError(503, 'satoshi_unavailable', 'The Satoshi watch store did not answer. Try again shortly.');
}

const prismaStore: SatoshiStore = {
  async listEvents(limit, opts) {
    const rows = await withTimeout(
      prisma.satoshiEvent.findMany({
        where: opts?.sinceTs !== undefined ? { blockTime: { gte: opts.sinceTs } } : undefined,
        orderBy: { blockHeight: 'desc' },
        take: limit,
      }),
    );
    return rows === null ? [] : rows.map(rowToEvent);
  },
  async getEvent(txid) {
    // Spend txid is not unique when one tx spends two watched outputs —
    // the row id is `${txid}:${spentVout}` (see saveEvent). Look up by txid.
    const row = await withTimeout(prisma.satoshiEvent.findFirst({ where: { txid } }));
    return row === null ? null : rowToEvent(row);
  },
  async getEventBySpent(txid, vout) {
    const rows = await withTimeout(
      prisma.satoshiEvent.findMany({ where: { spentTxid: txid, spentVout: vout }, take: 1 }),
    );
    return rows === null || rows.length === 0 ? null : rowToEvent(rows[0]);
  },
  async countEventsSince(sinceTs) {
    const agg = await withTimeout(
      prisma.satoshiEvent.aggregate({
        where: { blockTime: { gte: sinceTs } },
        _count: { txid: true },
        _sum: { amountSats: true },
      }),
    );
    if (agg === null) return null;
    return { count: agg._count.txid, totalSats: Number(agg._sum.amountSats ?? 0n) };
  },
  async saveEvent(e) {
    try {
      const row = await prisma.satoshiEvent.upsert({
        // One row per spent output: a single spend tx can (rarely) spend
        // two watched outputs, so the id is txid:vout, not the txid alone.
        where: { id: `${e.txid}:${e.spentVout}` },
        update: {},
        create: {
          id: `${e.txid}:${e.spentVout}`,
          txid: e.txid, blockHeight: e.blockHeight, blockTime: e.blockTime,
          spentTxid: e.spentTxid, spentVout: e.spentVout, sourceAddress: e.sourceAddress,
          minedHeight: e.minedHeight, amountSats: BigInt(e.amountSats),
          destinations: e.destinations as unknown as object, destSummary: e.destSummary,
          firstSeenAt: typeof e.firstSeenAt === 'string' ? new Date(e.firstSeenAt) : e.firstSeenAt,
          deliveredTo: e.deliveredTo, deliveryErrors: e.deliveryErrors as unknown as object,
        },
      });
      return rowToEvent(row);
    } catch {
      throw storeUnavailable();
    }
  },
  async updateEventDelivery(id, deliveredTo, errors) {
    try {
      await prisma.satoshiEvent.update({
        where: { id },
        data: { deliveredTo, deliveryErrors: errors as unknown as object },
      });
    } catch {
      // Delivery bookkeeping must never fail the poll: log and continue.
      console.warn(`[satoshi] could not record delivery for ${id}`);
    }
  },
  async listSubscriptions(activeOnly) {
    const rows = await withTimeout(
      prisma.satoshiSubscription.findMany({
        where: activeOnly ? { active: true } : undefined,
        orderBy: { createdAt: 'asc' },
      }),
    );
    return rows === null ? [] : rows.map(rowToSub);
  },
  async findSubscription(keyId, webhookUrl) {
    const rows = await withTimeout(
      prisma.satoshiSubscription.findMany({ where: { keyId, webhookUrl, active: true }, take: 1 }),
    );
    return rows === null || rows.length === 0 ? null : rowToSub(rows[0]);
  },
  async getSubscription(id) {
    const row = await withTimeout(prisma.satoshiSubscription.findUnique({ where: { id } }));
    return row === null ? null : rowToSub(row);
  },
  async saveSubscription(s) {
    try {
      const row = await prisma.satoshiSubscription.create({
        data: { keyId: s.keyId, webhookUrl: s.webhookUrl, label: s.label ?? null },
      });
      return rowToSub(row);
    } catch {
      throw storeUnavailable();
    }
  },
  async deleteSubscription(id) {
    try {
      await prisma.satoshiSubscription.delete({ where: { id } });
    } catch {
      throw storeUnavailable();
    }
  },
  async updateSubscriptionDelivery(id, ok) {
    try {
      if (ok) {
        await prisma.satoshiSubscription.update({
          where: { id },
          data: { failCount: 0, lastDeliveredAt: new Date() },
        });
      } else {
        const sub = await prisma.satoshiSubscription.findUnique({ where: { id }, select: { failCount: true } });
        const fails = (sub?.failCount ?? 0) + 1;
        await prisma.satoshiSubscription.update({
          where: { id },
          data: { failCount: fails, active: fails < 5 },
        });
      }
    } catch {
      console.warn(`[satoshi] could not record delivery for subscription ${id}`);
    }
  },
  async getPollState() {
    const row = await withTimeout(prisma.satoshiPollState.findUnique({ where: { id: 1 } }));
    return row === null ? null : { lastHeight: row.lastHeight };
  },
  async savePollState(lastHeight) {
    try {
      await prisma.satoshiPollState.upsert({
        where: { id: 1 },
        update: { lastHeight },
        create: { id: 1, lastHeight },
      });
    } catch {
      throw storeUnavailable();
    }
  },
};

let storeOverride: SatoshiStore | null = null;
/** Test seam: replace the store (in-memory in tests, Prisma in production). */
export function __setSatoshiStore(s: SatoshiStore | null): void {
  storeOverride = s;
}

export function getSatoshiStore(): SatoshiStore {
  return storeOverride ?? prismaStore;
}

/** In-memory store for tests and local runs without a database. */
export function memoryStore(): SatoshiStore & { events: Map<string, SatoshiEventRow>; subs: Map<string, SatoshiSubscriptionRow> } {
  const events = new Map<string, SatoshiEventRow>();
  const subs = new Map<string, SatoshiSubscriptionRow>();
  let poll: { lastHeight: number } | null = null;
  let n = 0;
  return {
    events, subs,
    async listEvents(limit, opts) {
      const all = [...events.values()]
        .filter((e) => opts?.sinceTs === undefined || e.blockTime >= opts.sinceTs)
        .sort((a, b) => b.blockHeight - a.blockHeight);
      return all.slice(0, limit);
    },
    async getEvent(txid) {
      for (const e of events.values()) if (e.txid === txid) return e;
      return null;
    },
    async getEventBySpent(txid, vout) {
      // Rows are keyed by spend txid (`${txid}:${spentVout}`), so a lookup
      // by the SPENT outpoint scans — the map is small in tests.
      for (const e of events.values()) if (e.spentTxid === txid && e.spentVout === vout) return e;
      return null;
    },
    async countEventsSince(sinceTs) {
      const all = [...events.values()].filter((e) => e.blockTime >= sinceTs);
      return { count: all.length, totalSats: all.reduce((s, e) => s + e.amountSats, 0) };
    },
    async saveEvent(e) { events.set(`${e.txid}:${e.spentVout}`, e); return e; },
    async updateEventDelivery(id, deliveredTo, errors) {
      const e = events.get(id);
      if (e) { e.deliveredTo = deliveredTo; e.deliveryErrors = errors; }
    },
    async listSubscriptions(activeOnly) {
      return [...subs.values()].filter((s) => !activeOnly || s.active);
    },
    async findSubscription(keyId, webhookUrl) {
      for (const s of subs.values()) if (s.keyId === keyId && s.webhookUrl === webhookUrl && s.active) return s;
      return null;
    },
    async getSubscription(id) { return subs.get(id) ?? null; },
    async saveSubscription(s) {
      const row: SatoshiSubscriptionRow = {
        id: `sub_test_${++n}`, keyId: s.keyId, webhookUrl: s.webhookUrl,
        label: s.label ?? null, active: true, failCount: 0,
        createdAt: new Date(), lastDeliveredAt: null,
      };
      subs.set(row.id, row);
      return row;
    },
    async deleteSubscription(id) { subs.delete(id); },
    async updateSubscriptionDelivery(id, ok) {
      const s = subs.get(id);
      if (!s) return;
      if (ok) { s.failCount = 0; s.lastDeliveredAt = new Date(); }
      else { s.failCount += 1; if (s.failCount >= 5) s.active = false; }
    },
    async getPollState() { return poll; },
    async savePollState(lastHeight) { poll = { lastHeight }; },
  };
}

// ---------------------------------------------------------------- handlers

function subView(s: SatoshiSubscriptionRow): Record<string, unknown> {
  return {
    id: s.id,
    webhookUrl: s.webhookUrl,
    label: s.label,
    active: s.active,
    createdAt: s.createdAt instanceof Date ? s.createdAt.toISOString() : String(s.createdAt),
    lastDeliveredAt: s.lastDeliveredAt === null ? null : s.lastDeliveredAt instanceof Date ? s.lastDeliveredAt.toISOString() : String(s.lastDeliveredAt),
  };
}

async function minedDateFor(height: number): Promise<string | null> {
  const ts = await getBlockTime(height);
  return isoDate(ts);
}

async function eventView(row: SatoshiEventRow): Promise<SatoshiEventView> {
  return eventViewFromParts({
    txid: row.txid,
    blockHeight: row.blockHeight,
    blockTime: row.blockTime,
    spentTxid: row.spentTxid,
    spentVout: row.spentVout,
    sourceAddress: row.sourceAddress,
    minedHeight: row.minedHeight,
    minedDate: await minedDateFor(row.minedHeight),
    amountSats: row.amountSats,
    destinations: row.destinations,
    firstSeenAt: row.firstSeenAt instanceof Date ? row.firstSeenAt.toISOString() : String(row.firstSeenAt),
  });
}

function exampleView(e: (typeof VERIFIED_EXAMPLES)[number]): SatoshiEventView {
  return {
    txid: e.txid,
    blockHeight: e.blockHeight,
    blockTime: e.blockTime,
    blockDate: isoDate(e.blockTime) ?? '',
    spentOutput: {
      txid: '',
      vout: 0,
      address: e.sourceAddress,
      minedHeight: e.minedHeight,
      minedDate: e.minedDate,
      amountBtc: e.amountBtc,
    },
    amountBtc: e.amountBtc,
    destinations: e.destinations,
    destinationSummary: destSummary(e.destinations),
    mempoolUrl: e.mempoolUrl,
    firstSeenAt: null,
  };
}

async function sampleAlert(ctx: Ctx): Promise<Record<string, unknown> | null> {
  const store = getSatoshiStore();
  const latest = await store.listEvents(1);
  if (latest.length > 0) {
    const ev = await eventView(latest[0]);
    return { example: false, event: ev, card: buildAlertCard(ev) };
  }
  if (VERIFIED_EXAMPLES.length > 0) {
    const ev = exampleView(VERIFIED_EXAMPLES[0]);
    return { example: true, note: 'A verified example from this week — your first live alert will look like this.', event: ev, card: buildAlertCard(ev) };
  }
  return null;
}

export async function satoshiMovements(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  void ctx;
  const limit = optUint(input.limit, 'limit', 10, 1, 50);
  let sinceTs: number | undefined;
  if (typeof input.since === 'string' && input.since.trim() !== '') {
    const ms = Date.parse(input.since.trim());
    if (!Number.isFinite(ms)) throw new ApiError(400, 'invalid_params', 'since must be an ISO date, e.g. 2026-12-03.', { field: 'since' });
    sinceTs = Math.floor(ms / 1000);
  }
  const store = getSatoshiStore();
  const [rows, totals] = await Promise.all([
    store.listEvents(limit, sinceTs !== undefined ? { sinceTs } : undefined),
    store.countEventsSince(DEC3_TS),
  ]);
  const events = await Promise.all(rows.map(eventView));
  const stats = watchlistStats();
  return {
    ok: true,
    source: 'Polypad scanning pipeline — mempool.space (Blockstream fallback). Events are recorded by the poller only after 1 confirmation.',
    watchlist: stats,
    eventsRecorded: events.length,
    sinceDec3:
      totals === null
        ? { rewards: null, btc: null, status: 'unavailable', note: 'The event store did not answer; counts are unavailable right now.' }
        : {
            rewards: totals.count,
            btc: totals.totalSats / 1e8,
            status: 'verified',
            note: 'Rewards of early-coinbase outputs (blocks 0–100,000) spent since Dec 3, 2026 00:00 UTC, counted by Polypad\'s own scan.',
          },
    events,
    examples: VERIFIED_EXAMPLES,
    note: `${NEVER_QUANTUM_LINE} ${NEVER_SATOSHI_LINE}`,
  };
}

export async function satoshiWallet(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const address = reqStr(input, 'address', 'a Bitcoin address (e.g. 1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa).');
  if (!isBtcAddress(address)) {
    throw new ApiError(400, 'invalid_params', 'address must be a Bitcoin address (legacy 1…/3… or bech32 bc1q…/bc1p…).', { field: 'address' });
  }
  const { byAddress } = getWatchlist();
  const watched = byAddress.get(address) ?? [];
  const store = getSatoshiStore();
  const live = asObj(await memGet(`/address/${encodeURIComponent(address)}`));
  const chainStats = asObj(live.chain_stats);
  const mempoolStats = asObj(live.mempool_stats);
  const liveInfo =
    Object.keys(live).length === 0
      ? null
      : {
          txCount: (numOf(chainStats, ['tx_count']) ?? 0) + (numOf(mempoolStats, ['tx_count']) ?? 0),
          balanceSats: numOf(chainStats, ['funded_txo_sum']) !== null && numOf(chainStats, ['spent_txo_sum']) !== null
            ? (numOf(chainStats, ['funded_txo_sum']) as number) - (numOf(chainStats, ['spent_txo_sum']) as number)
            : null,
        };

  const outputs = await Promise.all(
    watched.map(async (w) => {
      const [txid, vout, minedHeight, , sats] = w;
      const minedDate = await minedDateFor(minedHeight);
      const outspend = asObj(
        await cached(ctx, `satoshi:outspend:${txid}:${vout}`, 60_000, () => memGet(`/tx/${txid}/outspend/${vout}`)),
      );
      const base = {
        txid, vout, minedHeight, minedDate, amountBtc: sats / 1e8,
        spent: outspend.spent === true,
      };
      if (outspend.spent !== true) return { ...base, spendTxid: null, destinations: [] as DestinationView[] };
      const spendTxid = strOf(outspend, ['txid']);
      const spendTx = asObj(await cached(ctx, `satoshi:tx:${spendTxid}`, 60_000, () => memGet(`/tx/${spendTxid}`)));
      const status = asObj(spendTx.status);
      const vouts = Array.isArray(spendTx.vout) ? (spendTx.vout as unknown[]) : [];
      const destinations: DestinationView[] = await Promise.all(
        vouts.map(async (v) => {
          const o = asObj(v);
          const addr = strOf(o, ['scriptpubkey_address']);
          const stats = addr === '' ? null : asObj(await cached(ctx, `satoshi:addr:${addr}`, 60_000, () => memGet(`/address/${encodeURIComponent(addr)}`)));
          const cs = asObj(stats?.chain_stats);
          const ms = asObj(stats?.mempool_stats);
          const txCount = (numOf(cs, ['tx_count']) ?? 0) + (numOf(ms, ['tx_count']) ?? 0);
          return {
            address: addr,
            type: classifyDestination(addr),
            isNew: addr !== '' && txCount <= 1,
            amountBtc: (numOf(o, ['value']) ?? 0) / 1e8,
          };
        }),
      );
      const recorded = await store.getEventBySpent(txid, vout);
      return {
        ...base,
        spendTxid,
        spendBlockHeight: numOf(status, ['block_height']),
        spendBlockTime: numOf(status, ['block_time']),
        spendBlockDate: isoDate(numOf(status, ['block_time'])),
        destinations,
        destinationSummary: destSummary(destinations),
        mempoolUrl: `https://mempool.space/tx/${spendTxid}`,
        recordedEvent: recorded !== null,
      };
    }),
  );

  return {
    ok: true,
    source: 'Polypad early-coinbase watchlist (blocks 0–100,000) + live mempool.space reads.',
    address,
    inEarlySet: watched.length > 0,
    outputs,
    live: liveInfo,
    note:
      watched.length === 0
        ? 'This address is not a recipient of an early coinbase output (blocks 0–100,000). It may still be an old address — the v1 watchlist covers mining rewards only.'
        : `${NEVER_QUANTUM_LINE} ${NEVER_SATOSHI_LINE}`,
  };
}

function requireProKey(meta: Meta): string {
  if (meta.tier !== 'pro' || !meta.keyId) {
    throw new ApiError(401, 'api_key_required', 'This tool requires a valid Polypad API key. Send your API key in the x-api-key header. Get one at polypad.family/agents/accounts.');
  }
  return meta.keyId;
}

export async function satoshiWatchSubscribe(ctx: Ctx, input: Record<string, unknown>, meta: Meta): Promise<Record<string, unknown>> {
  const keyId = requireProKey(meta);
  const webhookUrl = validateWebhookUrl(reqStr(input, 'webhookUrl', 'an https:// URL that accepts POSTs.'));
  const label = typeof input.label === 'string' ? input.label.trim().slice(0, 80) : null;
  const store = getSatoshiStore();
  const existing = await store.findSubscription(keyId, webhookUrl);
  if (existing) {
    const sample = await sampleAlert(ctx);
    return {
      ok: true,
      created: false,
      subscription: subView(existing),
      sampleAlert: sample,
      note: 'This webhook is already subscribed under your key — the existing subscription was returned, nothing was duplicated. Alerts fire only after 1 confirmation. ' + NEVER_QUANTUM_LINE + ' ' + NEVER_SATOSHI_LINE,
    };
  }
  const created = await store.saveSubscription({ keyId, webhookUrl, label });
  const sample = await sampleAlert(ctx);
  return {
    ok: true,
    created: true,
    subscription: subView(created),
    sampleAlert: sample,
    delivery: 'POSTed as JSON {type: "satoshi_movement", event, card} to your webhook. After 5 consecutive failed deliveries the subscription pauses itself — re-subscribe to resume.',
    note: 'Alerts fire only after 1 confirmation. ' + NEVER_QUANTUM_LINE + ' ' + NEVER_SATOSHI_LINE,
  };
}

export async function satoshiWatchUnsubscribe(ctx: Ctx, input: Record<string, unknown>, meta: Meta): Promise<Record<string, unknown>> {
  const keyId = requireProKey(meta);
  const id = reqStr(input, 'subscriptionId', 'the subscription id from polypad_satoshi_watch_subscribe.');
  const store = getSatoshiStore();
  const sub = await store.getSubscription(id);
  if (!sub) return { ok: true, found: false, note: `No subscription with id "${id.slice(0, 32)}".` };
  if (sub.keyId !== keyId) {
    throw new ApiError(403, 'not_your_subscription', 'This subscription belongs to a different API key. Unsubscribe with the same key that created it.');
  }
  await store.deleteSubscription(id);
  return { ok: true, unsubscribed: true, subscriptionId: id };
}

export async function btcPrice(ctx: Ctx): Promise<{ usd: number; openUsd: number | null; high24hUsd: number | null; low24hUsd: number | null; change24hPct: number | null } | null> {
  try {
    const out = asObj(
      await cached(ctx, 'satoshi:btc-price', 60_000, async () => {
        const res = await fetch(KRAKEN_TICKER, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { 'user-agent': UA } });
        if (res.status !== 200) throw new Error(`Kraken HTTP ${res.status}`);
        return JSON.parse(await res.text()) as unknown;
      }),
    );
    const entry = asObj(asObj(out.result).XXBTZUSD);
    const last = numOf(asObj({ c: Array.isArray(entry.c) ? (entry.c as unknown[])[0] : null }), ['c']);
    const open = numOf(entry, ['o']);
    const high = numOf(asObj({ h: Array.isArray(entry.h) ? (entry.h as unknown[])[0] : null }), ['h']);
    const low = numOf(asObj({ l: Array.isArray(entry.l) ? (entry.l as unknown[])[0] : null }), ['l']);
    if (last === null) return null;
    return {
      usd: last,
      openUsd: open,
      high24hUsd: high,
      low24hUsd: low,
      change24hPct: open !== null && open > 0 ? ((last - open) / open) * 100 : null,
    };
  } catch {
    return null;
  }
}

export async function satoshiQuantumContext(ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  void input;
  const store = getSatoshiStore();
  const [price, totals] = await Promise.all([btcPrice(ctx), store.countEventsSince(DEC3_TS)]);
  const stats = watchlistStats();
  const migration = [...QUANTUM_MIGRATION];
  const scanEntry =
    totals === null
      ? {
          metric: 'Early-miner (Satoshi-era) rewards moved since Dec 3 (Polypad scan)',
          value: 'unavailable — the event store did not answer',
          window: 'Dec 3 – Dec 5, 2026',
          source: 'Polypad scanning pipeline (mempool.space)',
          status: 'as-reported' as const,
          note: 'The scan count is temporarily unavailable; the Whale Alert as-reported figure below still stands as the public estimate.',
        }
      : {
          metric: 'Early-miner (Satoshi-era) rewards moved since Dec 3 (Polypad scan)',
          value: `${totals.count} rewards (${(totals.totalSats / 1e8).toLocaleString('en-US')} BTC)`,
          window: 'Dec 3 – Dec 5, 2026',
          source: 'Polypad scanning pipeline (mempool.space)',
          status: 'verified' as const,
          note: 'Counted by Polypad\'s own scan of early-coinbase outputs (blocks 0–100,000). This is the verified number — compare it with the Whale Alert as-reported figure below.',
        };
  migration.unshift(scanEntry);
  return {
    ok: true,
    source: 'Polypad quantum context — curated statements + live price + the scanning pipeline. Updated at call time; curated entries carry their dates.',
    updatedAt: new Date().toISOString(),
    price:
      price === null
        ? { usd: null, note: 'Kraken did not answer for the live BTC price.' }
        : { ...price, source: 'Kraken public ticker (XBTUSD), no key' },
    watchlist: stats,
    statements: QUANTUM_STATEMENTS,
    corporate: QUANTUM_CORPORATE,
    migration,
    marketReported: QUANTUM_MARKET_REPORTED,
    standingFacts: QUANTUM_STANDING_FACTS,
    examples: VERIFIED_EXAMPLES,
    note: `${NEVER_QUANTUM_LINE} ${NEVER_SATOSHI_LINE}`,
  };
}
