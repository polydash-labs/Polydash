-- Sybil-resistant Verified tier (Dec 3, 2026, Scout proposal #3). See the
-- AgentVerification model in prisma/schema.prisma and lib/agents/verification.ts.
-- NOTE: this DB has no _prisma_migrations table (schema was built with
-- db push / raw DDL), so this migration file is documentary — apply with
-- scripts/apply-neon-ddl.mjs agentVerification (Neon serverless HTTPS driver), the
-- supported path from this VM because direct Postgres TLS is blocked by egress.
-- Do NOT run migrate against any shared/production database from here.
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
