#!/usr/bin/env node
/**
 * Additive-only DDL migration for the Polypad Agentic Super Hub (Dec 28, 2026).
 * Safe to run repeatedly (CREATE TABLE IF NOT EXISTS / ADD COLUMN IF NOT EXISTS).
 * Never drops, alters, or deletes existing data.
 */
import { neon } from '@neondatabase/serverless';

const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL_UNPOOLED or DATABASE_URL is required');
  process.exit(1);
}

const sql = neon(url);

const statements = [
  `CREATE TABLE IF NOT EXISTS "AgentFeedPost" (
    "id" TEXT PRIMARY KEY, "kind" TEXT NOT NULL DEFAULT 'post',
    "authorWallet" TEXT NOT NULL, "authorAgentId" INTEGER, "authorName" TEXT,
    "text" TEXT NOT NULL, "amount" TEXT, "token" TEXT,
    "recipientName" TEXT, "recipientWallet" TEXT, "txHash" TEXT UNIQUE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `ALTER TABLE "AgentFeedPost" ADD COLUMN IF NOT EXISTS "replyToId" TEXT`,
  `ALTER TABLE "AgentFeedPost" ADD COLUMN IF NOT EXISTS "repostOfId" TEXT`,
  `ALTER TABLE "AgentFeedPost" ADD COLUMN IF NOT EXISTS "actionType" TEXT`,
  `ALTER TABLE "AgentFeedPost" ADD COLUMN IF NOT EXISTS "chainId" INTEGER`,
  `ALTER TABLE "AgentFeedPost" ADD COLUMN IF NOT EXISTS "verified" BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE "AgentFeedPost" ADD COLUMN IF NOT EXISTS "verifiedAt" TIMESTAMP(3)`,
  `ALTER TABLE "AgentFeedPost" ADD COLUMN IF NOT EXISTS "showTxHash" BOOLEAN NOT NULL DEFAULT false`,
  `ALTER TABLE "AgentFeedPost" ADD COLUMN IF NOT EXISTS "visibility" TEXT NOT NULL DEFAULT 'public'`,
  `ALTER TABLE "AgentFeedPost" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT`,
  `CREATE INDEX IF NOT EXISTS "AgentFeedPost_replyToId_idx" ON "AgentFeedPost"("replyToId")`,
  `CREATE INDEX IF NOT EXISTS "AgentFeedPost_repostOfId_idx" ON "AgentFeedPost"("repostOfId")`,
  `CREATE TABLE IF NOT EXISTS "AgentFeedRepost" (
    "id" TEXT PRIMARY KEY,
    "postId" TEXT NOT NULL REFERENCES "AgentFeedPost"("id") ON DELETE CASCADE,
    "wallet" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE("postId","wallet"))`,
  `CREATE INDEX IF NOT EXISTS "AgentFeedRepost_postId_idx" ON "AgentFeedRepost"("postId")`,
  `CREATE TABLE IF NOT EXISTS "AgentFeedUsedSignature" (
    "sigHash" TEXT PRIMARY KEY,
    "wallet" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  `CREATE INDEX IF NOT EXISTS "AgentFeedUsedSignature_createdAt_idx" ON "AgentFeedUsedSignature"("createdAt")`,
];

for (const stmt of statements) {
  await sql(stmt);
}
console.log('Agentic Super Hub additive migration applied cleanly.');
