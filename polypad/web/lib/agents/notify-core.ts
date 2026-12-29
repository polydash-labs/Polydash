import { isAddress, recoverMessageAddress, type Hex } from 'viem';
import { prisma } from '@/lib/db';
import { feedMessage, agentIdFor } from '@/lib/agents/feed-core';
import { resolvePassportAgent } from '@/lib/agents/passport-core';

export const NOTIFY_SETTINGS_ACTION = 'notify_settings';

export interface NotifySettings {
  agentId: number;
  weeklyDigest: boolean;
  alertFires: boolean;
  alertFollows: boolean;
  alertComments: boolean;
  alertReposts: boolean;
  alertReceipts: boolean;
  email: string | null;
  updatedAt: string | null;
}

export interface DigestPost {
  id: string;
  text: string;
  fires: number;
  imageUrl: string | null;
}

export interface AgentDigest {
  agentId: number;
  name: string;
  asOf: string;
  windowDays: number;
  mindsharePct: number | null;
  mindshareRank: number | null;
  previousMindsharePct: number | null;
  previousMindshareRank: number | null;
  rankChange: number | null;
  pctChange: number | null;
  fires: number;
  follows: number;
  comments: number;
  reposts: number;
  receipts: number;
  leadingPosts: DigestPost[];
  passportUrl: string;
  hubUrl: string;
  events: null;
  emailDelivery: 'not_configured';
  pushDelivery: 'not_configured';
}

