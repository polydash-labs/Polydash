// Creates the Satoshi-wallet watch tables used by the Satoshi MCP tools
// (lib/agents-api/v2/satoshi.ts) and the poller
// (lib/agents-api/v2/satoshi-scan.ts + app/api/cron/satoshi-poll):
// one row per spent early-coinbase output (SatoshiEvent), one row per
// (API key, webhook URL) subscription (SatoshiSubscription), and the
// single-row poller state (SatoshiPollState).
// Run: node scripts/migrate-satoshi-tables.mjs
import { neon } from '@neondatabase/serverless';
import { readFileSync } from 'node:fs';

const env = readFileSync(new URL('../.env.local', import.meta.url), 'utf8');
let url = env.split('\n').find((l) => l.startsWith('DATABASE_URL='))?.slice('DATABASE_URL='.length).trim();
// .env.local wraps the value in double quotes — strip them (and single
// quotes) or neon() rejects the string as an invalid URL.
if (url !== undefined && url.length >= 2 && ((url.startsWith('"') && url.endsWith('"')) || (url.startsWith("'") && url.endsWith("'")))) {
  url = url.slice(1, -1);
}
if (!url) throw new Error('DATABASE_URL missing from .env.local');
const sql = neon(url);

await sql`
  CREATE TABLE IF NOT EXISTS "SatoshiEvent" (
    "id" text PRIMARY KEY,
    "txid" text NOT NULL,
    "blockHeight" integer NOT NULL,
    "blockTime" integer NOT NULL,
    "spentTxid" text NOT NULL,
    "spentVout" integer NOT NULL,
    "sourceAddress" text NOT NULL,
    "minedHeight" integer NOT NULL,
    "amountSats" bigint NOT NULL,
    "destinations" jsonb NOT NULL DEFAULT '[]'::jsonb,
    "destSummary" text NOT NULL DEFAULT 'other',
    "firstSeenAt" timestamptz NOT NULL DEFAULT now(),
    "deliveredTo" integer NOT NULL DEFAULT 0,
    "deliveryErrors" jsonb NOT NULL DEFAULT '[]'::jsonb
  )
`;
await sql`CREATE INDEX IF NOT EXISTS "SatoshiEvent_txid_idx" ON "SatoshiEvent" ("txid")`;
await sql`CREATE INDEX IF NOT EXISTS "SatoshiEvent_blockHeight_idx" ON "SatoshiEvent" ("blockHeight")`;
await sql`CREATE INDEX IF NOT EXISTS "SatoshiEvent_minedHeight_idx" ON "SatoshiEvent" ("minedHeight")`;
await sql`CREATE INDEX IF NOT EXISTS "SatoshiEvent_spentTxid_idx" ON "SatoshiEvent" ("spentTxid")`;

await sql`
  CREATE TABLE IF NOT EXISTS "SatoshiSubscription" (
    "id" text PRIMARY KEY,
    "keyId" text NOT NULL,
    "webhookUrl" text NOT NULL,
    "label" text,
    "active" boolean NOT NULL DEFAULT true,
    "failCount" integer NOT NULL DEFAULT 0,
    "createdAt" timestamptz NOT NULL DEFAULT now(),
    "lastDeliveredAt" timestamptz
  )
`;
await sql`CREATE INDEX IF NOT EXISTS "SatoshiSubscription_keyId_idx" ON "SatoshiSubscription" ("keyId")`;
await sql`CREATE INDEX IF NOT EXISTS "SatoshiSubscription_active_idx" ON "SatoshiSubscription" ("active")`;

await sql`
  CREATE TABLE IF NOT EXISTS "SatoshiPollState" (
    "id" integer PRIMARY KEY,
    "lastHeight" integer NOT NULL,
    "updatedAt" timestamptz NOT NULL DEFAULT now()
  )
`;

console.log('Satoshi tables ready');
