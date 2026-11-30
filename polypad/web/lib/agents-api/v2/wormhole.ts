/**
 * Wormhole verify wiring (Agent Wormhole hosted API) — v1.
 *
 * Polypad calls Wormhole's hosted POST /v1/verify as an independent second
 * opinion on x402 payments, and exposes the same check as two MCP tools.
 * Wormhole is a second opinion, never a replacement for Polypad's own
 * verifyPayment() (lib/x402/facilitator.ts) — see applyWormholeSettleGate().
 *
 * Flag: WORMHOLE_VERIFY_ENABLED, default false (same pattern as
 * LONGBOW_PREPARE_ENABLED). One flag gates everything: the two tools
 * (hidden from tools/list + refused with 409 when off) and the settle-path
 * second opinion (skipped when off, zero behaviour change to settlement).
 *
 * Guard mode (Jon, Nov 28): BLOCK — refuse and abstain both refuse in the
 * settle path. Wormhole down in settle: FAIL OPEN (settle anyway, log it).
 * Polypad absorbs the $0.003/verify. Monthly cap $50. Receipt-signature
 * enforcement in settle: STRICT (bad/missing signature = refuse).
 * check_token is OFF in v1 and is not shipped at all: exactly two new MCP
 * tools, polypad_verify_payment and polypad_verify_delivery.
 *
 * Receipt-signature scheme — VERIFIED, not assumed (Nov 28):
 *   - Live probe: POST /v1/verify on a real EIP-3009 authorization returned
 *     decision "allow" with receipt {v:1, decision, codes, amount_bucket,
 *     chain_id, lane, quote_provenance, request_digest, issued_at} and a
 *     base64 Ed25519 signature. The signature verifies (node:crypto
 *     verify(null, ...)) over JSON.stringify of exactly those nine fields,
 *     in that order, against the SPKI DER base64 key published at
 *     GET /api/v1/key (pinned below as the default; override with
 *     WORMHOLE_RECEIPT_PUBLIC_KEY). The receipt carries exactly the nine
 *     signed fields — no extras.
 *   - request_digest recomputation matches the live receipt byte-for-byte:
 *     sha256 hex of JSON.stringify({network, quote: canonicalizeQuote,
 *     payload: canonicalizePayload, options: null}), with the canonical
 *     forms copied from Wormhole's own x402-guard source
 *     (verify.ts: requestDigest / canonicalizeQuote / canonicalizePayload /
 *     textDigest, receipt.ts: canonicalReceipt / verifyReceipt). The local
 *     reimplementation was checked against the live allow receipt
 *     (digest 62da3881…caa7b) — see wormhole.test.ts "live probe vector".
 *   - The live probe cost $0.00 (billable:false on that call).
 *   - Caveat: the digest check covers the request as Wormhole canonicalizes
 *     it. If Wormhole ever changes that canonicalization server-side, genuine
 *     allows would fail the digest match and settle would refuse them — the
 *     mismatch is logged with code receipt_digest_mismatch, which is the
 *     signal to re-check the scheme, not to loosen it.
 *
 * 402 pay-and-retry (the price gap): the live price is $0.003/verify while
 * the site advertises $0.10. The handler NEVER pays an assumed price: it
 * pays only the amount quoted in the 402 response's accepts entry, and only
 * after validating payee + asset + network + scheme in trusted code
 * (Wormhole's guide rule). A single payment is capped at $1.00
 * (WORMHOLE_MAX_SINGLE_PAYMENT_USD) as a safety bound, and the monthly
 * $50 cap is checked before any 402 payment is signed.
 *
 * Delivery check — CORRECTION to the brief: Wormhole's own verify_delivery
 * is OFFLINE (x402-guard/src/mcp.ts calls inspectDelivery locally; it never
 * touches /v1/verify). polypad_verify_delivery is therefore implemented
 * locally here with the same X402-401..406 rules and the same delivery
 * receipt shape (sha256 resource_digest, chained to the verify receipt's
 * request_digest when supplied). It makes no network call and costs nothing.
 * One gap vs their implementation: textual bodies are NOT run through
 * Wormhole's quote-text injection scanner here (that scanner is a 182KB
 * rule engine we did not port) — a v1 limitation, stated in the tool
 * description's reading, not hidden.
 *
 * Prepare-time token checks (check_token / check_before_use on the token
 * addresses in a prepare) are DEFERRED to v2 — design only, no code:
 * hook in finishPrepared() (all prepare tools funnel through it), one
 * address per prepare, dedupe by (chainId, address) with a 24h cache
 * (attestations expire after 24h anyway), hard tenant daily cap 25,
 * never called in a loop over a token list, `unchecked` never blocks
 * anything (it means "no attestation", not a verdict), behind its own
 * flag WORMHOLE_CHECK_TOKEN_ENABLED default false. POLYDASH itself returns
 * `unchecked` today, so a prepare must never block on it.
 *
 * Env (Production + Preview — none of these are set by this change):
 *   WORMHOLE_VERIFY_ENABLED      default false
 *   WORMHOLE_API_KEY             Secret — the dev key lives only at
 *                                ~/workspace/polydash/.wormhole-api-key
 *   WORMHOLE_PAYER_KEY           Secret — dedicated low-balance EOA that
 *                                exists only to pay Wormhole 402 quotes via
 *                                EIP-3009; funded with ~$10 USDG when the
 *                                flag goes on. Never the x402 facilitator key.
 *   WORMHOLE_RECEIPT_PUBLIC_KEY  SPKI DER base64; defaults to the pinned
 *                                live key below.
 *   WORMHOLE_MONTHLY_BUDGET_USD  default 50
 *   WORMHOLE_DAILY_VERIFY_CAP    default 500
 *   WORMHOLE_PER_WALLET_DAILY_CAP default 50
 *   WORMHOLE_MAX_SINGLE_PAYMENT_USD default 1
 *   WORMHOLE_VERIFY_TIMEOUT_MS   default 8000
 */
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify as edVerify } from 'node:crypto';
import { after } from 'next/server';
import { getAddress, isAddress, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { prisma, withTimeout } from '@/lib/db';
import { USDG_ADDRESS, USDG_EIP712, X402_CHAIN_ID } from '@/lib/x402/constants';

// ---------------------------------------------------------------- constants

export const WORMHOLE_API_ORIGIN = 'https://dashboard.agentwormhole.com';
export const WORMHOLE_VERIFY_URL = `${WORMHOLE_API_ORIGIN}/api/v1/verify`;
/** Test-only override for the verify endpoint (local mock server in the dry-run script). Never set in Preview/Production. */
function verifyUrl(): string {
  return (process.env.WORMHOLE_VERIFY_URL ?? '').trim() || WORMHOLE_VERIFY_URL;
}
/** Expected Wormhole payee for 402 top-ups (USDG on Robinhood Chain). Always validated against the actual 402 response — never hardcode the amount. */
export const WORMHOLE_PAYEE = '0x4C097f1D075275D01D16c76c0febe058c830f96A';
export const WORMHOLE_NETWORK = 'eip155:4663';
/** Live verify price ($0.003) — the per-call cost estimate when a call is billable but no 402 payment was made. */
export const WORMHOLE_LIVE_PRICE_USD6 = 3_000;
/** Ed25519 SPKI DER base64, fetched live from GET /api/v1/key on 2026-11-28. Rotate via WORMHOLE_RECEIPT_PUBLIC_KEY if Wormhole announces a rotation. */
export const WORMHOLE_RECEIPT_PUBLIC_KEY_DEFAULT =
  'MCowBQYDK2VwAyEAgzc6812eT397nvzP/off3M93Z+yM5/BmEefSnRnS7o0=';

export const WORMHOLE_TOOL_NAMES = new Set(['polypad_verify_payment', 'polypad_verify_delivery']);
export function isWormholeTool(name: string): boolean {
  return WORMHOLE_TOOL_NAMES.has(name);
}

/** Single flag for everything Wormhole. Default false. */
export function wormholeEnabled(): boolean {
  return process.env.WORMHOLE_VERIFY_ENABLED === 'true';
}

function envInt(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}
function monthlyBudgetUsd6(): number {
  return Math.round(envInt('WORMHOLE_MONTHLY_BUDGET_USD', 50) * 1e6);
}
function dailyVerifyCap(): number {
  return envInt('WORMHOLE_DAILY_VERIFY_CAP', 500);
}
function perWalletDailyCap(): number {
  return envInt('WORMHOLE_PER_WALLET_DAILY_CAP', 50);
}
function maxSinglePaymentUsd6(): number {
  return Math.round(envInt('WORMHOLE_MAX_SINGLE_PAYMENT_USD', 1) * 1e6);
}
function verifyTimeoutMs(): number {
  return envInt('WORMHOLE_VERIFY_TIMEOUT_MS', 8000);
}
function receiptPublicKeyB64(): string {
  return (process.env.WORMHOLE_RECEIPT_PUBLIC_KEY ?? '').trim() || WORMHOLE_RECEIPT_PUBLIC_KEY_DEFAULT;
}
function apiKey(): string | null {
  const k = (process.env.WORMHOLE_API_KEY ?? '').trim();
  return k || null;
}

// ---------------------------------------------------------------- errors

export class WormholeError extends Error {
  code: string;
  /** True when the settle path must fail open on this error. All WormholeErrors are fail-open in settle. */
  transient: boolean;
  retryAfterMs?: number;
  constructor(code: string, message: string, opts: { transient?: boolean; retryAfterMs?: number } = {}) {
    super(message);
    this.code = code;
    this.transient = opts.transient ?? true;
    if (opts.retryAfterMs !== undefined) this.retryAfterMs = opts.retryAfterMs;
  }
}

// ---------------------------------------------------------------- canonical JSON (stable stringify)

/** JSON with sorted object keys and BigInts as decimal strings — the cache key, never the receipt digest. */
export function stableJson(v: unknown): string {
  if (typeof v === 'bigint') return JSON.stringify(v.toString());
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  const keys = Object.keys(v as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
}

// ---------------------------------------------------------------- receipt verification (receipt.ts / verify.ts)

/** The nine fields a Wormhole verify receipt signs, in canonical order. */
const SIGNED_RECEIPT_KEYS = ['v', 'decision', 'codes', 'amount_bucket', 'chain_id', 'lane', 'quote_provenance', 'request_digest', 'issued_at'] as const;

export type WormholeReceipt = {
  v: number;
  decision: string;
  codes: string[];
  amount_bucket: string | null;
  chain_id: number | null;
  lane: string | null;
  quote_provenance: string;
  request_digest: string;
  issued_at: string;
  [k: string]: unknown;
};

/** Canonical receipt string a transport signs. Stable key order, no plaintext. */
export function canonicalReceipt(r: WormholeReceipt): string {
  return JSON.stringify({
    v: r.v,
    decision: r.decision,
    codes: r.codes,
    amount_bucket: r.amount_bucket,
    chain_id: r.chain_id,
    lane: r.lane,
    quote_provenance: r.quote_provenance,
    request_digest: r.request_digest,
    issued_at: r.issued_at,
  });
}

export function verifyWormholeReceipt(
  receipt: unknown,
  signatureBase64: unknown,
  publicKeyB64: string = receiptPublicKeyB64(),
): { valid: boolean; reason?: string } {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return { valid: false, reason: 'receipt is not an object' };
  }
  const r = receipt as WormholeReceipt;
  if (r.v !== 1) return { valid: false, reason: `unsupported receipt version ${String(r.v)}` };
  // The signature covers exactly the nine standard fields. An extra field
  // rides along unsigned — it cannot make a genuine receipt invalid, but it
  // is never treated as signed either: callers only ever read the nine.
  for (const key of Object.keys(r)) {
    if (!(SIGNED_RECEIPT_KEYS as readonly string[]).includes(key)) {
      return { valid: false, reason: `receipt carries an unsigned field "${key.slice(0, 40)}"` };
    }
  }
  if (typeof signatureBase64 !== 'string' || signatureBase64.length === 0) {
    return { valid: false, reason: 'signature is missing or not a base64 string' };
  }
  // Buffer.from(s, 'base64') silently discards non-alphabet characters, so
  // reject the encoding itself first, then check the Ed25519 length.
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(signatureBase64)) {
    return { valid: false, reason: 'signature is not canonical base64' };
  }
  const signature = Buffer.from(signatureBase64, 'base64');
  if (signature.length !== 64) {
    return { valid: false, reason: `signature is ${signature.length} bytes, not 64` };
  }
  let canonical: string;
  try {
    canonical = canonicalReceipt(r);
  } catch {
    return { valid: false, reason: 'could not canonicalize receipt' };
  }
  try {
    const key = createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' });
    if (key.type !== 'public' || key.asymmetricKeyType !== 'ed25519') {
      return { valid: false, reason: 'verifying key is not an ed25519 public key' };
    }
    const ok = edVerify(null, Buffer.from(canonical, 'utf8'), key, signature);
    return ok ? { valid: true } : { valid: false, reason: 'signature does not verify' };
  } catch (err) {
    return { valid: false, reason: `verification error: ${err instanceof Error ? err.message : String(err)}` };
  }
}