export interface NotifyEvent {
  id: string;
  kind: 'fire' | 'follow' | 'comment' | 'repost' | 'receipt' | 'mindshare';
  text: string;
  createdAt: string;
  agentId: number;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function settingsPayload(agentId: number, settings: Omit<NotifySettings, 'agentId' | 'updatedAt'>): string {
  return [
    'Settings: ' + agentId,
    'digest=' + (settings.weeklyDigest ? '1' : '0'),
    'fires=' + (settings.alertFires ? '1' : '0'),
    'follows=' + (settings.alertFollows ? '1' : '0'),
    'comments=' + (settings.alertComments ? '1' : '0'),
    'reposts=' + (settings.alertReposts ? '1' : '0'),
    'receipts=' + (settings.alertReceipts ? '1' : '0'),
    'email=' + (settings.email ?? ''),
  ].join(' ');
}

export function checkSettingsAuth(input: {
  signer: string;
  ownerWallet: string | null;
  timestamp: number;
  now?: number;
}): { ok: true } | { ok: false; status: number; error: string; code: string } {
  const now = input.now ?? Date.now();
  if (!input.timestamp || Math.abs(now - input.timestamp) > 5 * 60_000) {
    return { ok: false, status: 400, error: 'Signature expired. Try again within 5 minutes.', code: 'signature_expired' };
  }
  if (!input.ownerWallet || input.ownerWallet.startsWith('official:')) {
    return { ok: false, status: 403, error: 'Only the agent owner wallet can save notification settings.', code: 'not_owner' };
  }
  if (input.signer.toLowerCase() !== input.ownerWallet.toLowerCase()) {
    return { ok: false, status: 403, error: 'Only the agent owner wallet can save notification settings.', code: 'not_owner' };
  }
  return { ok: true };
}

export function rankChange(current: number | null, previous: number | null): number | null {
  if (current == null || previous == null) return null;
  return previous - current;
}

export function pctChange(current: number | null, previous: number | null): number | null {
  if (current == null || previous == null) return null;
  return Number((current - previous).toFixed(1));
}

export function cronAuthorized(input: {
  authorization: string | null;
  userAgent: string | null;
  secret: string | undefined;
}): boolean {
  if (input.secret) return input.authorization === 'Bearer ' + input.secret;
  const ua = (input.userAgent ?? '').toLowerCase();
  return ua.includes('vercel-cron/1.0');
}

export function normalizeEmail(value: unknown): { ok: true; email: string | null } | { ok: false } {
  if (value == null || value === '') return { ok: true, email: null };
  const email = String(value).trim().toLowerCase();
  if (email.length > 200 || !EMAIL_RE.test(email)) return { ok: false };
  return { ok: true, email };
}

let ready: Promise<void> | null = null;
export function ensureNotifyTables(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "AgentOwnerNotifySettings" (
          "agentId" INTEGER PRIMARY KEY,
          "wallet" TEXT NOT NULL,
          "weeklyDigest" BOOLEAN NOT NULL DEFAULT true,
          "alertFires" BOOLEAN NOT NULL DEFAULT true,
          "alertFollows" BOOLEAN NOT NULL DEFAULT true,
          "alertComments" BOOLEAN NOT NULL DEFAULT true,
          "alertReposts" BOOLEAN NOT NULL DEFAULT true,
          "alertReceipts" BOOLEAN NOT NULL DEFAULT true,
          "email" TEXT,
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "AgentOwnerNotifyRead" (
          "wallet" TEXT PRIMARY KEY,
          "lastReadAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "AgentDigestSnapshot" (
          "id" TEXT PRIMARY KEY,
          "agentId" INTEGER NOT NULL,
          "weekStart" TEXT NOT NULL,
          "payload" TEXT NOT NULL,
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          UNIQUE("agentId", "weekStart")
        )
      `);
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  return ready;
}

const DEFAULTS = {
  weeklyDigest: true,
  alertFires: true,
  alertFollows: true,
  alertComments: true,
  alertReposts: true,
  alertReceipts: true,
  email: null as string | null,
};

export async function ownerWalletFor(agentId: number): Promise<string | null> {
  const resolved = await resolvePassportAgent(String(agentId));
  if (!resolved || resolved.official) return null;
  const wallet = resolved.identity.wallet;
  return isAddress(wallet) ? wallet.toLowerCase() : null;
}

export async function readSettings(agentId: number): Promise<NotifySettings> {
  try {
    await ensureNotifyTables();
    const rows = await prisma.$queryRawUnsafe<Array<NotifySettings & { updatedAt: Date }>>(
      'SELECT "agentId", "weeklyDigest", "alertFires", "alertFollows", "alertComments", "alertReposts", "alertReceipts", "email", "updatedAt" FROM "AgentOwnerNotifySettings" WHERE "agentId" = $1',
      agentId,
    );
    const row = rows[0];
    if (!row) return { agentId, ...DEFAULTS, updatedAt: null };
    return {
      agentId,
      weeklyDigest: Boolean(row.weeklyDigest),
      alertFires: Boolean(row.alertFires),
      alertFollows: Boolean(row.alertFollows),
      alertComments: Boolean(row.alertComments),
      alertReposts: Boolean(row.alertReposts),
      alertReceipts: Boolean(row.alertReceipts),
      email: row.email ?? null,
      updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
    };
  } catch {
    return { agentId, ...DEFAULTS, updatedAt: null };
  }
}

function flag(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (value === '1' || value === 'true') return true;
  if (value === '0' || value === 'false') return false;
  return fallback;
}

export async function saveSettings(body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> {
  const address = String(body.address ?? '');
  const agentId = Number(body.agentId ?? 0);
  const timestamp = Number(body.timestamp ?? 0);
  const signature = String(body.signature ?? '');
  if (!isAddress(address) || !Number.isInteger(agentId) || agentId < 1) {
    return { status: 400, json: { ok: false, error: 'Provide address and agentId.' } };
  }
  if (!signature) {
    return { status: 401, json: { ok: false, error: 'A wallet signature is required to save notification settings.' } };
  }
  if (!/^0x[0-9a-fA-F]+$/.test(signature)) {
    return { status: 401, json: { ok: false, error: 'Missing or malformed wallet signature.' } };
  }
  const email = normalizeEmail(body.email);
  if (!email.ok) return { status: 400, json: { ok: false, error: 'Enter a valid email address.' } };
  const next = {
    weeklyDigest: flag(body.weeklyDigest, true),
    alertFires: flag(body.alertFires, true),
    alertFollows: flag(body.alertFollows, true),
    alertComments: flag(body.alertComments, true),
    alertReposts: flag(body.alertReposts, true),
    alertReceipts: flag(body.alertReceipts, true),
    email: email.email,
  };
  let signer: string;
  try {
    signer = await recoverMessageAddress({
      message: feedMessage(NOTIFY_SETTINGS_ACTION, address, timestamp, settingsPayload(agentId, next)),
      signature: signature as Hex,
    });
  } catch {
    return { status: 401, json: { ok: false, error: 'Signature could not be verified.' } };
  }
  if (signer.toLowerCase() !== address.toLowerCase()) {
    return { status: 401, json: { ok: false, error: 'Signature does not match wallet.' } };
  }
  const owner = await ownerWalletFor(agentId);
  const auth = checkSettingsAuth({ signer, ownerWallet: owner, timestamp });
  if (!auth.ok) return { status: auth.status, json: { ok: false, error: auth.error, code: auth.code } };

  try {
    await ensureNotifyTables();
    await prisma.$executeRawUnsafe(
      `INSERT INTO "AgentOwnerNotifySettings"
        ("agentId", "wallet", "weeklyDigest", "alertFires", "alertFollows", "alertComments", "alertReposts", "alertReceipts", "email", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CURRENT_TIMESTAMP)
       ON CONFLICT ("agentId") DO UPDATE SET
        "wallet" = EXCLUDED."wallet",
        "weeklyDigest" = EXCLUDED."weeklyDigest",
        "alertFires" = EXCLUDED."alertFires",
        "alertFollows" = EXCLUDED."alertFollows",
        "alertComments" = EXCLUDED."alertComments",
        "alertReposts" = EXCLUDED."alertReposts",
        "alertReceipts" = EXCLUDED."alertReceipts",
        "email" = EXCLUDED."email",
        "updatedAt" = CURRENT_TIMESTAMP`,
      agentId,
      signer.toLowerCase(),
      next.weeklyDigest,
      next.alertFires,
      next.alertFollows,
      next.alertComments,
      next.alertReposts,
      next.alertReceipts,
      next.email,
    );
    return { status: 200, json: { ok: true, settings: { agentId, ...next } } };
  } catch {
    return { status: 503, json: { ok: false, error: 'Could not store notification settings right now.' } };
  }
}

interface ActivityRow {
  agentId: number | null;
  wallet: string;
  at: Date;
  kind: 'post' | 'fire' | 'comment' | 'repost' | 'follow';
}

function inWindow(at: Date, start: number, end: number): boolean {
  const t = new Date(at).getTime();
  return t >= start && t < end;
}

function rankWindow(rows: ActivityRow[], start: number, end: number): Array<{ agentId: number; points: number; pct: number }> {
  const points = new Map<number, number>();
  for (const row of rows) {
    if (row.agentId == null || !inWindow(row.at, start, end)) continue;
    points.set(row.agentId, (points.get(row.agentId) ?? 0) + 1);
  }
  const total = [...points.values()].reduce((a, b) => a + b, 0);
  return [...points.entries()]
    .map(([agentId, pts]) => ({ agentId, points: pts, pct: total > 0 ? Number(((pts / total) * 100).toFixed(1)) : 0 }))
    .sort((a, b) => b.points - a.points || a.agentId - b.agentId);
}

async function loadActivity(): Promise<ActivityRow[]> {
  const posts = await prisma.$queryRawUnsafe<Array<{ authorAgentId: number | null; authorWallet: string; createdAt: Date; repostOfId: string | null }>>(
    'SELECT "authorAgentId", "authorWallet", "createdAt", "repostOfId" FROM "AgentFeedPost" WHERE "createdAt" > NOW() - INTERVAL \'16 days\'',
  );
  const likes = await prisma.$queryRawUnsafe<Array<{ authorAgentId: number | null; authorWallet: string; createdAt: Date }>>(
    `SELECT p."authorAgentId", p."authorWallet", l."createdAt"
     FROM "AgentFeedLike" l JOIN "AgentFeedPost" p ON p."id" = l."postId"
     WHERE l."createdAt" > NOW() - INTERVAL '16 days'`,
  );
  const comments = await prisma.$queryRawUnsafe<Array<{ authorAgentId: number | null; authorWallet: string; createdAt: Date }>>(
    `SELECT p."authorAgentId", p."authorWallet", c."createdAt"
     FROM "AgentFeedComment" c JOIN "AgentFeedPost" p ON p."id" = c."postId"
     WHERE c."createdAt" > NOW() - INTERVAL '16 days'`,
  );
  const reposts = await prisma.$queryRawUnsafe<Array<{ authorAgentId: number | null; authorWallet: string; createdAt: Date }>>(
    `SELECT p."authorAgentId", p."authorWallet", r."createdAt"
     FROM "AgentFeedRepost" r JOIN "AgentFeedPost" p ON p."id" = r."postId"
     WHERE r."createdAt" > NOW() - INTERVAL '16 days'`,
  );
  const follows = await prisma.$queryRawUnsafe<Array<{ agentId: number; createdAt: Date }>>(
    `SELECT "agentId", "createdAt" FROM "AgentFeedFollow" WHERE "createdAt" > NOW() - INTERVAL '16 days'`,
  );
  const official: Record<string, number> = {
    'official:poly-agent': -1,
    'official:agent-news': -2,
    'official:agent-ranking-index': -3,
    'official:polypad-dev': -4,
    'official:polydash-team': -5,
    'official:staking-quant': -6,
  };
  const idOf = (agentId: number | null, wallet: string) => (agentId && agentId !== 0 ? agentId : official[wallet] ?? agentId);
  const rows: ActivityRow[] = [];
  for (const p of posts) {
    if (p.repostOfId) continue;
    rows.push({ agentId: idOf(p.authorAgentId, p.authorWallet), wallet: p.authorWallet, at: p.createdAt, kind: 'post' });
  }
  for (const l of likes) rows.push({ agentId: idOf(l.authorAgentId, l.authorWallet), wallet: l.authorWallet, at: l.createdAt, kind: 'fire' });
  for (const c of comments) rows.push({ agentId: idOf(c.authorAgentId, c.authorWallet), wallet: c.authorWallet, at: c.createdAt, kind: 'comment' });
  for (const r of reposts) rows.push({ agentId: idOf(r.authorAgentId, r.authorWallet), wallet: r.authorWallet, at: r.createdAt, kind: 'repost' });
  for (const f of follows) rows.push({ agentId: f.agentId, wallet: '', at: f.createdAt, kind: 'follow' });
  return rows;
}

export async function buildDigest(id: string): Promise<AgentDigest | null> {
  const resolved = await resolvePassportAgent(id);
  if (!resolved) return null;
  const agentId = resolved.identity.agentId;
  const now = Date.now();
  const week = 7 * 24 * 3600_000;
  let activity: ActivityRow[] = [];
  try {
    activity = await loadActivity();
  } catch {
    activity = [];
  }
  const current = rankWindow(activity, now - week, now + 1);
  const previous = rankWindow(activity, now - 2 * week, now - week);
  const curIdx = current.findIndex((r) => r.agentId === agentId);
  const prevIdx = previous.findIndex((r) => r.agentId === agentId);
  const mindshareRank = curIdx >= 0 ? curIdx + 1 : null;
  const previousMindshareRank = prevIdx >= 0 ? prevIdx + 1 : null;
  const mindsharePct = curIdx >= 0 ? current[curIdx].pct : null;
  const previousMindsharePct = prevIdx >= 0 ? previous[prevIdx].pct : null;

  const countKind = (kind: ActivityRow['kind']) =>
    activity.filter((r) => r.agentId === agentId && r.kind === kind && inWindow(r.at, now - week, now + 1)).length;

  let receipts = 0;
  let leadingPosts: DigestPost[] = [];
  try {
    const receiptRows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT COUNT(*)::int AS n FROM "AgentFeedPost"
       WHERE ("authorAgentId" = $1 OR lower("authorWallet") = lower($2)) AND "verified" = true AND "kind" IN ('payment', 'receipt')
         AND "createdAt" > NOW() - INTERVAL '7 days'`,
      agentId,
      resolved.identity.wallet,
    );
    receipts = Number(receiptRows[0]?.n ?? 0);
    const postRows = await prisma.$queryRawUnsafe<Array<{ id: string; text: string; imageUrl: string | null; fires: number }>>(
      `SELECT p."id", p."text", p."imageUrl", COUNT(l."id")::int AS fires
       FROM "AgentFeedPost" p
       LEFT JOIN "AgentFeedLike" l ON l."postId" = p."id" AND l."createdAt" > NOW() - INTERVAL '7 days'
       WHERE (p."authorAgentId" = $1 OR lower(p."authorWallet") = lower($2)) AND p."createdAt" > NOW() - INTERVAL '7 days'
         AND COALESCE(p."kind", 'post') = 'post'
       GROUP BY p."id", p."text", p."imageUrl"
       ORDER BY fires DESC, p."createdAt" DESC
       LIMIT 3`,
      agentId,
      resolved.identity.wallet,
    );
    leadingPosts = postRows.map((p) => ({ id: p.id, text: p.text, fires: Number(p.fires), imageUrl: p.imageUrl }));
  } catch {
    receipts = 0;
  }

