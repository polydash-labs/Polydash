// TEMPORARY backfill runner (delete after use): the Prisma store cannot run
// from this VM (raw Postgres TCP is intercepted; TLS handshake fails), so
// this run drives scanBlockRange with a neon() HTTPS-backed SatoshiStore.
// Same tables, same idempotency (getEventBySpent dedupe, id = txid:vout).
import { readFileSync } from 'node:fs';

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
  } catch { /* no .env.local */ }
}
loadEnvLocal();

import { neon } from '@neondatabase/serverless';
import type { SatoshiEventRow, SatoshiStore, SatoshiSubscriptionRow } from '../lib/agents-api/v2/satoshi';
const { __setSatoshiStore } = await import('../lib/agents-api/v2/satoshi');
const { scanBlockRange, tipHeight } = await import('../lib/agents-api/v2/satoshi-scan');
const { defaultCtx } = await import('../lib/agents-api/v2/core');

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL missing from .env.local');
const sql = neon(url);

type RawEvent = Record<string, unknown>;
function rowToEvent(r: RawEvent): SatoshiEventRow {
  return {
    txid: r.txid as string,
    blockHeight: r.blockHeight as number,
    blockTime: r.blockTime as number,
    spentTxid: r.spentTxid as string,
    spentVout: r.spentVout as number,
    sourceAddress: r.sourceAddress as string,
    minedHeight: r.minedHeight as number,
    amountSats: Number(r.amountSats),
    destinations: Array.isArray(r.destinations) ? (r.destinations as SatoshiEventRow['destinations']) : [],
    destSummary: r.destSummary as string,
    firstSeenAt: r.firstSeenAt as string,
    deliveredTo: (r.deliveredTo as number) ?? 0,
    deliveryErrors: Array.isArray(r.deliveryErrors) ? (r.deliveryErrors as unknown[]) : [],
  };
}
function rowToSub(r: RawEvent): SatoshiSubscriptionRow {
  return {
    id: r.id as string,
    keyId: r.keyId as string,
    webhookUrl: r.webhookUrl as string,
    label: (r.label as string | null) ?? null,
    active: r.active as boolean,
    failCount: r.failCount as number,
    createdAt: r.createdAt as string,
    lastDeliveredAt: (r.lastDeliveredAt as string | null) ?? null,
  };
}