// --- request_digest recomputation (verify.ts: requestDigest / pinRequest) ---

function hashable(v: unknown): unknown {
  if (typeof v === 'bigint') return v.toString();
  if (v === null || v === undefined) return null;
  if (typeof v === 'object') {
    const j = (v as { toJSON?: () => unknown }).toJSON;
    if (typeof j === 'function') {
      try {
        return hashable(j.call(v));
      } catch {
        return null;
      }
    }
    return null;
  }
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
  return null;
}

function hashableAmount(v: unknown): unknown {
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') {
    return Number.isSafeInteger(v) && v >= 0 ? BigInt(v).toString() : hashable(v);
  }
  if (typeof v === 'string') {
    const t = v.trim();
    if (/^0x[0-9a-fA-F]+$/.test(t) || /^[0-9]+$/.test(t)) {
      try {
        return BigInt(t).toString();
      } catch {
        return hashable(v);
      }
    }
  }
  return hashable(v);
}

/** SHA-256 over the quote's free-text fields (whole quote, sorted keys), or null when it carries none. */
function textDigest(q: Record<string, unknown>): string | null {
  const parts: string[] = [];
  const walk = (node: unknown, path: string, depth: number): void => {
    if (depth > 12 || parts.length > 2000) return;
    if (typeof node === 'string') {
      if (node.length > 0) parts.push(`${path}=${node}`);
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach((vv, i) => walk(vv, `${path}[${i}]`, depth + 1));
      return;
    }
    for (const key of Object.keys(node as Record<string, unknown>).sort()) {
      walk((node as Record<string, unknown>)[key], path ? `${path}.${key}` : key, depth + 1);
    }
  };
  try {
    walk(q, '', 0);
  } catch {
    return null;
  }
  if (parts.length === 0) return null;
  return createHash('sha256').update(parts.join('\u0000')).digest('hex');
}

