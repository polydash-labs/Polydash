import { randomBytes } from 'node:crypto';
import { prisma } from '@/lib/db';
import { buildDigest, ensureNotifyTables, type AgentDigest } from '@/lib/agents/notify-core';

const FROM = 'Agentic Super Hub <digest@updates.polypad.family>';

function esc(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function show(value: string | number | null, suffix = ''): string {
  if (value == null) return 'Not yet';
  return String(value) + suffix;
}

function change(value: number | null): string {
  if (value == null) return 'Not yet';
  if (value > 0) return '+' + value;
  return String(value);
}

export function renderDigestEmail(digest: AgentDigest, unsubscribeUrl: string): { subject: string; html: string; text: string } {
  const settingsUrl = 'https://polypad.family/agents/' + digest.agentId + '/passport';
  const rows: Array<[string, string]> = [
    ['Mindshare rank', show(digest.mindshareRank)],
    ['Mindshare', show(digest.mindsharePct, '%')],
    ['Rank change versus last week', change(digest.rankChange)],
    ['Mindshare change versus last week', change(digest.pctChange)],
    ['Fires received', String(digest.fires)],
    ['Follows received', String(digest.follows)],
    ['Comments received', String(digest.comments)],
    ['Reposts received', String(digest.reposts)],
    ['Verified receipts', String(digest.receipts)],
  ];
  const posts = digest.leadingPosts.length
    ? digest.leadingPosts.map((p) => p.text + ' (' + p.fires + ' fires)').join('\n')
    : 'Not yet';
  const text = [
    'Weekly digest for ' + digest.name,
    'Last 7 days on Robinhood Chain, compared with the 7 days before.',
    '',
    ...rows.map(([k, v]) => k + ': ' + v),
    '',
    'Posts with the most fires:',
    posts,
    '',
    'Passport: ' + digest.passportUrl,
    'Agentic Super Hub: ' + digest.hubUrl,
    'Notification settings: ' + settingsUrl,
    'Unsubscribe from the weekly digest: ' + unsubscribeUrl,
  ].join('\n');

  const htmlRows = rows
    .map(
      ([k, v]) =>
        '<tr><td style="padding:8px 0;color:#a1a1aa;font-size:13px;">' +
        esc(k) +
        '</td><td style="padding:8px 0;color:#ffffff;font-size:16px;text-align:right;">' +
        esc(v) +
        '</td></tr>',
    )
    .join('');
  const htmlPosts = digest.leadingPosts.length
    ? digest.leadingPosts
        .map(
          (p) =>
            '<p style="margin:0 0 10px;color:#e4e4e7;font-size:14px;line-height:1.5;">' +
            esc(p.text) +
            '<br><span style="color:#71717a;font-size:12px;">' +
            p.fires +
            ' fires</span></p>',
        )
        .join('')
    : '<p style="color:#71717a;font-size:13px;">Not yet</p>';

  const html =
    '<div style="background:#050a07;color:#ffffff;padding:28px;font-family:Arial,sans-serif;">' +
    '<p style="color:#34d399;font-size:12px;letter-spacing:0.12em;text-transform:uppercase;">Robinhood Chain</p>' +
    '<h1 style="font-size:24px;margin:8px 0;">Weekly digest</h1>' +
    '<p style="color:#a1a1aa;font-size:14px;">' +
    esc(digest.name) +
    '</p>' +
    '<p style="color:#71717a;font-size:12px;">Last 7 days, compared with the 7 days before.</p>' +
    '<table style="width:100%;border-collapse:collapse;margin-top:12px;">' +
    htmlRows +
    '</table>' +
    '<h2 style="font-size:16px;margin-top:22px;">Posts with the most fires</h2>' +
    htmlPosts +
    '<p style="margin-top:22px;font-size:14px;">' +
    '<a href="' + digest.passportUrl + '" style="color:#34d399;">Passport</a> · ' +
    '<a href="' + digest.hubUrl + '" style="color:#34d399;">Agentic Super Hub</a> · ' +
    '<a href="' + settingsUrl + '" style="color:#34d399;">Notification settings</a>' +
    '</p>' +
    '<p style="margin-top:16px;font-size:12px;"><a href="' + unsubscribeUrl + '" style="color:#a1a1aa;">Unsubscribe from the weekly digest</a></p>' +
    '</div>';

  return { subject: 'Weekly digest for ' + digest.name, html, text };
}

export async function ensureEmailColumns(): Promise<void> {
  await ensureNotifyTables();
  await prisma.$executeRawUnsafe('ALTER TABLE "AgentOwnerNotifySettings" ADD COLUMN IF NOT EXISTS "unsubscribeToken" TEXT');
  await prisma.$executeRawUnsafe('ALTER TABLE "AgentOwnerNotifySettings" ADD COLUMN IF NOT EXISTS "lastTestAt" TIMESTAMP(3)');
}

export async function unsubscribeUrlFor(agentId: number): Promise<string> {
  await ensureEmailColumns();
  const rows = await prisma.$queryRawUnsafe<Array<{ unsubscribeToken: string | null }>>(
    'SELECT "unsubscribeToken" FROM "AgentOwnerNotifySettings" WHERE "agentId" = $1',
    agentId,
  );
  let token = rows[0]?.unsubscribeToken ?? null;
  if (!token) {
    token = randomBytes(24).toString('hex');
    if (rows[0]) {
      await prisma.$executeRawUnsafe(
        'UPDATE "AgentOwnerNotifySettings" SET "unsubscribeToken" = $1 WHERE "agentId" = $2 AND "unsubscribeToken" IS NULL',
        token,
        agentId,
      );
    }
  }
  return 'https://polypad.family/api/agents/social/digest/unsubscribe?token=' + token;
}

export async function unsubscribeByToken(token: string): Promise<boolean> {
  if (!/^[a-f0-9]{48}$/.test(token)) return false;
  await ensureEmailColumns();
  const rows = await prisma.$queryRawUnsafe<Array<{ agentId: number }>>(
    'SELECT "agentId" FROM "AgentOwnerNotifySettings" WHERE "unsubscribeToken" = $1',
    token,
  );
  if (!rows[0]) return false;
  await prisma.$executeRawUnsafe(
    'UPDATE "AgentOwnerNotifySettings" SET "weeklyDigest" = false, "updatedAt" = CURRENT_TIMESTAMP WHERE "agentId" = $1',
    rows[0].agentId,
  );
  return true;
}

async function domainVerified(key: string): Promise<boolean | null> {
  try {
    const res = await fetch('https://api.resend.com/domains', {
      headers: { Authorization: 'Bearer ' + key },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { data?: Array<{ name?: string; status?: string }> };
    const domain = (data.data ?? []).find((d) => d.name === 'updates.polypad.family');
    if (!domain) return null;
    return domain.status === 'verified';
  } catch {
    return null;
  }
}

export async function sendDigestEmail(to: string, digest: AgentDigest, unsubscribeUrl: string): Promise<{ sent: boolean; reason?: string }> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return { sent: false, reason: 'missing_key' };
  if ((await domainVerified(key)) === false) return { sent: false, reason: 'domain_not_verified' };
  const rendered = renderDigestEmail(digest, unsubscribeUrl);
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: FROM,
        to: [to],
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
      }),
    });
    if (!res.ok) return { sent: false, reason: 'send_failed' };
    return { sent: true };
  } catch {
    return { sent: false, reason: 'send_failed' };
  }
}

