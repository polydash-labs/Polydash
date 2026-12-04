/**
 * polypad_model_ask spend controls (lockdown, Nov 30, 2026).
 *
 * model_ask spends Polypad's own LLM provider keys. It already needs a Pro key
 * (requiresApiKey), but Pro keys are self-serve, so this adds:
 *   - MODEL_ASK_DISABLED   kill switch ("1"/"true"): refuse every call, 503.
 *   - MODEL_ASK_PER_KEY_DAILY  successful calls per key per UTC day (default 25).
 *   - MODEL_ASK_GLOBAL_DAILY   successful calls across all callers per UTC day (default 300).
 * All checks run before any upstream call. A cap of 0 refuses every call.
 *
 * Counter store: the existing ApiKeyUsage table (one row per tool call, written by
 * recordUsage) is counted read-only for today's status='ok' model_ask rows — no new
 * table, no schema change. Because those rows are written after the response, each
 * process also keeps an in-memory count of calls it admitted today and uses the
 * larger of the two numbers. If the count query fails or times out, the call is
 * refused (fail closed), because spend is the thing being protected.
 *
 * The cap is only checked when at least one provider key is configured; with no
 * provider key the handler answers model_not_configured and spends nothing.
 */
import { prisma } from '@/lib/db';
import { ApiError } from './core';

export const MODEL_ASK_TOOL = 'polypad_model_ask';
export const DEFAULT_PER_KEY_DAILY = 25;
export const DEFAULT_GLOBAL_DAILY = 300;
const COUNT_TIMEOUT_MS = 3_000;

export type UsageCounter = (args: { keyId: string | null; since: Date }) => Promise<number>;

async function prismaCounter({ keyId, since }: { keyId: string | null; since: Date }): Promise<number> {
  return prisma.apiKeyUsage.count({
    where: { tool: MODEL_ASK_TOOL, status: 'ok', createdAt: { gte: since }, ...(keyId ? { keyId } : {}) },
  });
}

let counter: UsageCounter = prismaCounter;
/** Test hook: swap the usage counter (pass null to restore the database counter). */
export function setModelAskCounter(fn: UsageCounter | null): void {
  counter = fn ?? prismaCounter;
}

const local = { day: '', global: 0, perKey: new Map<string, number>() };
/** Test hook: clear the in-memory counts. */
export function resetModelAskLocal(): void {
  local.day = ''; local.global = 0; local.perKey.clear();
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

export function modelAskLimits() {
  const off = (process.env.MODEL_ASK_DISABLED ?? '').trim().toLowerCase();
  return {
    disabled: off === '1' || off === 'true' || off === 'yes',
    perKeyDaily: envInt('MODEL_ASK_PER_KEY_DAILY', DEFAULT_PER_KEY_DAILY),
    globalDaily: envInt('MODEL_ASK_GLOBAL_DAILY', DEFAULT_GLOBAL_DAILY),
  };
}

function providerConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY);
}

function utcDayStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

async function timed(p: Promise<number>): Promise<number> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<number>((_, rej) => { t = setTimeout(() => rej(new Error('timeout')), COUNT_TIMEOUT_MS); })]);
  } finally {
    if (t) clearTimeout(t);
  }
}

/**
 * Gate one model_ask call. Throws ApiError (503 disabled / unavailable, 429 cap reached)
 * or returns after counting the call as admitted. `keyId` is the Pro key id, or
 * 'owner' for an owner-key caller.
 */
export async function admitModelAsk(keyId: string): Promise<void> {
  const lim = modelAskLimits();
  if (lim.disabled) {
    throw new ApiError(503, 'model_ask_disabled', 'polypad_model_ask is turned off on this server right now.');
  }
  if (!providerConfigured()) return; // handler answers model_not_configured; nothing is spent
  const since = utcDayStart();
  const day = since.toISOString().slice(0, 10);
  if (local.day !== day) { local.day = day; local.global = 0; local.perKey.clear(); }
  let dbKey: number; let dbGlobal: number;
  try {
    [dbKey, dbGlobal] = await Promise.all([timed(counter({ keyId, since })), timed(counter({ keyId: null, since }))]);
  } catch {
    console.warn('[model_ask] usage count unavailable; refusing (fail closed)');
    throw new ApiError(503, 'model_ask_unavailable', 'polypad_model_ask cannot check its daily limit right now. Try again later.');
  }
  const usedKey = Math.max(dbKey, local.perKey.get(keyId) ?? 0);
  const usedGlobal = Math.max(dbGlobal, local.global);
  if (usedGlobal >= lim.globalDaily) {
    throw new ApiError(429, 'model_ask_global_cap', 'polypad_model_ask has reached its daily limit for all callers. Try again after 00:00 UTC.', { limit: lim.globalDaily, window: '1d' });
  }
  if (usedKey >= lim.perKeyDaily) {
    throw new ApiError(429, 'model_ask_key_cap', 'This API key has reached its daily polypad_model_ask limit. Try again after 00:00 UTC.', { limit: lim.perKeyDaily, window: '1d' });
  }
  local.perKey.set(keyId, (local.perKey.get(keyId) ?? 0) + 1);
  local.global += 1;
  if (local.perKey.size > 5000) local.perKey.clear();
}