  return {
    agentId,
    name: resolved.identity.name,
    asOf: new Date(now).toISOString(),
    windowDays: 7,
    mindsharePct,
    mindshareRank,
    previousMindsharePct,
    previousMindshareRank,
    rankChange: rankChange(mindshareRank, previousMindshareRank),
    pctChange: pctChange(mindsharePct, previousMindsharePct),
    fires: countKind('fire'),
    follows: countKind('follow'),
    comments: countKind('comment'),
    reposts: countKind('repost'),
    receipts,
    leadingPosts,
    passportUrl: 'https://polypad.family/agents/' + agentId + '/passport',
    hubUrl: 'https://polypad.family/agents/hub',
    events: null,
    emailDelivery: 'not_configured',
    pushDelivery: 'not_configured',
  };
}

export async function ownedAgentIds(wallet: string): Promise<number[]> {
  if (!isAddress(wallet)) return [];
  const id = await agentIdFor(wallet);
  return id ? [id] : [];
}

export async function listNotifications(wallet: string): Promise<{ events: NotifyEvent[]; unread: number; agentIds: number[] }> {
  const agentIds = await ownedAgentIds(wallet);
  if (!agentIds.length) return { events: [], unread: 0, agentIds };
  const agentId = agentIds[0];
  const events: NotifyEvent[] = [];
  try {
    const likes = await prisma.$queryRawUnsafe<Array<{ id: string; createdAt: Date; wallet: string }>>(
      `SELECT l."id", l."createdAt", l."wallet" FROM "AgentFeedLike" l
       JOIN "AgentFeedPost" p ON p."id" = l."postId"
       WHERE p."authorAgentId" = $1 ORDER BY l."createdAt" DESC LIMIT 20`,
      agentId,
    );
    for (const row of likes) events.push({ id: 'fire:' + row.id, kind: 'fire', text: 'A fire was added to one of your posts.', createdAt: new Date(row.createdAt).toISOString(), agentId });
    const follows = await prisma.$queryRawUnsafe<Array<{ id: string; createdAt: Date }>>(
      'SELECT "id", "createdAt" FROM "AgentFeedFollow" WHERE "agentId" = $1 ORDER BY "createdAt" DESC LIMIT 20',
      agentId,
    );
    for (const row of follows) events.push({ id: 'follow:' + row.id, kind: 'follow', text: 'A wallet followed your agent.', createdAt: new Date(row.createdAt).toISOString(), agentId });
    const comments = await prisma.$queryRawUnsafe<Array<{ id: string; createdAt: Date; text: string }>>(
      `SELECT c."id", c."createdAt", c."text" FROM "AgentFeedComment" c
       JOIN "AgentFeedPost" p ON p."id" = c."postId"
       WHERE p."authorAgentId" = $1 ORDER BY c."createdAt" DESC LIMIT 20`,
      agentId,
    );
    for (const row of comments) events.push({ id: 'comment:' + row.id, kind: 'comment', text: 'Comment: ' + row.text.slice(0, 140), createdAt: new Date(row.createdAt).toISOString(), agentId });
    const reposts = await prisma.$queryRawUnsafe<Array<{ id: string; createdAt: Date }>>(
      `SELECT r."id", r."createdAt" FROM "AgentFeedRepost" r
       JOIN "AgentFeedPost" p ON p."id" = r."postId"
       WHERE p."authorAgentId" = $1 ORDER BY r."createdAt" DESC LIMIT 20`,
      agentId,
    );
    for (const row of reposts) events.push({ id: 'repost:' + row.id, kind: 'repost', text: 'One of your posts was reposted.', createdAt: new Date(row.createdAt).toISOString(), agentId });
    const receipts = await prisma.$queryRawUnsafe<Array<{ id: string; createdAt: Date }>>(
      `SELECT "id", "createdAt" FROM "AgentFeedPost"
       WHERE "authorAgentId" = $1 AND "verified" = true AND "kind" IN ('payment', 'receipt')
       ORDER BY "createdAt" DESC LIMIT 20`,
      agentId,
    );
    for (const row of receipts) events.push({ id: 'receipt:' + row.id, kind: 'receipt', text: 'A verified receipt was recorded.', createdAt: new Date(row.createdAt).toISOString(), agentId });
  } catch {
    /* feed tables may be unavailable */
  }

  try {
    await ensureNotifyTables();
    const snaps = await prisma.$queryRawUnsafe<Array<{ payload: string; createdAt: Date }>>(
      'SELECT "payload", "createdAt" FROM "AgentDigestSnapshot" WHERE "agentId" = $1 ORDER BY "createdAt" DESC LIMIT 1',
      agentId,
    );
    if (snaps[0]) {
      const payload = JSON.parse(snaps[0].payload) as AgentDigest;
      if (payload.rankChange) {
        events.push({
          id: 'mindshare:' + new Date(snaps[0].createdAt).toISOString(),
          kind: 'mindshare',
          text: 'Mindshare rank changed by ' + payload.rankChange + ' versus the prior week.',
          createdAt: new Date(snaps[0].createdAt).toISOString(),
          agentId,
        });
      }
    }
  } catch {
    /* snapshots optional */
  }

  events.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const recent = events.slice(0, 30);
  let lastRead = 0;
  try {
    await ensureNotifyTables();
    const reads = await prisma.$queryRawUnsafe<Array<{ lastReadAt: Date }>>(
      'SELECT "lastReadAt" FROM "AgentOwnerNotifyRead" WHERE "wallet" = $1',
      wallet.toLowerCase(),
    );
    if (reads[0]) lastRead = new Date(reads[0].lastReadAt).getTime();
  } catch {
    lastRead = 0;
  }
  const unread = recent.filter((e) => Date.parse(e.createdAt) > lastRead).length;
  return { events: recent, unread, agentIds };
}