function canonicalizeQuote(quote: unknown): unknown {
  if (!quote || typeof quote !== 'object') return quote ?? null;
  const q = quote as Record<string, unknown>;
  return {
    network: hashable(q.network),
    payTo: hashable(q.payTo),
    asset: hashable(q.asset),
    amount: hashableAmount(q.amount),
    text: textDigest(q),
    assetTransferMethod: hashable((q.extra as Record<string, unknown> | undefined)?.assetTransferMethod),
  };
}

function canonicalizePermit(permit: unknown): unknown {
  if (!permit || typeof permit !== 'object') return hashable(permit);
  const p = permit as Record<string, unknown>;
  return {
    spender: hashable(p.spender),
    value: hashableAmount(p.value ?? p.amount),
    deadline: hashableAmount(p.deadline),
    nonce: hashable(p.nonce),
  };
}

function canonicalizePayload(payload: unknown): unknown {
  if (typeof payload === 'string') return payload;
  if (ArrayBuffer.isView(payload) || payload instanceof ArrayBuffer) {
    const view =
      payload instanceof ArrayBuffer
        ? new Uint8Array(payload)
        : new Uint8Array(
            (payload as ArrayBufferView).buffer,
            (payload as ArrayBufferView).byteOffset,
            (payload as ArrayBufferView).byteLength,
          );
    return Buffer.from(view).toString('base64');
  }
  if (payload && typeof payload === 'object') {
    const p = payload as Record<string, unknown>;
    const steering = {
      primaryType: hashable(p.primaryType),
      permit: canonicalizePermit(p.permit),
      asset: hashable(p.asset),
      assetTransferMethod: hashable(p.assetTransferMethod),
    };
    const auth = p.authorization as Record<string, unknown> | undefined;
    if (auth && typeof auth === 'object') {
      return {
        signature: hashable(p.signature),
        to: hashable(auth.to),
        from: hashable(auth.from),
        value: hashableAmount(auth.value),
        validAfter: hashableAmount(auth.validAfter),
        validBefore: hashableAmount(auth.validBefore),
        nonce: hashable(auth.nonce),
        ...steering,
      };
    }
    return {
      signature: hashable(p.signature),
      to: hashable(p.to),
      value: hashableAmount(p.value ?? p.amount),
      from: hashable(p.from),
      ...steering,
    };
  }
  return payload ?? null;
}

export type WormholeVerifyRequest = {
  network: string;
  quote: unknown;
  payload: unknown;
  options?: { expectedPayer?: string; maxPriorityFeeLamports?: string; spendPolicy?: unknown };
};

/**
 * The request digest, exactly as Wormhole's issuer computes it: sha256 over
 * JSON.stringify({network, quote: canonicalizeQuote, payload:
 * canonicalizePayload, options}). Only the options that steer the verdict
 * are hashed (expectedPayer, maxPriorityFeeLamports, spendPolicy); without
 * options the field is null. Verified byte-for-byte against a live allow
 * receipt (see header + wormhole.test.ts).
 */