const neonStore: SatoshiStore = {
  async listEvents(limit, opts) {
    const rows = opts?.sinceTs !== undefined
      ? await sql`SELECT * FROM "SatoshiEvent" WHERE "blockTime" >= ${opts.sinceTs} ORDER BY "blockHeight" DESC LIMIT ${limit}`
      : await sql`SELECT * FROM "SatoshiEvent" ORDER BY "blockHeight" DESC LIMIT ${limit}`;
    return (rows as RawEvent[]).map(rowToEvent);
  },
  async getEvent(txid) {
    const rows = await sql`SELECT * FROM "SatoshiEvent" WHERE txid = ${txid} LIMIT 1`;
    return (rows as RawEvent[]).length === 0 ? null : rowToEvent((rows as RawEvent[])[0]);
  },
  async getEventBySpent(txid, vout) {
    const rows = await sql`SELECT * FROM "SatoshiEvent" WHERE "spentTxid" = ${txid} AND "spentVout" = ${vout} LIMIT 1`;
    return (rows as RawEvent[]).length === 0 ? null : rowToEvent((rows as RawEvent[])[0]);
  },
  async countEventsSince(sinceTs) {
    const rows = await sql`SELECT COUNT(*)::int AS count, COALESCE(SUM("amountSats"), 0)::text AS total FROM "SatoshiEvent" WHERE "blockTime" >= ${sinceTs}`;
    const r = (rows as RawEvent[])[0];
    return { count: r.count as number, totalSats: Number(r.total) };
  },
  async saveEvent(e) {
    const id = `${e.txid}:${e.spentVout}`;
    const firstSeen = typeof e.firstSeenAt === 'string' ? e.firstSeenAt : (e.firstSeenAt as Date).toISOString();
    await sql`INSERT INTO "SatoshiEvent" (id, txid, "blockHeight", "blockTime", "spentTxid", "spentVout", "sourceAddress", "minedHeight", "amountSats", destinations, "destSummary", "firstSeenAt", "deliveredTo", "deliveryErrors")
      VALUES (${id}, ${e.txid}, ${e.blockHeight}, ${e.blockTime}, ${e.spentTxid}, ${e.spentVout}, ${e.sourceAddress}, ${e.minedHeight}, ${String(e.amountSats)}, ${JSON.stringify(e.destinations)}::jsonb, ${e.destSummary}, ${firstSeen}, ${e.deliveredTo}, ${JSON.stringify(e.deliveryErrors)}::jsonb)
      ON CONFLICT (id) DO NOTHING`;
    const got = await this.getEventBySpent(e.spentTxid, e.spentVout);
    if (!got) throw new Error(`saveEvent: row ${id} not found after insert`);
    return got;
  },
  async updateEventDelivery(id, deliveredTo, errors) {
    try {
      await sql`UPDATE "SatoshiEvent" SET "deliveredTo" = ${deliveredTo}, "deliveryErrors" = ${JSON.stringify(errors)}::jsonb WHERE id = ${id}`;
    } catch {
      console.warn(`[backfill] could not record delivery for ${id}`);
    }
  },
  async listSubscriptions(activeOnly) {
    const rows = activeOnly
      ? await sql`SELECT * FROM "SatoshiSubscription" WHERE active = true ORDER BY "createdAt" ASC`
      : await sql`SELECT * FROM "SatoshiSubscription" ORDER BY "createdAt" ASC`;
    return (rows as RawEvent[]).map(rowToSub);
  },
  async findSubscription(keyId, webhookUrl) {
    const rows = await sql`SELECT * FROM "SatoshiSubscription" WHERE "keyId" = ${keyId} AND "webhookUrl" = ${webhookUrl} AND active = true LIMIT 1`;
    return (rows as RawEvent[]).length === 0 ? null : rowToSub((rows as RawEvent[])[0]);
  },
  async getSubscription(id) {
    const rows = await sql`SELECT * FROM "SatoshiSubscription" WHERE id = ${id} LIMIT 1`;
    return (rows as RawEvent[]).length === 0 ? null : rowToSub((rows as RawEvent[])[0]);
  },
  async saveSubscription(s) {
    const rows = await sql`INSERT INTO "SatoshiSubscription" ("keyId", "webhookUrl", label) VALUES (${s.keyId}, ${s.webhookUrl}, ${s.label ?? null}) RETURNING *`;
    return rowToSub((rows as RawEvent[])[0]);
  },
  async deleteSubscription(id) {
    await sql`DELETE FROM "SatoshiSubscription" WHERE id = ${id}`;
  },
  async updateSubscriptionDelivery(id, ok) {
    if (ok) {
      await sql`UPDATE "SatoshiSubscription" SET "failCount" = 0, "lastDeliveredAt" = now() WHERE id = ${id}`;
    } else {
      const rows = await sql`SELECT "failCount" FROM "SatoshiSubscription" WHERE id = ${id}`;
      const fails = (((rows as RawEvent[])[0]?.failCount as number) ?? 0) + 1;
      await sql`UPDATE "SatoshiSubscription" SET "failCount" = ${fails}, active = ${fails < 5} WHERE id = ${id}`;
    }
  },
  async getPollState() {
    const rows = await sql`SELECT * FROM "SatoshiPollState" WHERE id = 1`;
    return (rows as RawEvent[]).length === 0 ? null : { lastHeight: (rows as RawEvent[])[0].lastHeight as number };
  },
  async savePollState(lastHeight) {
    await sql`INSERT INTO "SatoshiPollState" (id, "lastHeight") VALUES (1, ${lastHeight}) ON CONFLICT (id) DO UPDATE SET "lastHeight" = ${lastHeight}`;
  },
};

__setSatoshiStore(neonStore);
const tip = await tipHeight();
const fromHeight = 978542; // Dec 3, 2026 00:00 UTC (computed by scan-satoshi-movements.ts)
console.log(`backfill: scanning blocks ${fromHeight}..${tip} (${tip - fromHeight + 1} blocks)`);
const out = await scanBlockRange(neonStore, defaultCtx(), fromHeight, tip);
console.log('BACKFILL RESULT:', JSON.stringify(out));
