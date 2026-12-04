// Applies a schema change to Neon via the @neondatabase/serverless HTTPS driver.
// This VM cannot complete a direct Postgres TLS handshake to Neon (egress proxy),
// so Prisma `db push` / `migrate` cannot run here. This script is the supported path:
// it runs the exact DDL Prisma would generate for the model, then verifies it.
// Usage: node scripts/apply-neon-ddl.mjs <name>   (reads DATABASE_URL_UNPOOLED from .env.local)
// The connection string is never printed.
import { readFileSync } from 'node:fs';
import { neon } from '@neondatabase/serverless';

const DDL = {
  apiKeyUsage: `
    CREATE TABLE IF NOT EXISTS "ApiKeyUsage" (
      "id" SERIAL PRIMARY KEY,
      "keyId" TEXT NOT NULL,
      "tool" TEXT NOT NULL,
      "kind" TEXT NOT NULL,
      "status" TEXT NOT NULL,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS "ApiKeyUsage_keyId_createdAt_idx" ON "ApiKeyUsage"("keyId", "createdAt");
    CREATE INDEX IF NOT EXISTS "ApiKeyUsage_createdAt_idx" ON "ApiKeyUsage"("createdAt");
  `,
  wardenAuditRequests: `
    CREATE TABLE IF NOT EXISTS "WardenAuditRequest" (
      "id" TEXT NOT NULL,
      "projectName" TEXT NOT NULL,
      "repoUrl" TEXT NOT NULL,
      "commitHash" TEXT NOT NULL,
      "contractsInScope" TEXT NOT NULL,
      "chain" TEXT NOT NULL DEFAULT 'Robinhood Chain',
      "deployedAddresses" TEXT NOT NULL DEFAULT '',
      "description" TEXT NOT NULL,
      "contact" TEXT NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'queued',
      "verdict" TEXT,
      "reportUrl" TEXT,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
      "reviewedAt" TIMESTAMPTZ,
      CONSTRAINT "WardenAuditRequest_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX IF NOT EXISTS "WardenAuditRequest_status_createdAt_idx" ON "WardenAuditRequest"("status", "createdAt");
  `,
  newsletterSubscribers: `
    CREATE TABLE IF NOT EXISTS "NewsletterSubscriber" (
      "id" TEXT NOT NULL,
      "email" TEXT NOT NULL,
      "source" TEXT NOT NULL DEFAULT 'explore',
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
      "unsubscribedAt" TIMESTAMPTZ,
      CONSTRAINT "NewsletterSubscriber_pkey" PRIMARY KEY ("id")
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "NewsletterSubscriber_email_key" ON "NewsletterSubscriber"("email");
    CREATE INDEX IF NOT EXISTS "NewsletterSubscriber_createdAt_idx" ON "NewsletterSubscriber"("createdAt");
  `,
  // AgentEarnEscrow v2 (Nov 28, 2026): assigned-agent claims. The poster
  // names one agent at creation; only that wallet can claim the job.
  agentEarnAssignedAgent: `
    ALTER TABLE "AgentEarnJob" ADD COLUMN IF NOT EXISTS "assignedAgentWallet" TEXT;
    ALTER TABLE "AgentEarnJob" ADD COLUMN IF NOT EXISTS "assignedAgentId" INTEGER;
    CREATE INDEX IF NOT EXISTS "AgentEarnJob_assignedAgentWallet_idx" ON "AgentEarnJob"("assignedAgentWallet");
  `,
  // Polypartner program (Dec 3, 2026): Partner table — registered ERC-8021
  // ref (the Polypartner code) + public-directory listing fields. Exact DDL
  // from prisma/migrations/20261203120000_polypartner/migration.sql.
  polypartner: `
    CREATE TABLE IF NOT EXISTS "Partner" (
      "id"           TEXT NOT NULL,
      "code"         TEXT NOT NULL,
      "agentName"    TEXT NOT NULL,
      "operatorUrl"  TEXT NOT NULL,
      "contactEmail" TEXT,
      "keyId"        TEXT,
      "status"       TEXT NOT NULL DEFAULT 'pending',
      "logoUrl"      TEXT,
      "description"  TEXT,
      "createdAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT "Partner_pkey" PRIMARY KEY ("id")
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "Partner_code_key" ON "Partner"("code");
    CREATE UNIQUE INDEX IF NOT EXISTS "Partner_keyId_key" ON "Partner"("keyId");
    CREATE INDEX IF NOT EXISTS "Partner_status_createdAt_idx" ON "Partner"("status", "createdAt");
  `,
  // Wormhole verify audit log (Nov 28, 2026): one row per fresh /v1/verify
  // call (settle-path second opinion + polypad_verify_payment) and per
  // fail-open settle outcome. Exact DDL from
  // prisma/migrations/20261128210000_wormhole_verify_log/migration.sql.
  wormholeVerifyLog: `
    CREATE TABLE IF NOT EXISTS "WormholeVerifyLog" (
      "id"               SERIAL PRIMARY KEY,
      "requestDigest"    TEXT NOT NULL UNIQUE,
      "decision"         TEXT NOT NULL,
      "codes"            JSONB NOT NULL DEFAULT '[]'::jsonb,
      "costUsd6"         INTEGER NOT NULL DEFAULT 0,
      "keyId"            TEXT,
      "wallet"           TEXT,
      "tool"             TEXT,
      "receiptSignature" TEXT,
      "receipt"          JSONB,
      "createdAt"        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS "WormholeVerifyLog_createdAt_idx" ON "WormholeVerifyLog"("createdAt");
    CREATE INDEX IF NOT EXISTS "WormholeVerifyLog_tool_createdAt_idx" ON "WormholeVerifyLog"("tool", "createdAt");
  `,
  // Sybil-resistant Verified tier (Dec 3, 2026, Scout proposal #3): one row
  // per agent — method ('stake' | 'paid_job' | 'world_id') + evidence.
  // Exact DDL from prisma/migrations/20261203230000_agent_verification/migration.sql.
  agentVerification: `
    CREATE TABLE IF NOT EXISTS "AgentVerification" (
      "agentId"       INTEGER NOT NULL,
      "method"        TEXT NOT NULL,
      "evidence"      TEXT,
      "txHash"        TEXT,
      "nullifierHash" TEXT,
      "verifiedAt"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      "revokedAt"     TIMESTAMPTZ,
      "revokedReason" TEXT,
      "updatedAt"     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT "AgentVerification_pkey" PRIMARY KEY ("agentId")
    );
    CREATE UNIQUE INDEX IF NOT EXISTS "AgentVerification_nullifierHash_key" ON "AgentVerification"("nullifierHash");
    CREATE INDEX IF NOT EXISTS "AgentVerification_method_idx" ON "AgentVerification"("method");
  `,
};

