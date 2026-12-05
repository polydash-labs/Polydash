import { NextResponse } from 'next/server';
import { getAgent, COMING_SOON_REPLY } from '@/lib/agents/prompts';
import {
  extractAddresses, poolStats, recentFlows, analyzeToken, holdersAndFlows, securityScan, openPools, listPools,
} from '@/lib/agents/tools';
import { buildFactsForAddress } from '@/lib/buildact/view';
import { getAllHolderProtections, getHolderProtections, type HolderProtections } from '@/lib/holder-protections';
import { blockedTermFrom, learnBlockedTerm, neutralizeBlockedTerms } from '@/lib/agents/upstream-terms';
import { FREE_KEY_ID, recordUsage } from '@/lib/agents-api/v2/usage';

const TIER_RANK: Record<string, number> = { gold: 3, silver: 2, bronze: 1 };
const hpFacts = (hp: HolderProtections | null) => hp ? {
  tier: hp.tier, passed: hp.passed, total: hp.total,
  passing: hp.checks.filter((c) => c.status === 'pass').map((c) => c.id),
  notPassing: hp.checks.filter((c) => c.status !== 'pass').map((c) => `${c.id}:${c.status}`),
} : null;

/** Adds holderProtections (tier + passed) to each pool by stake/reward token and orders higher tiers first among pools with the same active state. */
async function withPoolTiers(pools: unknown) {
  if (!Array.isArray(pools)) return pools;
  const all = await getAllHolderProtections().catch(() => null);
  if (!all) return pools;
  const byToken = new Map(Object.values(all).map((v) => [v.token, v]));
  const out = pools.map((p: any) => {
    const h = byToken.get(String(p?.stakeToken ?? '').toLowerCase()) ?? byToken.get(String(p?.rewardToken ?? '').toLowerCase());
    return h ? { ...p, holderProtections: { tier: h.tier, passed: h.passed, total: 5 } } : p;
  });
  return out.sort((a: any, b: any) => (Number(!!b?.isActive) - Number(!!a?.isActive)) || ((TIER_RANK[b?.holderProtections?.tier] ?? 0) - (TIER_RANK[a?.holderProtections?.tier] ?? 0)));
}

export const dynamic = 'force-dynamic';

class ChatError extends Error {
  status: number;
  reason: string;
  constructor(status: number, reason: string, message: string) { super(message); this.status = status; this.reason = reason; }
}

// In-memory per-IP rate limit: 1 request per 10 seconds and 30 per UTC day.
const GAP_MS = 10_000;
const DAILY_LIMIT = 30;
const hits = new Map<string, { last: number; day: string; count: number }>();
const WAIT_REPLY = 'Please wait a few seconds before sending another message.';
const DAILY_REPLY = "Please wait: you've reached today's limit of 30 messages. Try again tomorrow.";
function checkLimit(ip: string): { reply: string; retryAfter: number } | null {
  const now = Date.now();
  const day = new Date(now).toISOString().slice(0, 10);
  const cur = hits.get(ip);
  const entry = cur && cur.day === day ? cur : { last: 0, day, count: 0 };
  if (now - entry.last < GAP_MS) return { reply: WAIT_REPLY, retryAfter: Math.ceil((GAP_MS - (now - entry.last)) / 1000) };
  if (entry.count >= DAILY_LIMIT) {
    const midnight = Date.parse(`${day}T00:00:00Z`) + 86_400_000;
    return { reply: DAILY_REPLY, retryAfter: Math.ceil((midnight - now) / 1000) };
  }
  entry.last = now;
  entry.count += 1;
  hits.set(ip, entry);
  if (hits.size > 5000) for (const [k, v] of hits) if (v.day !== day) hits.delete(k);
  return null;
}

const safe = async <T,>(p: Promise<T>) => { try { return await p; } catch (e: any) { return { error: e?.message ?? 'n/a' }; } };
const stripUrls = (s: string) => s.replace(/(https?:\/\/|www\.)\S+/gi, '').replace(/\b[\w-]+\.(com|io|xyz|org|net|app|world|me|gg)(\/\S*)?/gi, '');

async function toolContext(agent: string, task: string, tokenAddress?: string) {
  const addrs = extractAddresses(`${task} ${tokenAddress ?? ''}`);
  const out: Record<string, unknown> = {};
  if (agent === 'poly-agent') {
    if (addrs.length === 0) out.pools = await withPoolTiers(await safe(/open/i.test(task) ? openPools() : listPools()));
    for (const a of addrs) out[a] = { stats: await safe(poolStats(a)), flows: await safe(recentFlows(a)) };
  } else if (agent === 'polycto') {
    for (const a of addrs) out[a] = { token: await safe(analyzeToken(a)), holders: await safe(holdersAndFlows(a)), security: await safe(securityScan(a)), buildActivity: await buildFactsForAddress(a).catch(() => null), holderProtections: hpFacts(await getHolderProtections(a).catch(() => null)) };
  } else if (agent === 'polyforge') {
    for (const a of addrs) out[a] = { token: await safe(analyzeToken(a)) };
  }
  return out;
}

