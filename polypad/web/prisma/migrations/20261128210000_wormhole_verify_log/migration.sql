-- Wormhole verify audit log (Nov 28, 2026): one row per fresh /v1/verify
-- call (settle-path second opinion + polypad_verify_payment) and per
-- fail-open settle outcome. See the WormholeVerifyLog model in
-- prisma/schema.prisma and logWormholeVerify in lib/agents-api/v2/wormhole.ts.
-- NOTE: this DB has no _prisma_migrations table (schema was built with
-- db push / raw DDL), so this migration file is documentary — apply with
-- scripts/apply-neon-ddl.mjs (Neon serverless HTTPS driver), the supported
-- path from this VM because direct Postgres TLS is blocked by egress.
-- Do NOT run migrate against any shared/production database from here.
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