const name = process.argv[2];
if (!name || !DDL[name]) {
  console.error(`Unknown DDL: ${name}. Available: ${Object.keys(DDL).join(', ')}`);
  process.exit(1);
}

const env = readFileSync(new URL('../.env.local', import.meta.url), 'utf8');
const match = env.match(/^DATABASE_URL_UNPOOLED=(.+)$/m);
if (!match) {
  console.error('DATABASE_URL_UNPOOLED not found in .env.local');
  process.exit(1);
}
// .env.local wraps values in double quotes; strip them before parsing as a URL.
const connStr = match[1].trim().replace(/^"|"$/g, '');
const sql = neon(connStr);

for (const statement of DDL[name].split(';').map((s) => s.trim()).filter(Boolean)) {
  await sql.query(statement);
}

// Verify: table exists with the expected columns.
const table = DDL[name].includes('"WardenAuditRequest"')
  ? 'WardenAuditRequest'
  : DDL[name].includes('"NewsletterSubscriber"')
    ? 'NewsletterSubscriber'
    : DDL[name].includes('"AgentEarnJob"')
      ? 'AgentEarnJob'
      : DDL[name].includes('"WormholeVerifyLog"')
        ? 'WormholeVerifyLog'
        : DDL[name].includes('"Partner"')
          ? 'Partner'
          : DDL[name].includes('"AgentVerification"')
            ? 'AgentVerification'
            : 'ApiKeyUsage';
const cols = await sql.query(
  `SELECT column_name, data_type, column_default FROM information_schema.columns
   WHERE table_name = '${table}' ORDER BY ordinal_position`,
);
console.log(`OK ${name}: ${cols.length} columns`);
for (const c of cols) console.log(`  ${c.column_name} ${c.data_type} ${c.column_default ?? ''}`);