export async function POST(req: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const agent = getAgent(name);
  if (!agent) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || req.headers.get('x-real-ip') || 'unknown';
  const block = checkLimit(ip);
  if (block) return NextResponse.json({ reply: block.reply, rateLimited: true }, { headers: { 'Retry-After': String(block.retryAfter) } });

  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid request.' }, { status: 400 }); }
  const task = typeof body?.task === 'string' ? body.task.trim() : '';
  if (!task || task.length > 2000) return NextResponse.json({ error: 'Message must be 1 to 2000 characters.' }, { status: 400 });
  const rawHistory = Array.isArray(body?.history) ? body.history : [];
  if (rawHistory.length > 10) return NextResponse.json({ error: 'History is limited to 10 messages.' }, { status: 400 });
  const history = rawHistory
    .filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m: any) => ({ role: m.role, content: String(m.content).slice(0, 2000) }));
  const tokenAddress = typeof body?.tokenAddress === 'string' ? body.tokenAddress : undefined;

  // Read at request time (never inlined at build): server-only env, no NEXT_PUBLIC_.
  const live = process.env['AGENTS_LIVE'];
  const rawKey = process.env['SWARMS_API_KEY'] ?? '';
  // Missing if empty or containing non-ASCII/bullet characters (a masked placeholder can't be sent as a header).
  const apiKey = /^[\x21-\x7e]+$/.test(rawKey) ? rawKey : '';
  // Log presence/length only, never the value or any part of it.
  console.log(`agent ${agent.id} chat: AGENTS_LIVE=${live ?? 'unset'} keyPresent=${!!apiKey} keyLength=${rawKey.length}`);
  if (live !== 'true' || !apiKey) {
    // Not configured: keep the coming-soon reply for the UI, but with a real status and reason.
    console.error(`agent ${agent.id} chat failed:`, live !== 'true' ? 'agents_not_live' : 'upstream_key_missing');
    recordUsage({ keyId: FREE_KEY_ID, tool: `site_agent_chat:${agent.id}`, kind: 'chat', status: 'error' });
    return NextResponse.json({ error: COMING_SOON_REPLY, reply: COMING_SOON_REPLY, reason: live !== 'true' ? 'agents_not_live' : 'upstream_key_missing' }, { status: 503 });
  }

  // Every string sent upstream is neutralized first: the Swarms API refuses
  // requests containing some terms (see upstream-terms.ts).
  const callUpstream = async (fullTask: string) => fetch('https://api.swarms.world/v1/agent/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    signal: AbortSignal.timeout(60_000),
    body: JSON.stringify({
      agent_config: {
        agent_name: agent.name, description: neutralizeBlockedTerms(agent.description), system_prompt: neutralizeBlockedTerms(agent.systemPrompt),
        model_name: 'gpt-4o-mini', max_loops: 1, max_tokens: agent.id === 'poly-agent' ? 900 : 600, temperature: 0.3,
      },
      task: neutralizeBlockedTerms(fullTask),
      history: history.map((m: { role: string; content: string }) => ({ role: m.role, content: neutralizeBlockedTerms(m.content) })),
    }),
  });
  const upstreamError = async (res: Response) => {
    const errBody: any = await res.json().catch(() => null);
    const msg = errBody?.error?.message ?? errBody?.detail ?? errBody?.message ?? '';
    return String(typeof msg === 'string' ? msg : JSON.stringify(msg)).slice(0, 200);
  };

  try {
    const ctx = await toolContext(agent.id, task, tokenAddress);
    const fullTask = Object.keys(ctx).length ? `${task}\n\nTool results:\n${JSON.stringify(ctx).slice(0, 12000)}` : task;
    let res = await callUpstream(fullTask);
    if (res.status === 400) {
      // A term the upstream does not allow: learn it and retry once without it.
      const msg = await upstreamError(res);
      const term = blockedTermFrom(msg);
      if (term && learnBlockedTerm(term)) {
        console.warn(`agent ${agent.id} chat: upstream blocked a term, retrying without it`);
        res = await callUpstream(fullTask);
      } else {
        throw new ChatError(502, 'upstream_rejected', `upstream 400${msg ? `: ${msg}` : ''}`);
      }
    }
    if (!res.ok) {
      const msg = await upstreamError(res);
      const reason = res.status === 401 || res.status === 403 ? 'upstream_auth' : res.status === 429 ? 'upstream_rate_limited' : res.status === 400 ? 'upstream_rejected' : 'upstream_error';
      throw new ChatError(res.status === 429 ? 503 : 502, reason, `upstream ${res.status}${msg ? `: ${msg}` : ''}`);
    }
    const data = await res.json();
    const outputs: any[] = Array.isArray(data?.outputs) ? data.outputs : [];
    const last = [...outputs].reverse().find((o) => (o?.role ?? '').toLowerCase() !== 'user' && o?.content);
    let reply = typeof last?.content === 'string' ? last.content : last?.content ? JSON.stringify(last.content) : '';
    if (!reply) throw new ChatError(502, 'upstream_empty', 'empty reply');
    if (agent.id === 'polyforge') reply = stripUrls(reply);
    recordUsage({ keyId: FREE_KEY_ID, tool: `site_agent_chat:${agent.id}`, kind: 'chat', status: 'ok' });
    return NextResponse.json({ reply });
  } catch (e: any) {
    const err = e instanceof ChatError ? e
      : e?.name === 'TimeoutError' ? new ChatError(504, 'upstream_timeout', 'timeout')
      : new ChatError(502, 'chat_failed', e?.message ?? 'unknown');
    console.error(`agent ${agent.id} chat failed:`, err.reason, err.message);
    recordUsage({ keyId: FREE_KEY_ID, tool: `site_agent_chat:${agent.id}`, kind: 'chat', status: 'error' });
    // A real error status and reason (not 200), so outages show in pulse and monitors.
    const text = 'The agent could not answer right now. Please try again in a moment, or use the tools above.';
    return NextResponse.json({ error: text, reply: text, reason: err.reason }, { status: err.status, headers: { 'x-polypad-chat-error': err.reason } });
  }
}