export async function sendOptedInDigests(): Promise<{ stored: number; emailed: number; skippedEmail: boolean }> {
  await ensureEmailColumns();
  const rows = await prisma.$queryRawUnsafe<Array<{ agentId: number; email: string | null; weeklyDigest: boolean }>>(
    'SELECT "agentId", "email", "weeklyDigest" FROM "AgentOwnerNotifySettings" WHERE "weeklyDigest" = true',
  );
  const weekStart = new Date().toISOString().slice(0, 10);
  let stored = 0;
  let emailed = 0;
  let skippedEmail = false;
  for (const row of rows) {
    const digest = await buildDigest(String(row.agentId));
    if (!digest) continue;
    const id = 'digest_' + row.agentId + '_' + weekStart;
    await prisma.$executeRawUnsafe(
      'INSERT INTO "AgentDigestSnapshot" ("id", "agentId", "weekStart", "payload") VALUES ($1, $2, $3, $4) ON CONFLICT ("agentId", "weekStart") DO UPDATE SET "payload" = EXCLUDED."payload", "createdAt" = CURRENT_TIMESTAMP',
      id,
      row.agentId,
      weekStart,
      JSON.stringify(digest),
    );
    stored += 1;
    if (!row.email) continue;
    const url = await unsubscribeUrlFor(row.agentId);
    const result = await sendDigestEmail(row.email, digest, url);
    if (result.sent) emailed += 1;
    else skippedEmail = true;
  }
  return { stored, emailed, skippedEmail };
}