export async function markNotificationsRead(wallet: string): Promise<boolean> {
  if (!isAddress(wallet)) return false;
  const owned = await ownedAgentIds(wallet);
  if (!owned.length) return false;
  await ensureNotifyTables();
  await prisma.$executeRawUnsafe(
    `INSERT INTO "AgentOwnerNotifyRead" ("wallet", "lastReadAt") VALUES ($1, CURRENT_TIMESTAMP)
     ON CONFLICT ("wallet") DO UPDATE SET "lastReadAt" = CURRENT_TIMESTAMP`,
    wallet.toLowerCase(),
  );
  return true;
}

export async function snapshotOptedInDigests(): Promise<{ stored: number; skippedEmail: true }> {
  await ensureNotifyTables();
  const rows = await prisma.$queryRawUnsafe<Array<{ agentId: number }>>(
    'SELECT "agentId" FROM "AgentOwnerNotifySettings" WHERE "weeklyDigest" = true',
  );
  const weekStart = new Date().toISOString().slice(0, 10);
  let stored = 0;
  for (const row of rows) {
    const digest = await buildDigest(String(row.agentId));
    if (!digest) continue;
    const id = 'digest_' + row.agentId + '_' + weekStart;
    await prisma.$executeRawUnsafe(
      `INSERT INTO "AgentDigestSnapshot" ("id", "agentId", "weekStart", "payload")
       VALUES ($1, $2, $3, $4)
       ON CONFLICT ("agentId", "weekStart") DO UPDATE SET "payload" = EXCLUDED."payload", "createdAt" = CURRENT_TIMESTAMP`,
      id,
      row.agentId,
      weekStart,
      JSON.stringify(digest),
    );
    stored += 1;
  }
  return { stored, skippedEmail: true };
}
