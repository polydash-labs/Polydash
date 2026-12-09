/**
 * Platform API usage totals — summed across ALL tool calls, Pro-keyed and free.
 *
 * One row in ApiKeyUsage exists per tool call (MCP tools/call + v2 REST).
 * Free (unkeyed) calls are logged with keyId 'free' and counted in the total
 * — a free call is the product working — and the totals show the Pro/free
 * split in plain words. `mlo` counts calls to polypad_agent_chat, the tool
 * only Major League Operator's key can call, so MLO's usage is visible as
 * its own line. `keysActive` counts real Pro keys only, never 'free'.
 *
 * A failed read returns status 'error' with nulls — never a stale or guessed
 * number — and the query races a 5s timeout so a slow database never blocks
 * the homepage render.
 */
import { prisma } from '@/lib/db';
import { FREE_KEY_ID } from '@/lib/agents-api/v2/usage';

export type UsageTotals = {
  status: 'ok' | 'error';
  total: number | null;
  pro: number | null;
  free: number | null;
  mlo: number | null;
  reads: number | null;
  prepares: number | null;
  intents: number | null;
  ok: number | null;
  errors: number | null;
  rateLimited: number | null;
  last24h: number | null;
  keysActive: number | null;
  /** Added Dec 5, 2026 (additive): calls refused for their input or state (4xx), kept apart from server errors. */
  clientErrors?: number | null;
  /** Empty-argument MCP calls answered with a usage card (required fields + example). */
  needsInput?: number | null;
  /** Last 24 h breakdown. Tool calls only (site agent chats are in agentChats24h). */
  last24hByStatus?: Record<string, number> | null;
  /** Last 24 h: tools with failed calls (status error or client_error, plus rate_limited), most failures first. */
  errorsByTool24h?: { tool: string; error: number; clientError: number; rateLimited: number }[] | null;
  /** Last 24 h: share of all calls made by the single busiest caller (free tier counts as one caller). No key ids are shown. */
  topCallerShare24h?: { share: number; calls: number; isFreeTier: boolean } | null;
  /** Last 24 h: the site's agent chats (/api/agents/{name}), ok vs failed. */
  agentChats24h?: { ok: number; error: number; byAgent: Record<string, { ok: number; error: number }> } | null;
  checkedAt: string;
  note: string | null;
};

const CACHE_TTL_MS = 60_000;
const QUERY_TIMEOUT_MS = 8_000;
const RETRY_DELAY_MS = 1_500;

let cache: { at: number; value: UsageTotals } | null = null;

function errorTotals(note: string): UsageTotals {
  return {
    status: 'error',
    total: null,
    pro: null,
    free: null,
    mlo: null,
    reads: null,
    prepares: null,
    intents: null,
    ok: null,
    errors: null,
    rateLimited: null,
    last24h: null,
    keysActive: null,
    checkedAt: new Date().toISOString(),
    note,
  };
}

type GroupRow = { _count: { _all: number } };

/** The additive last-24h fields: status totals, failures by tool, busiest-caller share, agent chats. */
export function breakdown24h(
  byToolStatus: (GroupRow & { tool: string; status: string })[],
  byKey: (GroupRow & { keyId: string })[],
  total24h: number,
  chats: (GroupRow & { tool: string; status: string })[],
): Pick<UsageTotals, 'last24hByStatus' | 'errorsByTool24h' | 'topCallerShare24h' | 'agentChats24h'> {
  const last24hByStatus: Record<string, number> = {};
  const perTool = new Map<string, { tool: string; error: number; clientError: number; rateLimited: number }>();
  for (const r of byToolStatus) {
    last24hByStatus[r.status] = (last24hByStatus[r.status] ?? 0) + r._count._all;
    if (r.status === 'ok' || r.status === 'needs_input') continue;
    const t = perTool.get(r.tool) ?? { tool: r.tool, error: 0, clientError: 0, rateLimited: 0 };
    if (r.status === 'error') t.error += r._count._all;
    else if (r.status === 'client_error') t.clientError += r._count._all;
    else if (r.status === 'rate_limited') t.rateLimited += r._count._all;
    perTool.set(r.tool, t);
  }
  const errorsByTool24h = [...perTool.values()]
    .sort((a, b) => (b.error + b.clientError + b.rateLimited) - (a.error + a.clientError + a.rateLimited) || a.tool.localeCompare(b.tool))
    .slice(0, 25);
  const top = [...byKey].sort((a, b) => b._count._all - a._count._all)[0];
  const topCallerShare24h = top && total24h > 0
    ? { share: Math.round((top._count._all / total24h) * 1000) / 1000, calls: top._count._all, isFreeTier: top.keyId === FREE_KEY_ID }
    : null;
  const byAgent: Record<string, { ok: number; error: number }> = {};
  let ok = 0; let error = 0;
  for (const r of chats) {
    const id = r.tool.replace(/^site_agent_chat:/, '');
    const a = byAgent[id] ?? { ok: 0, error: 0 };
    if (r.status === 'ok') { a.ok += r._count._all; ok += r._count._all; } else { a.error += r._count._all; error += r._count._all; }
    byAgent[id] = a;
  }
  return { last24hByStatus, errorsByTool24h, topCallerShare24h, agentChats24h: { ok, error, byAgent } };
}

