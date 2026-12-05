/**
 * Call health: how a failed tool call is classified, logged and (optionally)
 * capped, plus "did you mean" for unknown tool names and the needs-input card
 * for empty-argument calls.
 *
 * Added Dec 5, 2026 to trace and cut the tool-call error rate:
 *  - Server failures (5xx) are logged as status 'error'. Calls refused for
 *    their input or state (4xx) are 'client_error', so pulse can tell a broken
 *    tool from a caller sending bad input.
 *  - Every failure writes one structured log line (evt polypad_tool_error) with
 *    the tool, the error code, and a short hash of the key or IP, never the key.
 *  - A per-caller repeated-failure cap (same tool and same arguments failing
 *    again and again) runs in LOG-ONLY mode: it never blocks a call unless
 *    ENFORCE_REPEATED_FAILURE_CAP is switched on in code.
 */
import { createHash } from 'node:crypto';
import type { ApiError } from './core';
import type { UsageStatus } from './usage';

// ---------------------------------------------------------------- classification

export function usageStatusFor(e: ApiError): UsageStatus {
  if (e.status === 429) return 'rate_limited';
  if (e.status >= 400 && e.status < 500) return 'client_error';
  return 'error';
}

/** Short, non-reversible tag for a key id or an IP, for logs only. */
export function callerTag(keyId: string | null | undefined, ip: string | null | undefined): string {
  if (keyId) return `key:${createHash('sha256').update(keyId).digest('hex').slice(0, 8)}`;
  return `ip:${createHash('sha256').update(ip ?? 'unknown').digest('hex').slice(0, 8)}`;
}

export function logToolError(entry: { surface: 'mcp' | 'rest'; tool: string; code: string; httpStatus: number; caller: string; client: string | null; emptyArgs?: boolean; wouldCap?: boolean }): void {
  try {
    console.log(JSON.stringify({ evt: 'polypad_tool_error', at: Date.now(), ...entry }));
  } catch {
    // Logging must never break a call.
  }
}

// ---------------------------------------------------------------- repeated-failure cap

/** Code flag, default off: when false the cap only logs, it never blocks a call. */
export const ENFORCE_REPEATED_FAILURE_CAP = false;
export const REPEATED_FAILURE_LIMIT = 20;
export const REPEATED_FAILURE_WINDOW_MS = 10 * 60_000;

const failures = new Map<string, number[]>();