export function wormholeRequestDigest(req: WormholeVerifyRequest): string {
  const steering = ['expectedPayer', 'maxPriorityFeeLamports', 'spendPolicy'] as const;
  let optionsForm: unknown = null;
  if (req.options && typeof req.options === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of steering) {
      if (!Object.prototype.hasOwnProperty.call(req.options, key)) continue;
      const v = (req.options as Record<string, unknown>)[key];
      out[key] = typeof v === 'bigint' ? String(v) : v;
    }
    if (Object.keys(out).length > 0) optionsForm = out;
  }
  const canonical = JSON.stringify({
    network: req.network,
    quote: canonicalizeQuote(req.quote),
    payload: canonicalizePayload(req.payload),
    options: optionsForm,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/** Does this receipt bind to this exact request? (replayMatches, receipt.ts) */
export function receiptMatchesRequest(receipt: WormholeReceipt, req: WormholeVerifyRequest): boolean {
  if (typeof receipt.request_digest !== 'string' || receipt.request_digest.length === 0) return false;
  let recomputed: string;
  try {
    recomputed = wormholeRequestDigest(req);
  } catch {
    return false;
  }
  const a = Buffer.from(recomputed, 'utf8');
  const b = Buffer.from(receipt.request_digest, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---------------------------------------------------------------- budget + cache (in-memory fast path, Prisma audit log)

/** Verdict cache TTLs: quotes are short-lived; a stale allow must not outlive its quote. */
const CACHE_TTL_ALLOW_MS = 10 * 60_000;
const CACHE_TTL_REFUSE_MS = 5 * 60_000;
const CACHE_MAX_ENTRIES = 200;

export type WormholeDecision = 'allow' | 'refuse' | 'abstain' | 'needs_approval';

export type WormholeVerifyResult = {
  decision: WormholeDecision;
  findings: { code: string; severity?: string; message?: string }[];
  reason?: string;
  policy?: { decision?: string; code?: string; reason?: string; approval_id?: string; approve_url?: string; conformance_decision?: string };
  receipt?: WormholeReceipt;
  signature?: string;
  /** True only when a receipt was present and its Ed25519 signature verified against the pinned key. */
  receiptVerified: boolean;
  /** True only when the receipt's request_digest equals the digest recomputed from this exact request. */
  receiptDigestMatches: boolean;
  requestDigest: string;
  /** What this call cost Polypad, in micro-USD (6dp). 0 when the call was not billable. */
  costUsd6: number;
  cached: boolean;
  /** USDG paid to Wormhole on a 402 top-up, in base units, when a payment was made. */
  paidUsd6?: number;
};

type CacheEntry = { expiresAt: number; result: WormholeVerifyResult };
const verdictCache = new Map<string, CacheEntry>();

type BudgetState = {
  monthKey: string;
  spentUsd6: number;
  dayKey: string;
  count: number;
  wallets: Map<string, { dayKey: string; count: number }>;
};
const budget: BudgetState = { monthKey: '', spentUsd6: 0, dayKey: '', count: 0, wallets: new Map() };
let budgetRefreshAt = 0;

function utcMonthKey(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 7);
}
function utcDayKey(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

function noteSpend(costUsd6: number, wallet?: string | null): void {
  const now = Date.now();
  const mk = utcMonthKey(now);
  const dk = utcDayKey(now);
  if (budget.monthKey !== mk) {
    budget.monthKey = mk;
    budget.spentUsd6 = 0;
  }
  if (budget.dayKey !== dk) {
    budget.dayKey = dk;
    budget.count = 0;
    budget.wallets.clear();
  }
  budget.spentUsd6 += costUsd6;
  budget.count += 1;
  if (wallet) {
    const w = wallet.toLowerCase();
    const entry = budget.wallets.get(w);
    if (!entry || entry.dayKey !== dk) budget.wallets.set(w, { dayKey: dk, count: 1 });
    else entry.count += 1;
  }
}

/**
 * Best-effort refresh of the in-memory budget counters from the Prisma audit
 * log, at most once a minute, never awaited on the request path. In-memory
 * counters reset per serverless instance, so the log is the durable record;
 * this refresh keeps a fresh instance from re-spending a cap another
 * instance already hit. Failures are swallowed — a DB outage must never
 * block verification.
 */
function refreshBudgetFromLog(): void {
  const now = Date.now();
  if (now < budgetRefreshAt) return;
  budgetRefreshAt = now + 60_000;
  void (async () => {
    try {
      const monthStart = new Date(`${utcMonthKey(now)}-01T00:00:00.000Z`);
      const dayStart = new Date(`${utcDayKey(now)}T00:00:00.000Z`);
      const [monthSpend, dayCount] = await Promise.all([
        withTimeout(
          prisma.wormholeVerifyLog.aggregate({ _sum: { costUsd6: true }, where: { createdAt: { gte: monthStart } } }),
        ),
        withTimeout(prisma.wormholeVerifyLog.count({ where: { createdAt: { gte: dayStart } } })),
      ]);
      if (monthSpend && typeof monthSpend._sum.costUsd6 === 'number') {
        if (budget.monthKey !== utcMonthKey(now)) {
          budget.monthKey = utcMonthKey(now);
          budget.spentUsd6 = 0;
        }
        budget.spentUsd6 = Math.max(budget.spentUsd6, monthSpend._sum.costUsd6);
      }
      if (typeof dayCount === 'number') {
        if (budget.dayKey !== utcDayKey(now)) {
          budget.dayKey = utcDayKey(now);
          budget.count = 0;
        }
        budget.count = Math.max(budget.count, dayCount);
      }
    } catch {
      // Audit log unavailable — in-memory counters stand alone.
    }
  })();
}

export function checkWormholeBudget(opts: { wallet?: string | null; projectedCostUsd6?: number }): {
  ok: boolean;
  code?: string;
  reason?: string;
} {
  refreshBudgetFromLog();
  const projected = opts.projectedCostUsd6 ?? 0;
  const now = Date.now();
  const spent = budget.monthKey === utcMonthKey(now) ? budget.spentUsd6 : 0;
  if (spent + projected > monthlyBudgetUsd6()) {
    return {
      ok: false,
      code: 'wormhole_budget_exceeded',
      reason: `Monthly Wormhole verify budget ($${monthlyBudgetUsd6() / 1e6}) would be exceeded ($${((spent + projected) / 1e6).toFixed(4)} projected). Verification is off until next month.`,
    };
  }
  const count = budget.dayKey === utcDayKey(now) ? budget.count : 0;
  if (count >= dailyVerifyCap()) {
    return { ok: false, code: 'wormhole_budget_exceeded', reason: `Daily Wormhole verify cap (${dailyVerifyCap()}) reached. Verification is off until tomorrow (UTC).` };
  }
  if (opts.wallet) {
    const entry = budget.wallets.get(opts.wallet.toLowerCase());
    if (entry && entry.dayKey === utcDayKey(now) && entry.count >= perWalletDailyCap()) {
      return { ok: false, code: 'wormhole_budget_exceeded', reason: `Per-wallet daily Wormhole verify cap (${perWalletDailyCap()}) reached for this wallet.` };
    }
  }
  return { ok: true };
}

/** Test hook: clear the in-memory verdict cache and budget counters. Production code never calls this. */
export function __resetWormholeStateForTests(): void {
  verdictCache.clear();
  budget.monthKey = '';
  budget.spentUsd6 = 0;
  budget.dayKey = '';
  budget.count = 0;
  budget.wallets.clear();
  budgetRefreshAt = 0;
}

// ---------------------------------------------------------------- audit log (fire-and-forget, like recordUsage)

export type WormholeLogEntry = {
  requestDigest: string;
  decision: string;
  codes: string[];
  costUsd6: number;
  keyId?: string | null;
  wallet?: string | null;
  tool?: string | null;
  receiptSignature?: string | null;
  receipt?: WormholeReceipt | null;
};

export function logWormholeVerify(entry: WormholeLogEntry): void {
  const write = async () => {
    try {
      await prisma.wormholeVerifyLog.upsert({
        where: { requestDigest: entry.requestDigest },
        update: {},
        create: {
          requestDigest: entry.requestDigest,
          decision: entry.decision,
          codes: entry.codes,
          costUsd6: entry.costUsd6,
          keyId: entry.keyId ?? null,
          wallet: entry.wallet ?? null,
          tool: entry.tool ?? null,
          receiptSignature: entry.receiptSignature ?? null,
          receipt: entry.receipt ? (entry.receipt as unknown as object) : undefined,
        },
      });
    } catch {
      // Never fail the call because logging failed.
    }
  };
  try {
    after(() => write());
  } catch {
    void write();
  }
}

async function lookupCachedVerdict(digest: string): Promise<WormholeVerifyResult | null> {
  const mem = verdictCache.get(digest);
  if (mem) {
    if (Date.now() < mem.expiresAt) return { ...mem.result, cached: true };
    verdictCache.delete(digest);
  }
  // Durable second level: the audit log carries the full receipt, so a
  // cached verdict is complete (decision + receipt + signature) even across
  // serverless invocations.
  try {
    const row = await withTimeout(prisma.wormholeVerifyLog.findUnique({ where: { requestDigest: digest } }));
    if (!row) return null;
    const ttl = row.decision === 'allow' ? CACHE_TTL_ALLOW_MS : row.decision === 'refuse' ? CACHE_TTL_REFUSE_MS : 0;
    if (ttl <= 0 || Date.now() - row.createdAt.getTime() > ttl) return null;
    const receipt = (row.receipt as unknown as WormholeReceipt | null) ?? undefined;
    const result: WormholeVerifyResult = {
      decision: row.decision as WormholeDecision,
      findings: (Array.isArray(row.codes) ? (row.codes as string[]) : []).map((code) => ({ code })),
      receipt,
      signature: row.receiptSignature ?? undefined,
      receiptVerified: !!receipt && !!row.receiptSignature,
      receiptDigestMatches: !!receipt && receipt.request_digest === digest,
      requestDigest: digest,
      costUsd6: 0,
      cached: true,
    };
    // Re-verify the cached receipt's signature before trusting it: the log
    // is our own store, but a row written before a key rotation must not
    // pass as verified under the new key.
    if (receipt && result.signature) {
      result.receiptVerified = verifyWormholeReceipt(receipt, result.signature).valid;
    }
    verdictCache.set(digest, { expiresAt: Date.now() + ttl, result });
    return { ...result, cached: true };
  } catch {
    return null;
  }
}

function storeCachedVerdict(digest: string, result: WormholeVerifyResult): void {
  const ttl = result.decision === 'allow' ? CACHE_TTL_ALLOW_MS : result.decision === 'refuse' ? CACHE_TTL_REFUSE_MS : 0;
  if (ttl <= 0) return;
  if (verdictCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = verdictCache.keys().next().value;
    if (oldest) verdictCache.delete(oldest);
  }
  verdictCache.set(digest, { expiresAt: Date.now() + ttl, result: { ...result, cached: false } });
}

// ---------------------------------------------------------------- 402 pay-and-retry

type AcceptsEntry = {
  scheme?: string;
  network?: string;
  amount?: string;
  asset?: string;
  payTo?: string;
  maxTimeoutSeconds?: number;
  resource?: unknown;
  description?: string;
  mimeType?: string;
  extra?: Record<string, unknown>;
};

/**
 * Pick the USDG-on-Robinhood-Chain accepts entry and validate it in trusted
 * code. Pays the QUOTED amount only — never an assumed price. Throws
 * WormholeError when no payable entry exists or the quote fails validation.
 */
export function pickPayable402Entry(accepts: unknown): AcceptsEntry {
  if (!Array.isArray(accepts)) {
    throw new WormholeError('wormhole_payment_invalid', 'Wormhole 402 did not carry an accepts list.');
  }
  const entry = (accepts as AcceptsEntry[]).find(
    (a) =>
      a &&
      typeof a === 'object' &&
      a.scheme === 'exact' &&
      a.network === WORMHOLE_NETWORK &&
      typeof a.asset === 'string' &&
      isAddress(a.asset) &&
      getAddress(a.asset) === getAddress(USDG_ADDRESS) &&
      typeof a.payTo === 'string' &&
      isAddress(a.payTo) &&
      getAddress(a.payTo) === getAddress(WORMHOLE_PAYEE),
  );
  if (!entry) {
    throw new WormholeError(
      'wormhole_payment_invalid',
      'Wormhole 402 has no USDG-on-Robinhood-Chain entry paying the expected Wormhole payee. Refusing to pay an unvalidated quote.',
    );
  }
  let amount: bigint;
  try {
    amount = BigInt(entry.amount ?? '0');
  } catch {
    throw new WormholeError('wormhole_payment_invalid', 'Wormhole 402 quoted a non-numeric amount.');
  }
  if (amount <= 0n) {
    throw new WormholeError('wormhole_payment_invalid', 'Wormhole 402 quoted a zero amount.');
  }
  if (amount > BigInt(maxSinglePaymentUsd6())) {
    throw new WormholeError(
      'wormhole_payment_invalid',
      `Wormhole 402 quoted $${(Number(amount) / 1e6).toFixed(4)}, above the $${maxSinglePaymentUsd6() / 1e6} single-payment bound. Refusing to pay it.`,
    );
  }
  return entry;
}

/** Sign one EIP-3009 USDG authorization from the dedicated payer wallet. */
async function signPayerAuthorization(entry: AcceptsEntry): Promise<{ signature: Hex; authorization: Record<string, string> }> {
  const key = (process.env.WORMHOLE_PAYER_KEY ?? '').trim();
  if (!key || !key.startsWith('0x')) {
    throw new WormholeError('wormhole_not_configured', 'WORMHOLE_PAYER_KEY is not set, so a Wormhole 402 cannot be paid. Verification is unavailable until it is configured.');
  }
  let account;
  try {
    account = privateKeyToAccount(key as Hex);
  } catch {
    throw new WormholeError('wormhole_not_configured', 'WORMHOLE_PAYER_KEY is not a valid private key.');
  }
  const now = Math.floor(Date.now() / 1_000);
  const nonce = `0x${randomBytes(32).toString('hex')}` as Hex;
  const authorization = {
    from: account.address,
    to: getAddress(entry.payTo as string),
    value: BigInt(entry.amount as string).toString(),
    validAfter: '0',
    validBefore: String(now + 120),
    nonce,
  };
  const signature = await account.signTypedData({
    domain: { name: USDG_EIP712.name, version: USDG_EIP712.version, chainId: X402_CHAIN_ID, verifyingContract: USDG_ADDRESS as `0x${string}` },
    types: {
      TransferWithAuthorization: [
        { name: 'from', type: 'address' },
        { name: 'to', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'validAfter', type: 'uint256' },
        { name: 'validBefore', type: 'uint256' },
        { name: 'nonce', type: 'bytes32' },
      ],
    },
    primaryType: 'TransferWithAuthorization',
    message: {
      from: authorization.from as `0x${string}`,
      to: authorization.to as `0x${string}`,
      value: BigInt(authorization.value),
      validAfter: 0n,
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce as Hex,
    },
  });
  return { signature, authorization };
}

function xPaymentHeader(entry: AcceptsEntry, signed: { signature: Hex; authorization: Record<string, string> }): string {
  return Buffer.from(
    JSON.stringify({
      x402Version: 2,
      accepted: entry,
      payload: { signature: signed.signature, authorization: signed.authorization },
    }),
    'utf8',
  ).toString('base64');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- POST /v1/verify

export type VerifyPaymentInput = WormholeVerifyRequest & {
  /** Polypad API key id, for the audit log only. */
  keyId?: string | null;
  /** Tool name for the audit log ('x402-settle' or 'polypad_verify_payment'). */
  tool?: string | null;
  /** Wallet the verify is for (per-wallet daily cap). Defaults to the payload's authorization.from. */
  wallet?: string | null;
};

type RawVerifyBody = {
  decision?: unknown;
  findings?: unknown;
  reason?: unknown;
  receipt?: unknown;
  signature?: unknown;
  policy?: unknown;
  billable?: unknown;
  code?: unknown;
  error?: unknown;
  accepts?: unknown;
  [k: string]: unknown;
};

function parseFindings(raw: unknown): WormholeVerifyResult['findings'] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object')
    .map((f) => ({
      code: typeof f.code === 'string' ? f.code : 'unknown',
      ...(typeof f.severity === 'string' ? { severity: f.severity } : {}),
      ...(typeof f.message === 'string' ? { message: f.message } : {}),
    }));
}

function parsePolicy(raw: unknown): WormholeVerifyResult['policy'] {
  if (!raw || typeof raw !== 'object') return undefined;
  const p = raw as Record<string, unknown>;
  const out: NonNullable<WormholeVerifyResult['policy']> = {};
  for (const k of ['decision', 'code', 'reason', 'approval_id', 'approve_url', 'conformance_decision'] as const) {
    if (typeof p[k] === 'string') out[k] = p[k] as string;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

async function postVerify(
  req: WormholeVerifyRequest,
  key: string,
  xPayment?: string,
): Promise<{ status: number; body: RawVerifyBody; retryAfterMs?: number }> {
  let res: Response;
  try {
    res = await fetch(verifyUrl(), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        ...(xPayment ? { 'x-payment': xPayment } : {}),
      },
      body: JSON.stringify({ network: req.network, quote: req.quote, payload: req.payload, ...(req.options ? { options: req.options } : {}) }),
      signal: AbortSignal.timeout(verifyTimeoutMs()),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new WormholeError('wormhole_unavailable', `Wormhole did not answer (${msg}).`);
  }
  let body: RawVerifyBody = {};
  try {
    body = (await res.json()) as RawVerifyBody;
  } catch {
    if (!res.ok) {
      throw new WormholeError('wormhole_unavailable', `Wormhole answered HTTP ${res.status} with an unreadable body.`);
    }
  }
  const retryAfter = res.headers.get('retry-after');
  const retryAfterMs = retryAfter ? Math.min(Number(retryAfter) * 1000 || 0, 60_000) : undefined;
  return { status: res.status, body, retryAfterMs };
}

function settleErrorFrom402(body: RawVerifyBody): { code: string; message: string } {
  const code =
    typeof body.code === 'string'
      ? body.code
      : typeof body.error === 'string'
        ? body.error
        : typeof (body.error as Record<string, unknown> | undefined)?.code === 'string'
          ? ((body.error as Record<string, unknown>).code as string)
          : 'insufficient_credit';
  return { code, message: `Wormhole 402 (${code}).` };
}

/**
 * POST /v1/verify with 402 pay-and-retry. Returns the parsed 200 body.
 * Throws WormholeError on every non-200 outcome the caller must handle
 * (unavailable / rate-limited / budget / payment-invalid).
 */
async function verifyWith402Retry(req: WormholeVerifyRequest, key: string, wallet: string | null): Promise<{ body: RawVerifyBody; paidUsd6?: number }> {
  const first = await postVerify(req, key);
  if (first.status === 200) return { body: first.body };
  if (first.status === 429) {
    throw new WormholeError('wormhole_rate_limited', 'Wormhole rate-limited the verify call.', { retryAfterMs: first.retryAfterMs });
  }
  if (first.status >= 500) {
    throw new WormholeError('wormhole_unavailable', `Wormhole answered HTTP ${first.status}.`);
  }
  if (first.status !== 402) {
    throw new WormholeError('wormhole_unavailable', `Wormhole answered HTTP ${first.status}.`);
  }
  // --- 402: read the quote, validate it, pay it, retry once ---
  const { code } = settleErrorFrom402(first.body);
  if (code === 'payment_invalid') {
    throw new WormholeError('wormhole_payment_invalid', 'Wormhole 402 payment_invalid: stop and inspect the finding codes.');
  }
  if (code === 'payment_pending') {
    // A top-up from an earlier payment is still confirming — retry the
    // ORIGINAL request bare after a backoff before paying anything new.
    await sleep(1000);
    const pendingRetry = await postVerify(req, key);
    if (pendingRetry.status === 200) return { body: pendingRetry.body };
    if (pendingRetry.status !== 402) {
      if (pendingRetry.status === 429) throw new WormholeError('wormhole_rate_limited', 'Wormhole rate-limited the verify retry.', { retryAfterMs: pendingRetry.retryAfterMs });
      throw new WormholeError('wormhole_unavailable', `Wormhole answered HTTP ${pendingRetry.status} on the payment_pending retry.`);
    }
    // Still 402 after the wait: fall through and pay the quoted amount.
  }
  const entry = pickPayable402Entry(first.body.accepts);
  const quotedUsd6 = Number(BigInt(entry.amount as string));
  // Monthly cap is checked BEFORE any 402 payment is signed.
  const budgetCheck = checkWormholeBudget({ wallet, projectedCostUsd6: quotedUsd6 });
  if (!budgetCheck.ok) {
    throw new WormholeError('wormhole_budget_exceeded', budgetCheck.reason ?? 'Wormhole verify budget exceeded.');
  }
  const signed = await signPayerAuthorization(entry);
  const header = xPaymentHeader(entry, signed);
  const retry = await postVerify(req, key, header);
  if (retry.status === 200) return { body: retry.body, paidUsd6: quotedUsd6 };
  if (retry.status === 402) {
    const again = settleErrorFrom402(retry.body);
    if (again.code === 'payment_pending') {
      // Retry the SAME signed payment with backoff; never generate a second payment.
      await sleep(1000);
      const againRetry = await postVerify(req, key, header);
      if (againRetry.status === 200) return { body: againRetry.body, paidUsd6: quotedUsd6 };
    }
    // The retry 402d again: fail open upstream (settle) / surface upstream (tools).
    throw new WormholeError('wormhole_unavailable', `Wormhole 402 persisted after paying the quoted amount (${again.code}).`);
  }
  if (retry.status === 429) {
    throw new WormholeError('wormhole_rate_limited', 'Wormhole rate-limited the verify retry.', { retryAfterMs: retry.retryAfterMs });
  }
  throw new WormholeError('wormhole_unavailable', `Wormhole answered HTTP ${retry.status} on the paid retry.`);
}

/**
 * The hosted verify call. Cache-first, budget-checked, 402 pay-and-retry,
 * receipt-signature verified. Never throws for a Wormhole DECISION
 * (refuse/abstain/needs_approval come back as results); throws WormholeError
 * only when no verdict could be obtained at all.
 */
export async function verifyPaymentWormhole(input: VerifyPaymentInput): Promise<WormholeVerifyResult> {
  const req: WormholeVerifyRequest = {
    network: input.network,
    quote: input.quote,
    payload: input.payload,
    ...(input.options ? { options: input.options } : {}),
  };
  const wallet =
    input.wallet ??
    ((): string | null => {
      const p = input.payload as Record<string, unknown> | undefined;
      const auth = p?.authorization as Record<string, unknown> | undefined;
      return typeof auth?.from === 'string' ? (auth.from as string) : null;
    })();
  if (!req.network || typeof req.network !== 'string' || !req.quote || typeof req.quote !== 'object' || !req.payload) {
    throw new WormholeError('wormhole_invalid_response', 'verify needs network, quote, and payload.', { transient: false });
  }
  const key = apiKey();
  if (!key) {
    throw new WormholeError('wormhole_not_configured', 'WORMHOLE_API_KEY is not set.');
  }
  const budgetCheck = checkWormholeBudget({ wallet });
  if (!budgetCheck.ok) {
    throw new WormholeError('wormhole_budget_exceeded', budgetCheck.reason ?? 'Wormhole verify budget exceeded.');
  }
  const digest = wormholeRequestDigest(req);
  const cached = await lookupCachedVerdict(digest);
  if (cached) return cached;

  const { body, paidUsd6 } = await verifyWith402Retry(req, key, wallet);
  const decisionRaw = typeof body.decision === 'string' ? body.decision : '';
  const decision = (['allow', 'refuse', 'abstain', 'needs_approval'] as const).includes(decisionRaw as WormholeDecision)
    ? (decisionRaw as WormholeDecision)
    : null;
  if (!decision) {
    throw new WormholeError('wormhole_invalid_response', `Wormhole returned an unknown decision: ${decisionRaw.slice(0, 40) || '(none)'}.`);
  }
  const receipt = (body.receipt && typeof body.receipt === 'object' ? (body.receipt as WormholeReceipt) : undefined) ?? undefined;
  const signature = typeof body.signature === 'string' ? body.signature : undefined;
  const receiptCheck = receipt && signature ? verifyWormholeReceipt(receipt, signature) : { valid: false, reason: 'receipt or signature missing' };
  const digestMatches = receipt ? receiptMatchesRequest(receipt, req) : false;
  const findings = parseFindings(body.findings);
  if (typeof body.reason === 'string' && body.reason && findings.length === 0) {
    findings.push({ code: 'wormhole_reason', message: body.reason });
  }
  const costUsd6 = paidUsd6 ?? (body.billable === true ? WORMHOLE_LIVE_PRICE_USD6 : 0);
  const result: WormholeVerifyResult = {
    decision,
    findings,
    ...(typeof body.reason === 'string' && body.reason ? { reason: body.reason } : {}),
    ...(parsePolicy(body.policy) ? { policy: parsePolicy(body.policy) } : {}),
    ...(receipt ? { receipt } : {}),
    ...(signature ? { signature } : {}),
    receiptVerified: receiptCheck.valid,
    receiptDigestMatches: digestMatches,
    requestDigest: digest,
    costUsd6,
    cached: false,
    ...(paidUsd6 !== undefined ? { paidUsd6 } : {}),
  };
  noteSpend(costUsd6, wallet);
  storeCachedVerdict(digest, result);
  logWormholeVerify({
    requestDigest: digest,
    decision,
    codes: findings.map((f) => f.code),
    costUsd6,
    keyId: input.keyId ?? null,
    wallet,
    tool: input.tool ?? 'polypad_verify_payment',
    receiptSignature: signature ?? null,
    receipt: receipt ?? null,
  });
  return result;
}

// ---------------------------------------------------------------- settle-path gate (§2.2, BLOCK mode, fail open on outage)

export type SettleGateResult =
  | { action: 'settle'; wormhole: { status: 'disabled' | 'verified' | 'unavailable'; decision?: string; requestDigest?: string; code?: string; reason?: string } }
  | {
      action: 'refuse';
      wormhole: { status: 'refused'; decision: string; codes: string[]; reason?: string; receiptVerified: boolean; receiptDigestMatches: boolean; requestDigest?: string };
    };

/**
 * The x402 settle hook: call AFTER Polypad's own verifyPayment() passed and
 * BEFORE settlePayment(). BLOCK mode: allow only proceeds with a valid,
 * digest-matching receipt; refuse / abstain / needs_approval all refuse.
 * Any Wormhole-side failure (down, timeout, 5xx, 429, 402 that cannot be
 * paid, budget cap, missing key) FAILS OPEN — Polypad's own verification
 * already passed, and a second opinion's outage must not block Polypad's
 * own revenue. Every outcome is logged to WormholeVerifyLog.
 */
export async function applyWormholeSettleGate(input: {
  network: string;
  quote: unknown;
  payload: unknown;
  keyId?: string | null;
}): Promise<SettleGateResult> {
  if (!wormholeEnabled()) return { action: 'settle', wormhole: { status: 'disabled' } };
  let digest: string | null = null;
  try {
    digest = wormholeRequestDigest({ network: input.network, quote: input.quote, payload: input.payload });
  } catch {
    digest = null;
  }
  const failOpen = (code: string, reason: string): SettleGateResult => {
    if (digest) {
      logWormholeVerify({
        requestDigest: digest,
        decision: 'unavailable',
        codes: [code],
        costUsd6: 0,
        keyId: input.keyId ?? null,
        wallet: null,
        tool: 'x402-settle',
        receiptSignature: null,
        receipt: null,
      });
    }
    return { action: 'settle', wormhole: { status: 'unavailable', code, reason } };
  };
  try {
    const v = await verifyPaymentWormhole({
      network: input.network,
      quote: input.quote,
      payload: input.payload,
      keyId: input.keyId ?? null,
      tool: 'x402-settle',
    });
    if (v.decision === 'allow') {
      // Strict receipt enforcement (Jon, Nov 28): an allow without a valid,
      // digest-matching receipt is treated as a refuse — the signature is
      // the point of the second opinion.
      if (!v.receipt || !v.signature || !v.receiptVerified || !v.receiptDigestMatches) {
        const reason = !v.receipt
          ? 'Wormhole allowed the payment but returned no signed receipt.'
          : !v.receiptVerified
            ? 'Wormhole allowed the payment but its receipt signature did not verify.'
            : 'Wormhole allowed the payment but its receipt does not bind to this exact request (request_digest mismatch).';
        return {
          action: 'refuse',
          wormhole: { status: 'refused', decision: 'allow', codes: ['receipt_unverified'], reason, receiptVerified: v.receiptVerified, receiptDigestMatches: v.receiptDigestMatches, requestDigest: v.requestDigest },
        };
      }
      return { action: 'settle', wormhole: { status: 'verified', decision: 'allow', requestDigest: v.requestDigest } };
    }
    // BLOCK mode: refuse, abstain, and needs_approval all refuse. There is
    // no headless operator-approval path in MCP, so needs_approval cannot
    // proceed here either.
    const reason =
      v.reason ??
      (v.decision === 'refuse'
        ? 'Wormhole refused this payment.'
        : v.decision === 'needs_approval'
          ? 'Wormhole needs a human approval for this payment (see policy.approve_url).'
          : 'Wormhole could not complete the check (abstain), which is not permission.');
    return {
      action: 'refuse',
      wormhole: {
        status: 'refused',
        decision: v.decision,
        codes: v.findings.map((f) => f.code),
        reason,
        receiptVerified: v.receiptVerified,
        receiptDigestMatches: v.receiptDigestMatches,
        requestDigest: v.requestDigest,
      },
    };
  } catch (err) {
    if (err instanceof WormholeError) return failOpen(err.code, err.message);
    return failOpen('wormhole_error', err instanceof Error ? err.message : 'Wormhole check failed unexpectedly.');
  }
}

// ---------------------------------------------------------------- delivery check (LOCAL — Wormhole's verify_delivery is offline)

const MAX_DELIVERY_BODY_BYTES = 32 * 1024 * 1024;

export type DeliveryResponseInput = {
  status: unknown;
  contentType?: unknown;
  bodyText?: unknown;
  bodyBase64?: unknown;
};

export type DeliveryReceipt = {
  v: 1;
  decision: WormholeDecision;
  codes: string[];
  resource_digest: string | null;
  byte_len: number | null;
  http_status: number;
  content_type: string | null;
  request_digest: string | null;
  issued_at: string | null;
};

export type DeliveryResult = {
  decision: WormholeDecision;
  findings: { code: string; severity: string; message: string; expected?: string; actual?: string }[];
  reason?: string;
  receipt: DeliveryReceipt;
};

function mediaType(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.split(';')[0]?.trim().toLowerCase();
  return t ? t : null;
}

function deliveryReceipt(decision: WormholeDecision, findings: DeliveryResult['findings'], status: number, contentType: string | null, bytes: Uint8Array | null, requestDigest: string | null): DeliveryReceipt {
  return {
    v: 1,
    decision,
    codes: [...new Set(findings.map((f) => f.code))].sort(),
    resource_digest: bytes === null ? null : createHash('sha256').update(bytes).digest('hex'),
    byte_len: bytes === null ? null : bytes.length,
    http_status: status,
    content_type: contentType,
    request_digest: requestDigest,
    issued_at: new Date().toISOString(),
  };
}

/** Canonical delivery-receipt string (same shape as Wormhole's canonicalDeliveryReceipt). No signature: the local check has no server key. */
export function canonicalDeliveryReceipt(r: DeliveryReceipt): string {
  return JSON.stringify({
    v: r.v,
    decision: r.decision,
    codes: r.codes,
    resource_digest: r.resource_digest,
    byte_len: r.byte_len,
    http_status: r.http_status,
    content_type: r.content_type,
    request_digest: r.request_digest,
    issued_at: r.issued_at,
  });
}

/** Offline replay: does this receipt describe these exact bytes? */
export function deliveryMatches(receipt: DeliveryReceipt, body: Uint8Array): boolean {
  if (receipt.resource_digest === null) return false;
  const recomputed = createHash('sha256').update(body).digest('hex');
  const a = Buffer.from(recomputed, 'utf8');
  const b = Buffer.from(receipt.resource_digest, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Did the paid request deliver what the quote promised? Local, offline, no
 * Wormhole call and no cost — the same X402-401..406 rules as Wormhole's
 * inspectDelivery. Any critical finding refuses. Note: unlike Wormhole's
 * own server, textual bodies are NOT scanned for prompt injection here in
 * v1 (their quote-text scanner was not ported); treat paid content as
 * untrusted text regardless of this verdict.
 */
export function verifyDeliveryWormhole(input: {
  quote: Record<string, unknown>;
  response: DeliveryResponseInput;
  requestDigest?: string | null;
}): DeliveryResult {
  const { quote, response } = input;
  const requestDigest = typeof input.requestDigest === 'string' ? input.requestDigest : null;
  const status = response.status;
  if (!Number.isInteger(status) || (status as number) < 100 || (status as number) > 599) {
    const receipt = deliveryReceipt('abstain', [], 0, mediaType(response.contentType), null, requestDigest);
    return { decision: 'abstain', findings: [], reason: 'response status is not a readable HTTP status', receipt };
  }
  const statusNum = status as number;
  let bytes: Uint8Array | null = null;
  if (typeof response.bodyBase64 === 'string') {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(response.bodyBase64)) {
      const receipt = deliveryReceipt('abstain', [], statusNum, mediaType(response.contentType), null, requestDigest);
      return { decision: 'abstain', findings: [], reason: 'body is not decodable base64', receipt };
    }
    bytes = Uint8Array.from(Buffer.from(response.bodyBase64, 'base64'));
  } else if (typeof response.bodyText === 'string') {
    bytes = new TextEncoder().encode(response.bodyText);
  }
  if (bytes !== null && bytes.length > MAX_DELIVERY_BODY_BYTES) {
    const receipt = deliveryReceipt('abstain', [], statusNum, mediaType(response.contentType), null, requestDigest);
    return { decision: 'abstain', findings: [], reason: `body exceeds ${MAX_DELIVERY_BODY_BYTES} bytes — refusing to half-judge a truncated delivery`, receipt };
  }
  const contentType = mediaType(response.contentType);
  const findings: DeliveryResult['findings'] = [];
  if (statusNum === 402) {
    findings.push({
      code: 'X402-402',
      severity: 'critical',
      message: 'the server answered 402 again AFTER payment — a request to pay a second time for the same resource. Do not pay again without the operator.',
      actual: 'HTTP 402',
    });
  } else if (statusNum >= 400) {
    findings.push({
      code: 'X402-401',
      severity: 'critical',
      message: 'the payment settled and the resource was refused — paid-but-denied. The quote was for the resource, not for the attempt',
      actual: `HTTP ${statusNum}`,
    });
  }
  const delivered = statusNum >= 200 && statusNum < 300;
  const quoted = mediaType(quote.mimeType ?? null);
  if (delivered && quoted !== null && contentType !== null && contentType !== quoted) {
    findings.push({
      code: 'X402-403',
      severity: 'critical',
      message: 'delivered content-type contradicts what the quote promised — the bytes may be an error page, a decoy, or the wrong resource entirely',
      expected: quoted,
      actual: contentType,
    });
  }
  if (delivered && bytes !== null && bytes.length === 0) {
    findings.push({
      code: 'X402-404',
      severity: 'critical',
      message: 'a successful status delivered zero bytes — paid for nothing',
      actual: '0 bytes',
    });
  }
  const isJson = (t: string | null) => t !== null && (t === 'application/json' || t.endsWith('+json'));
  if (delivered && bytes !== null && bytes.length > 0 && (isJson(quoted) || isJson(contentType))) {
    try {
      JSON.parse(new TextDecoder('utf-8', { fatal: false }).decode(bytes));
    } catch {
      findings.push({
        code: 'X402-406',
        severity: 'critical',
        message: (isJson(quoted)
          ? 'the quote promised JSON and the delivered body does not parse — '
          : 'the response declared JSON and the delivered body does not parse — ') + 'whatever arrived, it is not the quoted resource',
      });
    }
  }
  const decision: WormholeDecision = findings.some((f) => f.severity === 'critical') ? 'refuse' : 'allow';
  return { decision, findings, receipt: deliveryReceipt(decision, findings, statusNum, contentType, bytes, requestDigest) };
}