async function compute(): Promise<UsageTotals> {
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
  // Site agent-chat rows (kind 'chat') are kept out of every tool-call number.
  const notChat = { kind: { not: 'chat' } };
  const [byKindStatus, last24h, distinctKeys, byKey, mloCalls, byToolStatus24h, byKey24h, chats24h] = await Promise.all([
    prisma.apiKeyUsage.groupBy({ by: ['kind', 'status'], where: notChat, _count: { _all: true } }),
    prisma.apiKeyUsage.count({ where: { createdAt: { gte: since24h }, ...notChat } }),
    prisma.apiKeyUsage.findMany({ select: { keyId: true }, where: notChat, distinct: ['keyId'] }),
    prisma.apiKeyUsage.groupBy({ by: ['keyId'], where: notChat, _count: { _all: true } }),
    prisma.apiKeyUsage.count({ where: { tool: 'polypad_agent_chat' } }),
    prisma.apiKeyUsage.groupBy({ by: ['tool', 'status'], where: { createdAt: { gte: since24h }, ...notChat }, _count: { _all: true } }),
    prisma.apiKeyUsage.groupBy({ by: ['keyId'], where: { createdAt: { gte: since24h }, ...notChat }, _count: { _all: true } }),
    prisma.apiKeyUsage.groupBy({ by: ['tool', 'status'], where: { createdAt: { gte: since24h }, kind: 'chat' }, _count: { _all: true } }),
  ]);

  const sum = (kind?: string, status?: string): number =>
    byKindStatus
      .filter((r) => (kind === undefined || r.kind === kind) && (status === undefined || r.status === status))
      .reduce((acc, r) => acc + r._count._all, 0);

  const total = sum();
  const free = byKey.find((r) => r.keyId === FREE_KEY_ID)?._count._all ?? 0;

  return {
    status: 'ok',
    total,
    pro: total - free,
    free,
    mlo: mloCalls,
    reads: sum('read'),
    prepares: sum('prepare'),
    intents: sum('intent'),
    ok: sum(undefined, 'ok'),
    errors: sum(undefined, 'error'),
    rateLimited: sum(undefined, 'rate_limited'),
    last24h,
    keysActive: distinctKeys.filter((r) => r.keyId !== FREE_KEY_ID).length,
    clientErrors: sum(undefined, 'client_error'),
    needsInput: sum(undefined, 'needs_input'),
    ...breakdown24h(byToolStatus24h, byKey24h, last24h, chats24h),
    checkedAt: new Date().toISOString(),
    note: null,
  };
}

export async function getUsageTotals(): Promise<UsageTotals> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.value;
  const attempt = async (): Promise<UsageTotals> => {
    try {
      return await Promise.race([
        compute(),
        new Promise<UsageTotals>((resolve) =>
          setTimeout(() => resolve(errorTotals('The usage database did not answer in time.')), QUERY_TIMEOUT_MS),
        ),
      ]);
    } catch (e) {
      // Logged server-side (Vercel logs) so a real failure can be diagnosed.
      console.error('[usage-totals] query failed:', e instanceof Error ? e.message : e);
      return errorTotals('Could not read the platform usage totals.');
    }
  };
  // Neon compute suspends when idle: a first-attempt failure is often just
  // the database waking up. Retry once before giving up.
  let value = await attempt();
  if (value.status === 'error') {
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    value = await attempt();
  }
  // Only cache good numbers — a transient failure must not stick for a minute.
  if (value.status === 'ok') cache = { at: Date.now(), value };
  return value;
}