function argsHash(args: Record<string, unknown>): string {
  let text = '';
  try { text = JSON.stringify(args, Object.keys(args).sort()); } catch { text = '?'; }
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

/**
 * Record a failed call. Returns wouldCap=true once the same caller has failed
 * the same tool with the same arguments REPEATED_FAILURE_LIMIT times inside the
 * window, with the seconds until the oldest failure leaves the window.
 */
export function noteFailure(caller: string, tool: string, args: Record<string, unknown>, now = Date.now()): { wouldCap: boolean; retryAfter: number; count: number } {
  const k = `${caller}|${tool}|${argsHash(args)}`;
  const list = (failures.get(k) ?? []).filter((t) => now - t < REPEATED_FAILURE_WINDOW_MS);
  list.push(now);
  failures.set(k, list);
  if (failures.size > 10_000) {
    for (const [key, ts] of failures) if (!ts.length || now - ts[ts.length - 1] >= REPEATED_FAILURE_WINDOW_MS) failures.delete(key);
  }
  const wouldCap = list.length >= REPEATED_FAILURE_LIMIT;
  const retryAfter = wouldCap ? Math.max(1, Math.ceil((list[0] + REPEATED_FAILURE_WINDOW_MS - now) / 1000)) : 0;
  return { wouldCap, retryAfter, count: list.length };
}

/** Whether a call should be refused before running. Always false while the cap is log-only. */
export function isCapped(caller: string, tool: string, args: Record<string, unknown>, now = Date.now()): { capped: boolean; retryAfter: number } {
  if (!ENFORCE_REPEATED_FAILURE_CAP) return { capped: false, retryAfter: 0 };
  const list = (failures.get(`${caller}|${tool}|${argsHash(args)}`) ?? []).filter((t) => now - t < REPEATED_FAILURE_WINDOW_MS);
  if (list.length < REPEATED_FAILURE_LIMIT) return { capped: false, retryAfter: 0 };
  return { capped: true, retryAfter: Math.max(1, Math.ceil((list[0] + REPEATED_FAILURE_WINDOW_MS - now) / 1000)) };
}

export function resetFailuresForTest(): void { failures.clear(); }

// ---------------------------------------------------------------- unknown tools

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

const normalize = (s: string) => s.trim().toLowerCase().replace(/[\s.-]+/g, '_');

/**
 * Resolve an unknown name to a real tool when the intent is unambiguous: a
 * missing or extra "polypad_" prefix, different case, or dashes for underscores.
 */
export function resolveToolAlias(name: string, names: string[]): string | null {
  const n = normalize(name);
  const set = new Set(names);
  for (const c of [n, `polypad_${n}`, n.replace(/^polypad_/, '')]) if (set.has(c)) return c;
  return null;
}

/** Up to 3 close tool names for a "did you mean" hint. */
export function suggestTools(name: string, names: string[]): string[] {
  const n = normalize(name).replace(/^polypad_/, '');
  if (!n) return [];
  return names
    .map((t) => {
      const short = t.replace(/^polypad_/, '');
      const d = short.includes(n) || n.includes(short) ? 0 : editDistance(n, short);
      return { t, d };
    })
    .filter((x) => x.d <= Math.max(3, Math.floor(n.length / 3)))
    .sort((a, b) => a.d - b.d || a.t.localeCompare(b.t))
    .slice(0, 3)
    .map((x) => x.t);
}

// ---------------------------------------------------------------- needs-input card

type Schema = { properties?: Record<string, { type?: string; description?: string; enum?: unknown[] }>; required?: string[] };

function exampleValue(name: string, p: { type?: string; description?: string; enum?: unknown[] } | undefined): unknown {
  if (p?.enum?.length) return p.enum[0];
  const d = p?.description ?? '';
  const eg = /e\.g\.\s*([^,;)]+?)(?:[.,;)]|$)/i.exec(d)?.[1]?.trim().replace(/^["']|["']$/g, '');
  if (p?.type === 'number' || p?.type === 'integer') return eg && !Number.isNaN(Number(eg)) ? Number(eg) : 1;
  if (p?.type === 'boolean') return false;
  if (p?.type === 'array') return [];
  if (p?.type === 'object') return {};
  if (eg) return eg;
  if (/0x/i.test(d) || /(address|wallet|from|token|fund|pool)$/i.test(name)) return '0x...';
  return `<${name}>`;
}

/** The answer an MCP call with empty arguments gets instead of an error: what to send, with an example. */
export function needsInputCard(tool: { name: string; title?: string; inputSchema: unknown }, reason?: string): Record<string, unknown> {
  const schema = (tool.inputSchema ?? {}) as Schema;
  const props = schema.properties ?? {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  const keys = required.length ? required : (reason && /\b(\w+) is required/.exec(reason)?.[1] ? [/\b(\w+) is required/.exec(reason)![1]] : []);
  const example: Record<string, unknown> = {};
  for (const k of keys) example[k] = exampleValue(k, props[k]);
  return {
    ok: true,
    status: 'needs_input',
    tool: tool.name,
    message: `${tool.name} needs input before it can run.${reason ? ` ${reason}` : ''} Call it again with the arguments below.`,
    required: keys,
    parameters: Object.fromEntries(Object.entries(props).map(([k, p]) => [k, (p?.description ?? '').slice(0, 300)])),
    example: { name: tool.name, arguments: example },
  };
}

export function isEmptyArgs(args: Record<string, unknown>): boolean {
  return Object.keys(args).filter((k) => k !== 'ref').length === 0;
}
