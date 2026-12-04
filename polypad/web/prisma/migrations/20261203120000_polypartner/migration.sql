-- Polypartner program (Dec 3, 2026): Partner table — registered ERC-8021
-- ref (the Polypartner code, stamped `polypad,<code>`) linked to the API key
-- it was issued with, plus the public-directory listing fields. status is
-- pending until a human approves; only approved rows render in the public
-- directory — nothing auto-publishes. See the Partner model in
-- prisma/schema.prisma and lib/partners.ts.
-- NOTE: this DB has no _prisma_migrations table (schema was built with
-- db push / raw DDL), so this migration file is documentary — apply with
-- scripts/apply-neon-ddl.mjs polypartner (Neon serverless HTTPS driver), the
-- supported path from this VM because direct Postgres TLS is blocked by egress.
-- Do NOT run migrate against any shared/production database from here.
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
