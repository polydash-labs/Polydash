import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { nextRunAt, type RoutineRecord, type RoutineRunRecord, type RoutineRunStatus, type RoutineSchedule } from "./routines.ts";
import type { BrokerCard } from "./broker-cards.ts";

/**
 * Account, ciphertext, and Polyagent credits storage.
 *
 * The memory store is for tests and for `next dev` before a database is set.
 * It lives in one process. Production on Vercel needs POLYAGENT_DATABASE_URL
 * or DATABASE_URL (Neon is the recommended Postgres). The server never decrypts.
 *
 * Credits (docs/polyagent-credits.md, v1): off-chain USD-cent ledger on this
 * same Postgres. Balances are integer cents. A payment is uniquely keyed by
 * (chain_id, tx_hash, log_index); the payment row, the ledger row, and the
 * balance update commit in one database transaction. Polyagent credits are a
 * separate ledger from Polypad's PolyCredit* tables and from X402_PAY_TO.
 */

export interface AccountUser {
  id: string;
  /** Nullable: a wallet-only user (Privy, no email) has no email yet. */
  email: string | null;
  syncSalt: string;
  createdAt: number;
  privyUserId?: string | null;
}

export interface CipherRow {
  collection: string;
  id: string;
  nonce: string;
  ciphertext: string;
  updatedAt: number;
}

/**
 * A version that lost a sync write. The server never throws a version
 * away: whichever side of a write loses is kept here, encrypted exactly
 * as the client sent it, so the owner can read it back with their sync
 * passphrase. Pull returns conflicts alongside blobs; push reports how
 * many this batch created.
 */
export interface ConflictRow {
  collection: string;
  id: string;
  nonce: string;
  ciphertext: string;
  /** updatedAt of the losing version. */
  updatedAt: number;
  /** updatedAt of the version that won. */
  supersededByUpdatedAt: number;
  /** Server time the conflict was recorded. */
  recordedAt: number;
}

export type PutBlobOutcome = "stored" | "kept-newer";

export interface PutBlobResult {
  outcome: PutBlobOutcome;
  /** Metadata for the version that lost this write, if one was kept. */
  conflict?: { collection: string; id: string; updatedAt: number; supersededByUpdatedAt: number };
}

export function conflictMeta(row: ConflictRow): PutBlobResult["conflict"] {
  return { collection: row.collection, id: row.id, updatedAt: row.updatedAt, supersededByUpdatedAt: row.supersededByUpdatedAt };
}

/**
 * Conflict rule, shared by the memory and Postgres stores.
 *
 * Last write wins by updatedAt decides which version is live, but the
 * losing version is kept as a conflict row — never silently discarded.
 * - No existing row: store it.
 * - Identical blob (same nonce + ciphertext): store it, no conflict —
 *   the content is the same, so nothing was lost.
 * - Same updatedAt, different ciphertext: the incoming version wins
 *   (the old tie-break) and NO conflict is recorded. A re-push of an
 *   unchanged record re-encrypts it with a fresh nonce, so the server
 *   cannot tell "same content, new encryption" from a simultaneous
 *   edit at the same millisecond — and recording one would flood the
 *   conflict log on every mobile sync, which re-pushes everything.
 * - Incoming newer: store it, keep the displaced row as a conflict.
 * - Incoming older: keep the live row, keep the incoming row as a
 *   conflict. The pushing client learns about it from the push
 *   response; every client learns about it on pull.
 */
export function resolveBlobWrite(
  existing: CipherRow | null,
  incoming: CipherRow,
  now = Date.now(),
): { outcome: PutBlobOutcome; conflict?: ConflictRow } {
  if (!existing) return { outcome: "stored" };
  if (existing.nonce === incoming.nonce && existing.ciphertext === incoming.ciphertext) return { outcome: "stored" };
  if (incoming.updatedAt === existing.updatedAt) return { outcome: "stored" };
  if (incoming.updatedAt > existing.updatedAt) {
    return {
      outcome: "stored",
      conflict: { ...existing, supersededByUpdatedAt: incoming.updatedAt, recordedAt: now },
    };
  }
  return {
    outcome: "kept-newer",
    conflict: { ...incoming, supersededByUpdatedAt: existing.updatedAt, recordedAt: now },
  };
}

export type LedgerKind = "topup" | "bonus" | "trial" | "reserve" | "spend" | "release" | "adjust";

export interface CreditAccount {
  userId: string;
  balanceCents: number;
  trialGrantedAt: number | null;
}

export interface CreditLedgerRow {
  id: string;
  userId: string;
  kind: LedgerKind;
  amountCents: number;
  balanceAfterCents: number;
  paymentId: string | null;
  requestId: string | null;
  createdAt: number;
}

export type PaymentStatus = "pending" | "credited" | "unmatched" | "flagged";

export interface PaymentRow {
  id: string;
  chainId: number;
  txHash: string;
  logIndex: number;
  userId: string | null;
  asset: string;
  amountRaw: string;
  amountCents: number | null;
  priceUsd: string | null;
  blockNumber: number;
  status: PaymentStatus;
  reason: string | null;
  createdAt: number;
}

export interface WalletRow {
  userId: string;
  address: string;
  linkedAt: number;
}

export interface PriceReading {
  recordedAt: number;
  sqrtPriceX96: string;
  ethUsd: number;
}

export interface AdminStats {
  outstandingCents: number;
  spentCents: number;
  creditedByKind: Record<string, number>;
  /** Settled hosted API calls, from polyagent_hosted_requests. */
  usage: HostedUsageTotals;
}

/** What kind of hosted API call a usage row is. "chat" covers the JSON
 *  and streaming chat turns (search rides inside the chat row);
 *  "tool" is one read-only Polypad tool call from a hosted turn;
 *  "realtime" is one hands-free voice session (billed per minute). */
export type HostedCallKind = "chat" | "transcribe" | "speak" | "image" | "tool" | "realtime";

/** Per-call usage detail, recorded at settle time. Token counts are
 *  null where the call is not token-metered (voice and image bill a
 *  flat or duration price, not tokens). */
export interface HostedCallUsage {
  kind: HostedCallKind;
  model: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cachedTokens?: number | null;
  /** Web search calls inside a chat turn (0 when no search ran). */
  searchCalls?: number | null;
}

/** One settled hosted API call, as the usage view shows it. */
export interface HostedCallRow extends HostedCallUsage {
  requestId: string;
  userId: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  searchCalls: number | null;
  costCents: number;
  status: "settled";
  createdAt: number;
}

export interface HostedUsageTotals {
  calls: number;
  costCents: number;
  inputTokens: number;
  outputTokens: number;
  byModel: Array<{ model: string; calls: number; costCents: number }>;
  byKind: Array<{ kind: HostedCallKind; calls: number; costCents: number }>;
}

export interface AccountStore {
  putUser(user: AccountUser): Promise<void>;
  getUserByEmail(email: string): Promise<AccountUser | null>;
  getUserById(id: string): Promise<AccountUser | null>;
  getUserByPrivy(privyUserId: string): Promise<AccountUser | null>;
  setUserPrivyId(userId: string, privyUserId: string): Promise<void>;
  putCode(row: { hash: string; email: string; expiresAt: number }): Promise<void>;
  takeCode(hash: string, now: number): Promise<{ email: string } | null>;
  /** DB-backed magic-link rate limit. Returns false when the email already
   *  used 5 codes in the past hour (the request must be rejected with 429). */
  recordCodeRequest(email: string, now: number): Promise<boolean>;
  putSession(row: { hash: string; userId: string; expiresAt: number }): Promise<void>;
  getSession(hash: string, now: number): Promise<{ userId: string; email: string | null; syncSalt: string } | null>;
  deleteSession(hash: string): Promise<void>;
  putOauthState(row: { hash: string; expiresAt: number }): Promise<void>;
  takeOauthState(hash: string, now: number): Promise<boolean>;
  putBlob(userId: string, row: CipherRow, now?: number): Promise<PutBlobResult>;
  listBlobs(userId: string, since: number): Promise<CipherRow[]>;
  /** Losing versions kept by resolveBlobWrite, most recent first (cap 100). */
  listConflicts(userId: string): Promise<ConflictRow[]>;
  /**
   * Delete one kept conflict row — the owner chose the live version
   * (see POST /api/sync/conflicts/cleanup, action "keep-live").
   * Returns false when no such row exists.
   */
  deleteConflict(userId: string, collection: string, id: string, updatedAt: number): Promise<boolean>;
  /**
   * Promote a kept conflict row to the live blob — the owner chose the
   * losing version (action "restore"). The displaced live version, if
   * any and different, is kept as a new conflict row, so a restore
   * never silently drops a version either. Returns false when no such
   * conflict row exists.
   */
  restoreConflict(userId: string, collection: string, id: string, updatedAt: number, now?: number): Promise<boolean>;
  /**
   * Delete stale conflict rows: recorded before `now - olderThanMs`
   * (only when olderThanMs > 0), or superseded — the live row has
   * since moved past the version that beat them
   * (live.updatedAt > supersededByUpdatedAt), so the loser is doubly
   * stale. Returns how many rows were removed.
   */
  cleanupStaleConflicts(userId: string, olderThanMs: number, now?: number): Promise<number>;
  deleteCollection(userId: string, collection: string): Promise<void>;

  // --- Hosted routines (lib/routines.ts) ---
  createRoutine(input: { userId: string; name: string; prompt: string; schedule: RoutineSchedule; research?: boolean; emailResults?: boolean; now: number }): Promise<RoutineRecord>;
  listRoutines(userId: string): Promise<RoutineRecord[]>;
  getRoutine(userId: string, id: string): Promise<RoutineRecord | null>;
  /** Patch any subset; returns null when the routine does not exist. */
  updateRoutine(userId: string, id: string, patch: Partial<Pick<RoutineRecord, "name" | "prompt" | "schedule" | "research" | "emailResults" | "enabled" | "paused" | "consecutiveFailures" | "lastRunAt" | "nextRunAt">> & { updatedAt?: number }): Promise<RoutineRecord | null>;
  /** Deletes the routine and its run history. */
  deleteRoutine(userId: string, id: string): Promise<void>;
  createRoutineRun(input: { routineId: string; userId: string; status: RoutineRunStatus; needsApproval: boolean; resultText: string | null; note: string | null; costCents: number; balanceAfterCents: number | null; startedAt: number; finishedAt: number }): Promise<RoutineRunRecord>;
  /** Runs for one routine, newest first. */
  listRoutineRuns(userId: string, routineId: string, limit?: number): Promise<RoutineRunRecord[]>;
  /** Runs across all of a user's routines, newest first (the inbox feed). */
  listRecentRoutineRuns(userId: string, limit?: number): Promise<RoutineRunRecord[]>;
  /**
   * Claim due routines for one cron tick, across all users. Each claimed
   * routine has its nextRunAt advanced to the following occurrence, so a
   * second concurrent tick cannot claim the same routine twice. Returns
   * the claimed routines, earliest first.
   */
  claimDueRoutines(now: number, limit: number): Promise<RoutineRecord[]>;

  // --- Credits v1 ---
  getCreditAccount(userId: string): Promise<CreditAccount | null>;
  ensureCreditAccount(userId: string): Promise<CreditAccount>;
  /** Insert a payment + ledger rows + balance update in ONE transaction.
   *  If the (chain_id, tx_hash, log_index) key already exists, returns the
   *  existing payment with credited=false and changes nothing (replay-safe). */
  creditPayment(input: {
    chainId: number;
    txHash: string;
    logIndex: number;
    userId: string | null;
    asset: string;
    amountRaw: string;
    amountCents: number | null;
    priceUsd: string | null;
    blockNumber: number;
    status: PaymentStatus;
    reason?: string | null;
    bonusCents?: number;
    now: number;
  }): Promise<{ payment: PaymentRow; credited: boolean }>;
  getPayment(chainId: number, txHash: string, logIndex: number): Promise<PaymentRow | null>;
  /** Re-credit a payment row recorded non-credited (pending, or unmatched
   *  for a recoverable reason) once its conditions now hold: UPDATE the
   *  row to credited + ledger rows + balance update in ONE transaction.
   *  Guarded by status != 'credited', so a second call is a no-op
   *  returning the credited payment with credited=false. No audit row:
   *  no admin acted — the topup ledger row is the record. */
  recreditPayment(paymentId: string, userId: string, amountCents: number, priceUsd: string | null, bonusCents: number, now: number): Promise<{ payment: PaymentRow; credited: boolean }>;
  getPaymentById(id: string): Promise<PaymentRow | null>;
  listPayments(limit?: number): Promise<PaymentRow[]>;
  /** Admin attach: credit an unmatched payment to a user. Same unique key, so
   *  a second attach is a no-op returning the existing credited payment.
   *  Writes an audit ledger row (kind "adjust") recording the admin action. */
  attachPayment(paymentId: string, userId: string, adminId: string, amountCents: number, now: number): Promise<{ payment: PaymentRow; credited: boolean }>;
  flagPayment(paymentId: string, reason: string): Promise<void>;
  linkWallet(userId: string, address: string, now: number): Promise<boolean>;
  getWallets(userId: string): Promise<WalletRow[]>;
  getWalletOwner(address: string): Promise<string | null>;
  putWalletNonce(address: string, nonce: string, expiresAt: number): Promise<void>;
  takeWalletNonce(address: string, now: number): Promise<string | null>;
  recordPriceReading(reading: PriceReading): Promise<void>;
  listPriceReadings(sinceMs: number): Promise<PriceReading[]>;
  /** Conditional reserve: decrements only when balance >= reserveCents.
   *  Returns ok=false (and does NOT call OpenAI) when no row updates. */
  reserveCredits(userId: string, requestId: string, reserveCents: number, now: number): Promise<{ ok: boolean; balanceAfterCents: number }>;
  /** Settle: debit actual cost, release the rest of the reserve.
   *  When `usage` is given, the settled call is recorded on the
   *  hosted_requests row (kind, model, tokens, search calls, cost) so
   *  it shows up in the usage view — the recording rides in the same
   *  transaction as the debit, never as a separate write. */
  settleCredits(userId: string, requestId: string, actualCents: number, reserveCents: number, now: number, usage?: HostedCallUsage): Promise<{ ok: boolean; balanceAfterCents: number }>;
  releaseReserve(userId: string, requestId: string, reserveCents: number, now: number): Promise<void>;
  /** Release reserves still unsettled after `olderThanMs` (the serverless
   *  instance died mid-reply before settle/release could run, so the hold
   *  would otherwise sit on the balance forever). Returns how many
   *  reserves were released and the total cents returned. Idempotent:
   *  a settled reserve is never touched, and a late settle after a sweep
   *  no-ops because the row is already settled. */
  sweepStaleReserves(olderThanMs: number, now: number): Promise<{ released: number; cents: number }>;
  /** Log one successful read-only Polypad tool call from a hosted turn.
   *  Tool calls are free, so the row costs 0 — it is a record of the
   *  call, not a charge. A failed or refused tool is not recorded. */
  recordHostedToolCall(userId: string, toolName: string, now: number): Promise<void>;
  /** Settled hosted API calls for one user, newest first. */
  listHostedCalls(userId: string, limit?: number): Promise<HostedCallRow[]>;
  /** All-time usage totals for one user. */
  hostedUsageTotals(userId: string): Promise<Omit<HostedUsageTotals, "byModel" | "byKind">>;
  /** Trial grant, once per user. Returns false when already granted. */
  grantTrial(userId: string, cents: number, now: number): Promise<boolean>;
  totalBonusCents(userId: string): Promise<number>;
  listLedger(userId: string, limit?: number): Promise<CreditLedgerRow[]>;
  adminStats(): Promise<AdminStats>;
  /**
   * Broker cards, server-side (Phase 3): a card the user may sign is
   * stored under their account before signing, so approval, prepare,
   * and receipt verification all read the server's copy — amounts and
   * recipients can never be edited by the client at signing time.
   */
  putBrokerCard(userId: string, card: BrokerCard, now: number): Promise<void>;
  getBrokerCard(userId: string, cardId: string): Promise<BrokerCard | null>;
  /** Recent stored cards, newest first (daily-cap accounting). */
  listBrokerCards(userId: string, limit?: number): Promise<BrokerCard[]>;
  /**
   * Serialize a short check-and-reserve critical section per user
   * (daily-cap accounting). Postgres: transaction-scoped advisory
   * lock, so it holds across serverless instances. Memory: promise
   * chain. Keep fn short — never hold across a network transfer.
   */
  withBrokerCardLock<T>(userId: string, fn: () => Promise<T>): Promise<T>;
}

export class MemoryAccountStore implements AccountStore {
  users = new Map<string, AccountUser>();
  codes = new Map<string, { email: string; expiresAt: number }>();
  codeRequests = new Map<string, number[]>();
  sessions = new Map<string, { userId: string; expiresAt: number }>();
  states = new Map<string, { expiresAt: number }>();
  blobs = new Map<string, CipherRow & { userId: string }>();
  conflicts: Array<ConflictRow & { userId: string }> = [];
  creditAccounts = new Map<string, CreditAccount>();
  ledger: CreditLedgerRow[] = [];
  payments = new Map<string, PaymentRow>();
  wallets = new Map<string, WalletRow>();
  walletNonces = new Map<string, { nonce: string; expiresAt: number }>();
  priceReadings: PriceReading[] = [];
  hostedRequests = new Map<string, { userId: string; reserveCents: number; settled: boolean; usage?: HostedCallUsage; costCents?: number; createdAt: number }>();
  routines = new Map<string, RoutineRecord>();
  routineRuns: RoutineRunRecord[] = [];
  brokerCards = new Map<string, BrokerCard>();

  async putUser(user: AccountUser): Promise<void> {
    this.users.set(user.id, user);
  }

  async getUserByEmail(email: string): Promise<AccountUser | null> {
    for (const user of this.users.values()) if (user.email === email) return user;
    return null;
  }

  async getUserById(id: string): Promise<AccountUser | null> {
    return this.users.get(id) ?? null;
  }

  async getUserByPrivy(privyUserId: string): Promise<AccountUser | null> {
    for (const user of this.users.values()) if (user.privyUserId === privyUserId) return user;
    return null;
  }

  async setUserPrivyId(userId: string, privyUserId: string): Promise<void> {
    const user = this.users.get(userId);
    if (user) this.users.set(userId, { ...user, privyUserId });
  }

  async putCode(row: { hash: string; email: string; expiresAt: number }): Promise<void> {
    this.codes.set(row.hash, { email: row.email, expiresAt: row.expiresAt });
  }

  async takeCode(hash: string, now: number): Promise<{ email: string } | null> {
    const row = this.codes.get(hash);
    this.codes.delete(hash);
    if (!row || row.expiresAt <= now) return null;
    return { email: row.email };
  }

  async recordCodeRequest(email: string, now: number): Promise<boolean> {
    const windowStart = now - 60 * 60 * 1000;
    const stamps = (this.codeRequests.get(email) ?? []).filter((stamp) => stamp > windowStart);
    if (stamps.length >= 5) {
      this.codeRequests.set(email, stamps);
      return false;
    }
    stamps.push(now);
    this.codeRequests.set(email, stamps);
    return true;
  }

  async putSession(row: { hash: string; userId: string; expiresAt: number }): Promise<void> {
    this.sessions.set(row.hash, { userId: row.userId, expiresAt: row.expiresAt });
  }

  async getSession(hash: string, now: number): Promise<{ userId: string; email: string | null; syncSalt: string } | null> {
    const row = this.sessions.get(hash);
    if (!row || row.expiresAt <= now) return null;
    const user = await this.getUserById(row.userId);
    if (!user) return null;
    return { userId: user.id, email: user.email, syncSalt: user.syncSalt };
  }

  async deleteSession(hash: string): Promise<void> {
    this.sessions.delete(hash);
  }

  async putOauthState(row: { hash: string; expiresAt: number }): Promise<void> {
    this.states.set(row.hash, { expiresAt: row.expiresAt });
  }

  async takeOauthState(hash: string, now: number): Promise<boolean> {
    const row = this.states.get(hash);
    this.states.delete(hash);
    return Boolean(row && row.expiresAt > now);
  }

  async putBlob(userId: string, row: CipherRow, now = Date.now()): Promise<PutBlobResult> {
    const key = `${userId}\n${row.collection}\n${row.id}`;
    const current = this.blobs.get(key) ?? null;
    const decision = resolveBlobWrite(current ? { ...current } : null, row, now);
    if (decision.outcome === "stored") this.blobs.set(key, { ...row, userId });
    if (decision.conflict) {
      const already = this.conflicts.some(
        (item) => item.userId === userId && item.collection === decision.conflict!.collection && item.id === decision.conflict!.id
          && item.updatedAt === decision.conflict!.updatedAt && item.nonce === decision.conflict!.nonce,
      );
      if (!already) this.conflicts.push({ ...decision.conflict, userId });
    }
    return { outcome: decision.outcome, conflict: decision.conflict ? conflictMeta(decision.conflict) : undefined };
  }

  async listBlobs(userId: string, since: number): Promise<CipherRow[]> {
    return [...this.blobs.values()]
      .filter((row) => row.userId === userId && row.updatedAt > since)
      .map(({ userId: _userId, ...row }) => row);
  }

  async listConflicts(userId: string): Promise<ConflictRow[]> {
    return this.conflicts
      .filter((row) => row.userId === userId)
      .slice(-100)
      .reverse()
      .map(({ userId: _userId, ...row }) => row);
  }

  async deleteConflict(userId: string, collection: string, id: string, updatedAt: number): Promise<boolean> {
    const before = this.conflicts.length;
    this.conflicts = this.conflicts.filter(
      (row) => !(row.userId === userId && row.collection === collection && row.id === id && row.updatedAt === updatedAt),
    );
    return this.conflicts.length < before;
  }

  async restoreConflict(userId: string, collection: string, id: string, updatedAt: number, now = Date.now()): Promise<boolean> {
    const conflict = this.conflicts.find(
      (row) => row.userId === userId && row.collection === collection && row.id === id && row.updatedAt === updatedAt,
    );
    if (!conflict) return false;
    const key = `${userId}\n${collection}\n${id}`;
    const live = this.blobs.get(key);
    if (live && !(live.nonce === conflict.nonce && live.ciphertext === conflict.ciphertext)) {
      // The restore displaces the live version — keep it as a conflict
      // row, superseded by the restored version, like any other loss.
      const displaced: ConflictRow & { userId: string } = {
        collection, id, nonce: live.nonce, ciphertext: live.ciphertext,
        updatedAt: live.updatedAt, supersededByUpdatedAt: conflict.updatedAt, recordedAt: now, userId,
      };
      const already = this.conflicts.some(
        (item) => item.userId === userId && item.collection === collection && item.id === id
          && item.updatedAt === displaced.updatedAt && item.nonce === displaced.nonce,
      );
      if (!already) this.conflicts.push(displaced);
    }
    this.blobs.set(key, { collection, id, nonce: conflict.nonce, ciphertext: conflict.ciphertext, updatedAt: conflict.updatedAt, userId });
    this.conflicts = this.conflicts.filter((row) => row !== conflict);
    return true;
  }

  async cleanupStaleConflicts(userId: string, olderThanMs: number, now = Date.now()): Promise<number> {
    const cutoff = now - olderThanMs;
    const before = this.conflicts.length;
    this.conflicts = this.conflicts.filter((row) => {
      if (row.userId !== userId) return true;
      if (olderThanMs > 0 && row.recordedAt < cutoff) return false;
      const live = this.blobs.get(`${userId}\n${row.collection}\n${row.id}`);
      if (live && live.updatedAt > row.supersededByUpdatedAt) return false;
      return true;
    });
    return before - this.conflicts.length;
  }

  async deleteCollection(userId: string, collection: string): Promise<void> {
    for (const [key, row] of this.blobs) {
      if (row.userId === userId && row.collection === collection) this.blobs.delete(key);
    }
  }

  // --- Hosted routines (memory) ---

  async createRoutine(input: { userId: string; name: string; prompt: string; schedule: RoutineSchedule; research?: boolean; emailResults?: boolean; now: number }): Promise<RoutineRecord> {
    const record: RoutineRecord = {
      id: `rtn_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      userId: input.userId,
      name: input.name,
      prompt: input.prompt,
      schedule: { ...input.schedule },
      research: input.research === true,
      emailResults: input.emailResults === true,
      enabled: true,
      paused: false,
      consecutiveFailures: 0,
      lastRunAt: null,
      nextRunAt: nextRunAt(input.schedule, input.now),
      createdAt: input.now,
      updatedAt: input.now,
    };
    this.routines.set(record.id, record);
    return { ...record, schedule: { ...record.schedule } };
  }

  async listRoutines(userId: string): Promise<RoutineRecord[]> {
    return [...this.routines.values()]
      .filter((r) => r.userId === userId)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((r) => ({ ...r, schedule: { ...r.schedule } }));
  }

  async getRoutine(userId: string, id: string): Promise<RoutineRecord | null> {
    const found = this.routines.get(id);
    if (!found || found.userId !== userId) return null;
    return { ...found, schedule: { ...found.schedule } };
  }

  async updateRoutine(userId: string, id: string, patch: Parameters<AccountStore["updateRoutine"]>[2]): Promise<RoutineRecord | null> {
    const found = this.routines.get(id);
    if (!found || found.userId !== userId) return null;
    const next: RoutineRecord = {
      ...found,
      ...patch,
      schedule: patch.schedule ? { ...patch.schedule } : { ...found.schedule },
      updatedAt: patch.updatedAt ?? Date.now(),
    };
    this.routines.set(id, next);
    return { ...next, schedule: { ...next.schedule } };
  }

  async deleteRoutine(userId: string, id: string): Promise<void> {
    const found = this.routines.get(id);
    if (!found || found.userId !== userId) return;
    this.routines.delete(id);
    this.routineRuns = this.routineRuns.filter((r) => r.routineId !== id);
  }

  async createRoutineRun(input: Parameters<AccountStore["createRoutineRun"]>[0]): Promise<RoutineRunRecord> {
    const record: RoutineRunRecord = {
      id: `run_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      ...input,
    };
    this.routineRuns.push(record);
    return { ...record };
  }

  async listRoutineRuns(userId: string, routineId: string, limit = 20): Promise<RoutineRunRecord[]> {
    return this.routineRuns
      .filter((r) => r.userId === userId && r.routineId === routineId)
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }

  async listRecentRoutineRuns(userId: string, limit = 50): Promise<RoutineRunRecord[]> {
    return this.routineRuns
      .filter((r) => r.userId === userId)
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }

  async claimDueRoutines(now: number, limit: number): Promise<RoutineRecord[]> {
    const due = [...this.routines.values()]
      .filter((r) => r.enabled && !r.paused && r.nextRunAt <= now)
      .sort((a, b) => a.nextRunAt - b.nextRunAt || a.createdAt - b.createdAt)
      .slice(0, limit);
    const claimed: RoutineRecord[] = [];
    for (const routine of due) {
      const next: RoutineRecord = {
        ...routine,
        lastRunAt: now,
        nextRunAt: nextRunAt(routine.schedule, now),
        updatedAt: now,
      };
      this.routines.set(routine.id, next);
      claimed.push({ ...next, schedule: { ...next.schedule } });
    }
    return claimed;
  }

  // --- Credits v1 (memory) ---

  async getCreditAccount(userId: string): Promise<CreditAccount | null> {
    return this.creditAccounts.get(userId) ?? null;
  }

  async ensureCreditAccount(userId: string): Promise<CreditAccount> {
    const existing = this.creditAccounts.get(userId);
    if (existing) return existing;
    const account: CreditAccount = { userId, balanceCents: 0, trialGrantedAt: null };
    this.creditAccounts.set(userId, account);
    return account;
  }

  private paymentKey(chainId: number, txHash: string, logIndex: number): string {
    return `${chainId}:${txHash.toLowerCase()}:${logIndex}`;
  }

  async creditPayment(input: Parameters<AccountStore["creditPayment"]>[0]): Promise<{ payment: PaymentRow; credited: boolean }> {
    const key = this.paymentKey(input.chainId, input.txHash, input.logIndex);
    const existing = this.payments.get(key);
    if (existing) return { payment: existing, credited: false };
    const id = `pay_${input.chainId}_${input.txHash.slice(2, 10)}_${input.logIndex}`;
    const payment: PaymentRow = {
      id,
      chainId: input.chainId,
      txHash: input.txHash.toLowerCase(),
      logIndex: input.logIndex,
      userId: input.userId,
      asset: input.asset,
      amountRaw: input.amountRaw,
      amountCents: input.amountCents,
      priceUsd: input.priceUsd,
      blockNumber: input.blockNumber,
      status: input.status,
      reason: input.reason ?? null,
      createdAt: input.now,
    };
    this.payments.set(key, payment);
    if (input.userId && input.status === "credited" && (input.amountCents ?? 0) > 0) {
      const account = await this.ensureCreditAccount(input.userId);
      account.balanceCents += input.amountCents!;
      this.ledger.push({
        id: `led_${payment.id}_topup`, userId: input.userId, kind: "topup",
        amountCents: input.amountCents!, balanceAfterCents: account.balanceCents,
        paymentId: payment.id, requestId: null, createdAt: input.now,
      });
      const bonus = input.bonusCents ?? 0;
      if (bonus > 0) {
        account.balanceCents += bonus;
        this.ledger.push({
          id: `led_${payment.id}_bonus`, userId: input.userId, kind: "bonus",
          amountCents: bonus, balanceAfterCents: account.balanceCents,
          paymentId: payment.id, requestId: null, createdAt: input.now,
        });
      }
    }
    return { payment, credited: true };
  }

  async getPayment(chainId: number, txHash: string, logIndex: number): Promise<PaymentRow | null> {
    return this.payments.get(this.paymentKey(chainId, txHash, logIndex)) ?? null;
  }

  async getPaymentById(id: string): Promise<PaymentRow | null> {
    for (const payment of this.payments.values()) if (payment.id === id) return payment;
    return null;
  }

  async listPayments(limit = 200): Promise<PaymentRow[]> {
    const rank = (s: PaymentStatus) => (s === "unmatched" || s === "flagged" ? 0 : s === "pending" ? 1 : 2);
    return [...this.payments.values()]
      .sort((a, b) => rank(a.status) - rank(b.status) || b.createdAt - a.createdAt || b.blockNumber - a.blockNumber)
      .slice(0, limit);
  }

  async attachPayment(paymentId: string, userId: string, adminId: string, amountCents: number, now: number): Promise<{ payment: PaymentRow; credited: boolean }> {
    const payment = await this.getPaymentById(paymentId);
    if (!payment) throw new Error("Payment not found.");
    if (payment.status === "credited") return { payment, credited: false };
    payment.userId = userId;
    payment.status = "credited";
    payment.amountCents = amountCents;
    payment.reason = null;
    const account = await this.ensureCreditAccount(userId);
    account.balanceCents += amountCents;
    this.ledger.push({
      id: `led_${payment.id}_attach`, userId, kind: "topup",
      amountCents, balanceAfterCents: account.balanceCents,
      paymentId: payment.id, requestId: null, createdAt: now,
    });
    this.ledger.push({
      id: `led_${payment.id}_audit`, userId, kind: "adjust",
      amountCents: 0, balanceAfterCents: account.balanceCents,
      paymentId: payment.id, requestId: `admin:${adminId}`, createdAt: now,
    });
    return { payment, credited: true };
  }

  async recreditPayment(paymentId: string, userId: string, amountCents: number, priceUsd: string | null, bonusCents: number, now: number): Promise<{ payment: PaymentRow; credited: boolean }> {
    const payment = await this.getPaymentById(paymentId);
    if (!payment) throw new Error("Payment not found.");
    if (payment.status === "credited") return { payment, credited: false };
    payment.userId = userId;
    payment.status = "credited";
    payment.amountCents = amountCents;
    payment.priceUsd = priceUsd;
    payment.reason = null;
    const account = await this.ensureCreditAccount(userId);
    account.balanceCents += amountCents;
    this.ledger.push({
      id: `led_${payment.id}_topup`, userId, kind: "topup",
      amountCents, balanceAfterCents: account.balanceCents,
      paymentId: payment.id, requestId: null, createdAt: now,
    });
    if (bonusCents > 0) {
      account.balanceCents += bonusCents;
      this.ledger.push({
        id: `led_${payment.id}_bonus`, userId, kind: "bonus",
        amountCents: bonusCents, balanceAfterCents: account.balanceCents,
        paymentId: payment.id, requestId: null, createdAt: now,
      });
    }
    return { payment, credited: true };
  }

  async flagPayment(paymentId: string, reason: string): Promise<void> {
    const payment = await this.getPaymentById(paymentId);
    if (payment) {
      payment.status = "flagged";
      payment.reason = reason;
    }
  }

  async linkWallet(userId: string, address: string, now: number): Promise<boolean> {
    const lower = address.toLowerCase();
    const existing = this.wallets.get(lower);
    if (existing) return existing.userId === userId;
    this.wallets.set(lower, { userId, address: lower, linkedAt: now });
    return true;
  }

  async getWallets(userId: string): Promise<WalletRow[]> {
    return [...this.wallets.values()].filter((w) => w.userId === userId);
  }

  async getWalletOwner(address: string): Promise<string | null> {
    return this.wallets.get(address.toLowerCase())?.userId ?? null;
  }

  async putWalletNonce(address: string, nonce: string, expiresAt: number): Promise<void> {
    this.walletNonces.set(address.toLowerCase(), { nonce, expiresAt });
  }

  async takeWalletNonce(address: string, now: number): Promise<string | null> {
    const row = this.walletNonces.get(address.toLowerCase());
    this.walletNonces.delete(address.toLowerCase());
    if (!row || row.expiresAt <= now) return null;
    return row.nonce;
  }

  async recordPriceReading(reading: PriceReading): Promise<void> {
    this.priceReadings.push(reading);
  }

  async listPriceReadings(sinceMs: number): Promise<PriceReading[]> {
    return this.priceReadings.filter((r) => r.recordedAt >= sinceMs).sort((a, b) => a.recordedAt - b.recordedAt);
  }

  async reserveCredits(userId: string, requestId: string, reserveCents: number, now: number): Promise<{ ok: boolean; balanceAfterCents: number }> {
    const existing = this.hostedRequests.get(requestId);
    if (existing) {
      const account = await this.ensureCreditAccount(userId);
      return { ok: true, balanceAfterCents: account.balanceCents };
    }
    const account = await this.ensureCreditAccount(userId);
    if (account.balanceCents < reserveCents) return { ok: false, balanceAfterCents: account.balanceCents };
    account.balanceCents -= reserveCents;
    this.hostedRequests.set(requestId, { userId, reserveCents, settled: false, createdAt: now });
    this.ledger.push({
      id: `led_res_${requestId}`, userId, kind: "reserve",
      amountCents: -reserveCents, balanceAfterCents: account.balanceCents,
      paymentId: null, requestId, createdAt: now,
    });
    return { ok: true, balanceAfterCents: account.balanceCents };
  }

  async settleCredits(userId: string, requestId: string, actualCents: number, reserveCents: number, now: number, usage?: HostedCallUsage): Promise<{ ok: boolean; balanceAfterCents: number }> {
    const req = this.hostedRequests.get(requestId);
    if (!req || req.settled || req.userId !== userId) return { ok: false, balanceAfterCents: (await this.ensureCreditAccount(userId)).balanceCents };
    req.settled = true;
    // The usage detail rides on the same row as the debit, so a settled
    // call is never charged without being logged, and never logged
    // without being charged.
    if (usage) {
      req.usage = usage;
      req.costCents = actualCents;
    }
    const account = await this.ensureCreditAccount(userId);
    const release = Math.max(0, reserveCents - actualCents);
    if (release > 0) {
      account.balanceCents += release;
      this.ledger.push({
        id: `led_rel_${requestId}`, userId, kind: "release",
        amountCents: release, balanceAfterCents: account.balanceCents,
        paymentId: null, requestId, createdAt: now,
      });
    }
    this.ledger.push({
      id: `led_spend_${requestId}`, userId, kind: "spend",
      amountCents: -actualCents, balanceAfterCents: account.balanceCents,
      paymentId: null, requestId, createdAt: now,
    });
    return { ok: true, balanceAfterCents: account.balanceCents };
  }

  async releaseReserve(userId: string, requestId: string, reserveCents: number, now: number): Promise<void> {
    const req = this.hostedRequests.get(requestId);
    if (!req || req.settled || req.userId !== userId) return;
    req.settled = true;
    const account = await this.ensureCreditAccount(userId);
    account.balanceCents += reserveCents;
    this.ledger.push({
      id: `led_rel_${requestId}`, userId, kind: "release",
      amountCents: reserveCents, balanceAfterCents: account.balanceCents,
      paymentId: null, requestId, createdAt: now,
    });
  }

  async sweepStaleReserves(olderThanMs: number, now: number): Promise<{ released: number; cents: number }> {
    let released = 0;
    let cents = 0;
    for (const [requestId, req] of this.hostedRequests) {
      if (req.settled || req.createdAt > now - olderThanMs) continue;
      await this.releaseReserve(req.userId, requestId, req.reserveCents, now);
      released += 1;
      cents += req.reserveCents;
    }
    return { released, cents };
  }

  async recordHostedToolCall(userId: string, toolName: string, now: number): Promise<void> {
    const requestId = `tool_${userId}_${now}_${Math.random().toString(36).slice(2, 10)}`;
    this.hostedRequests.set(requestId, {
      userId, reserveCents: 0, settled: true, createdAt: now,
      usage: { kind: "tool", model: toolName },
      costCents: 0,
    });
  }

  async listHostedCalls(userId: string, limit = 50): Promise<HostedCallRow[]> {
    return [...this.hostedRequests.entries()]
      .filter(([, req]) => req.userId === userId && req.settled && req.usage)
      .sort((a, b) => b[1].createdAt - a[1].createdAt)
      .slice(0, Math.max(1, Math.min(100, limit)))
      .map(([requestId, req]) => ({
        requestId, userId,
        kind: req.usage!.kind, model: req.usage!.model,
        inputTokens: req.usage!.inputTokens ?? null,
        outputTokens: req.usage!.outputTokens ?? null,
        cachedTokens: req.usage!.cachedTokens ?? null,
        searchCalls: req.usage!.searchCalls ?? null,
        costCents: req.costCents ?? 0,
        status: "settled" as const,
        createdAt: req.createdAt,
      }));
  }

  async hostedUsageTotals(userId: string): Promise<Omit<HostedUsageTotals, "byModel" | "byKind">> {
    const calls = [...this.hostedRequests.values()].filter((req) => req.userId === userId && req.settled && req.usage);
    return {
      calls: calls.length,
      costCents: calls.reduce((sum, req) => sum + (req.costCents ?? 0), 0),
      inputTokens: calls.reduce((sum, req) => sum + (req.usage!.inputTokens ?? 0), 0),
      outputTokens: calls.reduce((sum, req) => sum + (req.usage!.outputTokens ?? 0), 0),
    };
  }

  async grantTrial(userId: string, cents: number, now: number): Promise<boolean> {
    const account = await this.ensureCreditAccount(userId);
    if (account.trialGrantedAt !== null) return false;
    account.trialGrantedAt = now;
    account.balanceCents += cents;
    this.ledger.push({
      id: `led_trial_${userId}`, userId, kind: "trial",
      amountCents: cents, balanceAfterCents: account.balanceCents,
      paymentId: null, requestId: null, createdAt: now,
    });
    return true;
  }

  async totalBonusCents(userId: string): Promise<number> {
    return this.ledger.filter((r) => r.userId === userId && r.kind === "bonus").reduce((sum, r) => sum + r.amountCents, 0);
  }

  async listLedger(userId: string, limit = 100): Promise<CreditLedgerRow[]> {
    return this.ledger.filter((r) => r.userId === userId).slice(-limit).reverse();
  }

  async putBrokerCard(userId: string, card: BrokerCard, _now: number): Promise<void> {
    this.brokerCards.set(`${userId}:${card.card_id}`, JSON.parse(JSON.stringify(card)) as BrokerCard);
  }

  async getBrokerCard(userId: string, cardId: string): Promise<BrokerCard | null> {
    const card = this.brokerCards.get(`${userId}:${cardId}`);
    return card ? (JSON.parse(JSON.stringify(card)) as BrokerCard) : null;
  }
  async listBrokerCards(userId: string, limit = 100): Promise<BrokerCard[]> {
    return [...this.brokerCards.entries()]
      .filter(([key]) => key.startsWith(`${userId}:`))
      .map(([, card]) => JSON.parse(JSON.stringify(card)) as BrokerCard)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, limit);
  }

  private brokerCardLocks = new Map<string, Promise<unknown>>();
  async withBrokerCardLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.brokerCardLocks.get(userId) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => { release = r; });
    this.brokerCardLocks.set(userId, prev.then(() => mine));
    await prev;
    try { return await fn(); } finally { release(); }
  }

  async adminStats(): Promise<AdminStats> {
    const outstandingCents = [...this.creditAccounts.values()].reduce((sum, a) => sum + a.balanceCents, 0);
    const spentCents = this.ledger.filter((r) => r.kind === "spend").reduce((sum, r) => sum + -r.amountCents, 0);
    const creditedByKind: Record<string, number> = {};
    for (const row of this.ledger) {
      if (row.kind === "topup" || row.kind === "bonus" || row.kind === "trial") {
        creditedByKind[row.kind] = (creditedByKind[row.kind] ?? 0) + row.amountCents;
      }
    }
    const settled = [...this.hostedRequests.values()].filter((req) => req.settled && req.usage);
    const byModelMap = new Map<string, { calls: number; costCents: number }>();
    const byKindMap = new Map<HostedCallKind, { calls: number; costCents: number }>();
    for (const req of settled) {
      const model = byModelMap.get(req.usage!.model) ?? { calls: 0, costCents: 0 };
      model.calls += 1;
      model.costCents += req.costCents ?? 0;
      byModelMap.set(req.usage!.model, model);
      const kind = byKindMap.get(req.usage!.kind) ?? { calls: 0, costCents: 0 };
      kind.calls += 1;
      kind.costCents += req.costCents ?? 0;
      byKindMap.set(req.usage!.kind, kind);
    }
    return {
      outstandingCents, spentCents, creditedByKind,
      usage: {
        calls: settled.length,
        costCents: settled.reduce((sum, req) => sum + (req.costCents ?? 0), 0),
        inputTokens: settled.reduce((sum, req) => sum + (req.usage!.inputTokens ?? 0), 0),
        outputTokens: settled.reduce((sum, req) => sum + (req.usage!.outputTokens ?? 0), 0),
        byModel: [...byModelMap.entries()].map(([model, v]) => ({ model, ...v })).sort((a, b) => b.costCents - a.costCents),
        byKind: [...byKindMap.entries()].map(([kind, v]) => ({ kind, ...v })).sort((a, b) => b.costCents - a.costCents),
      },
    };
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS polyagent_users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  sync_salt TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  privy_user_id TEXT UNIQUE
);
ALTER TABLE polyagent_users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE polyagent_users ADD COLUMN IF NOT EXISTS privy_user_id TEXT UNIQUE;
CREATE TABLE IF NOT EXISTS polyagent_codes (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS polyagent_code_requests (
  email TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS polyagent_code_requests_email_idx ON polyagent_code_requests (email, created_at);
CREATE TABLE IF NOT EXISTS polyagent_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS polyagent_oauth_states (
  state_hash TEXT PRIMARY KEY,
  expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS polyagent_blobs (
  user_id TEXT NOT NULL,
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, collection, id)
);
CREATE TABLE IF NOT EXISTS polyagent_blob_conflicts (
  user_id TEXT NOT NULL,
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  updated_at BIGINT NOT NULL,
  superseded_by_updated_at BIGINT NOT NULL,
  recorded_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, collection, id, updated_at)
);
CREATE TABLE IF NOT EXISTS polyagent_credit_accounts (
  user_id TEXT PRIMARY KEY,
  balance_cents BIGINT NOT NULL DEFAULT 0,
  trial_granted_at BIGINT
);
CREATE TABLE IF NOT EXISTS polyagent_credit_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  amount_cents BIGINT NOT NULL,
  balance_after_cents BIGINT NOT NULL,
  payment_id TEXT,
  request_id TEXT,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS polyagent_payments (
  id TEXT PRIMARY KEY,
  chain_id INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  user_id TEXT,
  asset TEXT NOT NULL,
  amount_raw TEXT NOT NULL,
  amount_cents BIGINT,
  price_usd TEXT,
  block_number BIGINT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  created_at BIGINT NOT NULL,
  UNIQUE (chain_id, tx_hash, log_index)
);
CREATE TABLE IF NOT EXISTS polyagent_wallets (
  user_id TEXT NOT NULL,
  address TEXT PRIMARY KEY,
  linked_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS polyagent_price_readings (
  id SERIAL PRIMARY KEY,
  recorded_at BIGINT NOT NULL,
  sqrt_price_x96 TEXT NOT NULL,
  eth_usd DOUBLE PRECISION NOT NULL
);
CREATE TABLE IF NOT EXISTS polyagent_wallet_nonces (
  address TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS polyagent_hosted_requests (
  request_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  reserve_cents BIGINT NOT NULL,
  settled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at BIGINT NOT NULL
);
-- Per-call API usage, recorded at settle time (Dec 8, 2026): what the
-- call was, which model ran it, how many tokens it used, and what it
-- cost. Rows settled before these columns existed keep NULLs.
ALTER TABLE polyagent_hosted_requests ADD COLUMN IF NOT EXISTS kind TEXT;
ALTER TABLE polyagent_hosted_requests ADD COLUMN IF NOT EXISTS model TEXT;
ALTER TABLE polyagent_hosted_requests ADD COLUMN IF NOT EXISTS input_tokens BIGINT;
ALTER TABLE polyagent_hosted_requests ADD COLUMN IF NOT EXISTS output_tokens BIGINT;
ALTER TABLE polyagent_hosted_requests ADD COLUMN IF NOT EXISTS cached_tokens BIGINT;
ALTER TABLE polyagent_hosted_requests ADD COLUMN IF NOT EXISTS search_calls INTEGER;
ALTER TABLE polyagent_hosted_requests ADD COLUMN IF NOT EXISTS cost_cents BIGINT;
ALTER TABLE polyagent_hosted_requests ADD COLUMN IF NOT EXISTS status TEXT;
CREATE INDEX IF NOT EXISTS polyagent_hosted_requests_user_idx ON polyagent_hosted_requests (user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS polyagent_routines (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  prompt TEXT NOT NULL,
  schedule JSONB NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  paused BOOLEAN NOT NULL DEFAULT FALSE,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_run_at BIGINT,
  next_run_at BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS polyagent_routines_due_idx ON polyagent_routines (next_run_at) WHERE enabled AND NOT paused;
ALTER TABLE polyagent_routines ADD COLUMN IF NOT EXISTS research BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE polyagent_routines ADD COLUMN IF NOT EXISTS email_results BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS polyagent_routine_runs (
  id TEXT PRIMARY KEY,
  routine_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL,
  needs_approval BOOLEAN NOT NULL DEFAULT FALSE,
  result_text TEXT,
  note TEXT,
  cost_cents INTEGER NOT NULL DEFAULT 0,
  balance_after_cents BIGINT,
  started_at BIGINT NOT NULL,
  finished_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS polyagent_routine_runs_user_idx ON polyagent_routine_runs (user_id, started_at DESC);
-- Broker transaction cards (Phase 3): server-side copy of every card
-- the user may sign, so signing reads amounts/recipients from here,
-- never from the client. Payload is the card JSON.
CREATE TABLE IF NOT EXISTS polyagent_broker_cards (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  type TEXT NOT NULL,
  state TEXT NOT NULL,
  payload JSONB NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS polyagent_broker_cards_user_idx ON polyagent_broker_cards (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS polyagent_routine_runs_routine_idx ON polyagent_routine_runs (routine_id, started_at DESC);
`;

function rowToUser(row: { id: string; email: string | null; syncSalt: string; createdAt: number; privyUserId?: string | null }): AccountUser {
  return { id: row.id, email: row.email, syncSalt: row.syncSalt, createdAt: Number(row.createdAt), privyUserId: row.privyUserId ?? null };
}

function rowToPayment(row: Record<string, unknown>): PaymentRow {
  return {
    id: String(row.id),
    chainId: Number(row.chainId),
    txHash: String(row.txHash),
    logIndex: Number(row.logIndex),
    userId: (row.userId as string | null) ?? null,
    asset: String(row.asset),
    amountRaw: String(row.amountRaw),
    amountCents: row.amountCents == null ? null : Number(row.amountCents),
    priceUsd: (row.priceUsd as string | null) ?? null,
    blockNumber: Number(row.blockNumber),
    status: row.status as PaymentStatus,
    reason: (row.reason as string | null) ?? null,
    createdAt: Number(row.createdAt),
  };
}

export async function createPostgresStore(
  databaseUrl: string,
  // Test seam: pass a fake `postgres` opener instead of the real client.
  // (The test used to mock the "postgres" module with node:test's
  // experimental module mocking; that behaves differently on Node 22 vs 24
  // for this CJS package's dynamic import — CI on Node 22 got
  // "postgres is not a function" while Node 24 passed. Injection works
  // the same everywhere, and production always uses the real client.)
  open: typeof postgres | null = null,
): Promise<AccountStore> {
  const impl = open ?? (await import("postgres")).default;
  const sql = impl(databaseUrl, {
    max: 1,
    ssl: databaseUrl.includes("localhost") ? false : "require",
    idle_timeout: 20,
  });
  await sql.unsafe(SCHEMA);
  const store: AccountStore = {
    async putUser(user) {
      await sql`
        INSERT INTO polyagent_users (id, email, sync_salt, created_at, privy_user_id)
        VALUES (${user.id}, ${user.email}, ${user.syncSalt}, ${user.createdAt}, ${user.privyUserId ?? null})
        ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, privy_user_id = EXCLUDED.privy_user_id
      `;
    },
    async getUserByEmail(email) {
      const rows = await sql<Array<{ id: string; email: string | null; syncSalt: string; createdAt: number; privyUserId: string | null }>>`
        SELECT id, email, sync_salt AS "syncSalt", created_at AS "createdAt", privy_user_id AS "privyUserId"
        FROM polyagent_users WHERE email = ${email}
      `;
      return rows[0] ? rowToUser(rows[0]) : null;
    },
    async getUserById(id) {
      const rows = await sql<Array<{ id: string; email: string | null; syncSalt: string; createdAt: number; privyUserId: string | null }>>`
        SELECT id, email, sync_salt AS "syncSalt", created_at AS "createdAt", privy_user_id AS "privyUserId"
        FROM polyagent_users WHERE id = ${id}
      `;
      return rows[0] ? rowToUser(rows[0]) : null;
    },
    async getUserByPrivy(privyUserId) {
      const rows = await sql<Array<{ id: string; email: string | null; syncSalt: string; createdAt: number; privyUserId: string | null }>>`
        SELECT id, email, sync_salt AS "syncSalt", created_at AS "createdAt", privy_user_id AS "privyUserId"
        FROM polyagent_users WHERE privy_user_id = ${privyUserId}
      `;
      return rows[0] ? rowToUser(rows[0]) : null;
    },
    async setUserPrivyId(userId, privyUserId) {
      await sql`UPDATE polyagent_users SET privy_user_id = ${privyUserId} WHERE id = ${userId}`;
    },
    async putCode(row) {
      await sql`
        INSERT INTO polyagent_codes (token_hash, email, expires_at)
        VALUES (${row.hash}, ${row.email}, ${row.expiresAt})
        ON CONFLICT (token_hash) DO UPDATE SET email = EXCLUDED.email, expires_at = EXCLUDED.expires_at
      `;
    },
    async takeCode(hash, now) {
      const rows = await sql<Array<{ email: string; expiresAt: number }>>`
        DELETE FROM polyagent_codes WHERE token_hash = ${hash}
        RETURNING email, expires_at AS "expiresAt"
      `;
      const row = rows[0];
      if (!row || Number(row.expiresAt) <= now) return null;
      return { email: row.email };
    },
    async recordCodeRequest(email, now) {
      return sql.begin(async (tx) => {
        await tx`INSERT INTO polyagent_code_requests (email, created_at) VALUES (${email}, ${now})`;
        const rows = await tx<Array<{ n: number }>>`
          SELECT COUNT(*)::int AS n FROM polyagent_code_requests
          WHERE email = ${email} AND created_at > ${now - 60 * 60 * 1000}
        `;
        return (rows[0]?.n ?? 0) <= 5;
      });
    },
    async putSession(row) {
      await sql`
        INSERT INTO polyagent_sessions (token_hash, user_id, expires_at)
        VALUES (${row.hash}, ${row.userId}, ${row.expiresAt})
        ON CONFLICT (token_hash) DO UPDATE SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at
      `;
    },
    async getSession(hash, now) {
      const rows = await sql<Array<{ userId: string; email: string | null; syncSalt: string; expiresAt: number }>>`
        SELECT s.user_id AS "userId", u.email, u.sync_salt AS "syncSalt", s.expires_at AS "expiresAt"
        FROM polyagent_sessions s JOIN polyagent_users u ON u.id = s.user_id
        WHERE s.token_hash = ${hash}
      `;
      const row = rows[0];
      if (!row || Number(row.expiresAt) <= now) return null;
      return { userId: row.userId, email: row.email, syncSalt: row.syncSalt };
    },
    async deleteSession(hash) {
      await sql`DELETE FROM polyagent_sessions WHERE token_hash = ${hash}`;
    },
    async putOauthState(row) {
      await sql`
        INSERT INTO polyagent_oauth_states (state_hash, expires_at)
        VALUES (${row.hash}, ${row.expiresAt})
        ON CONFLICT (state_hash) DO UPDATE SET expires_at = EXCLUDED.expires_at
      `;
    },
    async takeOauthState(hash, now) {
      const rows = await sql<Array<{ expiresAt: number }>>`
        DELETE FROM polyagent_oauth_states WHERE state_hash = ${hash}
        RETURNING expires_at AS "expiresAt"
      `;
      return Boolean(rows[0] && Number(rows[0].expiresAt) > now);
    },
    async putBlob(userId, row, now = Date.now()) {
      // Same rule as the memory store (resolveBlobWrite): last write wins
      // by updatedAt, and the losing version is kept as a conflict row.
      // The SELECT ... FOR UPDATE holds the row lock to commit, so two
      // concurrent pushes of the same record serialize here instead of
      // racing the old ON CONFLICT ... WHERE clause.
      return sql.begin(async (tx) => {
        const existing = await tx<Array<{ collection: string; id: string; nonce: string; ciphertext: string; updatedAt: number | string }>>`
          SELECT collection, id, nonce, ciphertext, updated_at AS "updatedAt"
          FROM polyagent_blobs
          WHERE user_id = ${userId} AND collection = ${row.collection} AND id = ${row.id}
          FOR UPDATE
        `;
        const current = existing[0]
          ? { collection: existing[0].collection, id: existing[0].id, nonce: existing[0].nonce, ciphertext: existing[0].ciphertext, updatedAt: Number(existing[0].updatedAt) }
          : null;
        const decision = resolveBlobWrite(current, row, now);
        if (decision.outcome === "stored") {
          await tx`
            INSERT INTO polyagent_blobs (user_id, collection, id, nonce, ciphertext, updated_at)
            VALUES (${userId}, ${row.collection}, ${row.id}, ${row.nonce}, ${row.ciphertext}, ${row.updatedAt})
            ON CONFLICT (user_id, collection, id) DO UPDATE
              SET nonce = EXCLUDED.nonce, ciphertext = EXCLUDED.ciphertext, updated_at = EXCLUDED.updated_at
          `;
        }
        if (decision.conflict) {
          await tx`
            INSERT INTO polyagent_blob_conflicts (user_id, collection, id, nonce, ciphertext, updated_at, superseded_by_updated_at, recorded_at)
            VALUES (${userId}, ${decision.conflict.collection}, ${decision.conflict.id}, ${decision.conflict.nonce}, ${decision.conflict.ciphertext}, ${decision.conflict.updatedAt}, ${decision.conflict.supersededByUpdatedAt}, ${decision.conflict.recordedAt})
            ON CONFLICT (user_id, collection, id, updated_at) DO NOTHING
          `;
        }
        return { outcome: decision.outcome, conflict: decision.conflict ? conflictMeta(decision.conflict) : undefined };
      });
    },
    async listBlobs(userId, since) {
      const rows = await sql<CipherRow[]>`
        SELECT collection, id, nonce, ciphertext, updated_at AS "updatedAt"
        FROM polyagent_blobs WHERE user_id = ${userId} AND updated_at > ${since}
      `;
      return rows.map((row) => ({ ...row, updatedAt: Number(row.updatedAt) }));
    },
    async listConflicts(userId) {
      const rows = await sql<ConflictRow[]>`
        SELECT collection, id, nonce, ciphertext, updated_at AS "updatedAt",
          superseded_by_updated_at AS "supersededByUpdatedAt", recorded_at AS "recordedAt"
        FROM polyagent_blob_conflicts WHERE user_id = ${userId}
        ORDER BY recorded_at DESC LIMIT 100
      `;
      return rows.map((row) => ({
        ...row,
        updatedAt: Number(row.updatedAt),
        supersededByUpdatedAt: Number(row.supersededByUpdatedAt),
        recordedAt: Number(row.recordedAt),
      }));
    },
    async deleteConflict(userId, collection, id, updatedAt) {
      const rows = await sql<Array<{ n: number }>>`
        DELETE FROM polyagent_blob_conflicts
        WHERE user_id = ${userId} AND collection = ${collection} AND id = ${id} AND updated_at = ${updatedAt}
        RETURNING 1 AS n
      `;
      return rows.length > 0;
    },
    async restoreConflict(userId, collection, id, updatedAt, now = Date.now()) {
      return sql.begin(async (tx) => {
        const found = await tx<Array<{ nonce: string; ciphertext: string }>>`
          SELECT nonce, ciphertext FROM polyagent_blob_conflicts
          WHERE user_id = ${userId} AND collection = ${collection} AND id = ${id} AND updated_at = ${updatedAt}
          FOR UPDATE
        `;
        const conflict = found[0];
        if (!conflict) return false;
        const live = await tx<Array<{ nonce: string; ciphertext: string; updatedAt: number | string }>>`
          SELECT nonce, ciphertext, updated_at AS "updatedAt" FROM polyagent_blobs
          WHERE user_id = ${userId} AND collection = ${collection} AND id = ${id}
          FOR UPDATE
        `;
        const current = live[0];
        if (current && !(current.nonce === conflict.nonce && current.ciphertext === conflict.ciphertext)) {
          // Keep the displaced live version as a conflict row, like any
          // other loss — a restore never silently drops a version.
          await tx`
            INSERT INTO polyagent_blob_conflicts (user_id, collection, id, nonce, ciphertext, updated_at, superseded_by_updated_at, recorded_at)
            VALUES (${userId}, ${collection}, ${id}, ${current.nonce}, ${current.ciphertext}, ${Number(current.updatedAt)}, ${updatedAt}, ${now})
            ON CONFLICT (user_id, collection, id, updated_at) DO NOTHING
          `;
        }
        await tx`
          INSERT INTO polyagent_blobs (user_id, collection, id, nonce, ciphertext, updated_at)
          VALUES (${userId}, ${collection}, ${id}, ${conflict.nonce}, ${conflict.ciphertext}, ${updatedAt})
          ON CONFLICT (user_id, collection, id) DO UPDATE
            SET nonce = EXCLUDED.nonce, ciphertext = EXCLUDED.ciphertext, updated_at = EXCLUDED.updated_at
        `;
        await tx`
          DELETE FROM polyagent_blob_conflicts
          WHERE user_id = ${userId} AND collection = ${collection} AND id = ${id} AND updated_at = ${updatedAt}
        `;
        return true;
      });
    },
    async cleanupStaleConflicts(userId, olderThanMs, now = Date.now()) {
      // One statement, so the age rule and the superseded rule apply
      // atomically. olderThanMs 0 disables the age rule (only the
      // superseded rule runs); the handler validates the range.
      const rows = await sql<Array<{ n: number }>>`
        DELETE FROM polyagent_blob_conflicts c
        WHERE c.user_id = ${userId}
          AND (
            (${olderThanMs} > 0 AND c.recorded_at < ${now - olderThanMs})
            OR EXISTS (
              SELECT 1 FROM polyagent_blobs b
              WHERE b.user_id = c.user_id AND b.collection = c.collection AND b.id = c.id
                AND b.updated_at > c.superseded_by_updated_at
            )
          )
        RETURNING 1 AS n
      `;
      return rows.length;
    },
    async deleteCollection(userId, collection) {
      await sql`DELETE FROM polyagent_blobs WHERE user_id = ${userId} AND collection = ${collection}`;
    },

    // --- Credits v1 (Postgres) ---
    async getCreditAccount(userId) {
      const rows = await sql<Array<{ userId: string; balanceCents: number; trialGrantedAt: number | null }>>`
        SELECT user_id AS "userId", balance_cents AS "balanceCents", trial_granted_at AS "trialGrantedAt"
        FROM polyagent_credit_accounts WHERE user_id = ${userId}
      `;
      const row = rows[0];
      return row ? { userId: row.userId, balanceCents: Number(row.balanceCents), trialGrantedAt: row.trialGrantedAt == null ? null : Number(row.trialGrantedAt) } : null;
    },
    async ensureCreditAccount(userId) {
      const rows = await sql<Array<{ userId: string; balanceCents: number; trialGrantedAt: number | null }>>`
        INSERT INTO polyagent_credit_accounts (user_id, balance_cents) VALUES (${userId}, 0)
        ON CONFLICT (user_id) DO NOTHING
        RETURNING user_id AS "userId", balance_cents AS "balanceCents", trial_granted_at AS "trialGrantedAt"
      `;
      if (rows[0]) return { userId: rows[0].userId, balanceCents: Number(rows[0].balanceCents), trialGrantedAt: null };
      const existing = await store.getCreditAccount(userId);
      if (!existing) throw new Error("Could not create credit account.");
      return existing;
    },
    async creditPayment(input) {
      return sql.begin(async (tx) => {
        const id = `pay_${input.chainId}_${input.txHash.slice(2, 10)}_${input.logIndex}`;
        const inserted = await tx<Array<Record<string, unknown>>>`
          INSERT INTO polyagent_payments (id, chain_id, tx_hash, log_index, user_id, asset, amount_raw, amount_cents, price_usd, block_number, status, reason, created_at)
          VALUES (${id}, ${input.chainId}, ${input.txHash.toLowerCase()}, ${input.logIndex}, ${input.userId}, ${input.asset}, ${input.amountRaw}, ${input.amountCents}, ${input.priceUsd}, ${input.blockNumber}, ${input.status}, ${input.reason ?? null}, ${input.now})
          ON CONFLICT (chain_id, tx_hash, log_index) DO NOTHING
          RETURNING id, chain_id AS "chainId", tx_hash AS "txHash", log_index AS "logIndex", user_id AS "userId", asset, amount_raw AS "amountRaw", amount_cents AS "amountCents", price_usd AS "priceUsd", block_number AS "blockNumber", status, reason, created_at AS "createdAt"
        `;
        if (inserted.length === 0) {
          const existing = await tx<Array<Record<string, unknown>>>`
            SELECT id, chain_id AS "chainId", tx_hash AS "txHash", log_index AS "logIndex", user_id AS "userId", asset, amount_raw AS "amountRaw", amount_cents AS "amountCents", price_usd AS "priceUsd", block_number AS "blockNumber", status, reason, created_at AS "createdAt"
            FROM polyagent_payments WHERE chain_id = ${input.chainId} AND tx_hash = ${input.txHash.toLowerCase()} AND log_index = ${input.logIndex}
          `;
          return { payment: rowToPayment(existing[0]), credited: false };
        }
        const payment = rowToPayment(inserted[0]);
        if (input.userId && input.status === "credited" && (input.amountCents ?? 0) > 0) {
          await tx`INSERT INTO polyagent_credit_accounts (user_id, balance_cents) VALUES (${input.userId}, 0) ON CONFLICT (user_id) DO NOTHING`;
          const updated = await tx<Array<{ balanceCents: number }>>`
            UPDATE polyagent_credit_accounts SET balance_cents = balance_cents + ${input.amountCents}
            WHERE user_id = ${input.userId} RETURNING balance_cents AS "balanceCents"
          `;
          const after = Number(updated[0].balanceCents);
          await tx`
            INSERT INTO polyagent_credit_ledger (id, user_id, kind, amount_cents, balance_after_cents, payment_id, request_id, created_at)
            VALUES (${`led_${id}_topup`}, ${input.userId}, 'topup', ${input.amountCents}, ${after}, ${id}, NULL, ${input.now})
          `;
          const bonus = input.bonusCents ?? 0;
          if (bonus > 0) {
            const afterBonus = await tx<Array<{ balanceCents: number }>>`
              UPDATE polyagent_credit_accounts SET balance_cents = balance_cents + ${bonus}
              WHERE user_id = ${input.userId} RETURNING balance_cents AS "balanceCents"
            `;
            await tx`
              INSERT INTO polyagent_credit_ledger (id, user_id, kind, amount_cents, balance_after_cents, payment_id, request_id, created_at)
              VALUES (${`led_${id}_bonus`}, ${input.userId}, 'bonus', ${bonus}, ${Number(afterBonus[0].balanceCents)}, ${id}, NULL, ${input.now})
            `;
          }
        }
        return { payment, credited: true };
      });
    },
    async recreditPayment(paymentId, userId, amountCents, priceUsd, bonusCents, now) {
      return sql.begin(async (tx) => {
        const updated = await tx<Array<Record<string, unknown>>>`
          UPDATE polyagent_payments SET user_id = ${userId}, amount_cents = ${amountCents}, price_usd = ${priceUsd}, status = 'credited', reason = NULL
          WHERE id = ${paymentId} AND status != 'credited'
          RETURNING id, chain_id AS "chainId", tx_hash AS "txHash", log_index AS "logIndex", user_id AS "userId", asset, amount_raw AS "amountRaw", amount_cents AS "amountCents", price_usd AS "priceUsd", block_number AS "blockNumber", status, reason, created_at AS "createdAt"
        `;
        if (updated.length === 0) {
          const existing = await tx<Array<Record<string, unknown>>>`
            SELECT id, chain_id AS "chainId", tx_hash AS "txHash", log_index AS "logIndex", user_id AS "userId", asset, amount_raw AS "amountRaw", amount_cents AS "amountCents", price_usd AS "priceUsd", block_number AS "blockNumber", status, reason, created_at AS "createdAt"
            FROM polyagent_payments WHERE id = ${paymentId}
          `;
          return { payment: rowToPayment(existing[0]), credited: false };
        }
        const payment = rowToPayment(updated[0]);
        await tx`INSERT INTO polyagent_credit_accounts (user_id, balance_cents) VALUES (${userId}, 0) ON CONFLICT (user_id) DO NOTHING`;
        const after = await tx<Array<{ balanceCents: number }>>`
          UPDATE polyagent_credit_accounts SET balance_cents = balance_cents + ${amountCents}
          WHERE user_id = ${userId} RETURNING balance_cents AS "balanceCents"
        `;
        await tx`
          INSERT INTO polyagent_credit_ledger (id, user_id, kind, amount_cents, balance_after_cents, payment_id, request_id, created_at)
          VALUES (${`led_${paymentId}_topup`}, ${userId}, 'topup', ${amountCents}, ${Number(after[0].balanceCents)}, ${paymentId}, NULL, ${now})
        `;
        if (bonusCents > 0) {
          const afterBonus = await tx<Array<{ balanceCents: number }>>`
            UPDATE polyagent_credit_accounts SET balance_cents = balance_cents + ${bonusCents}
            WHERE user_id = ${userId} RETURNING balance_cents AS "balanceCents"
          `;
          await tx`
            INSERT INTO polyagent_credit_ledger (id, user_id, kind, amount_cents, balance_after_cents, payment_id, request_id, created_at)
            VALUES (${`led_${paymentId}_bonus`}, ${userId}, 'bonus', ${bonusCents}, ${Number(afterBonus[0].balanceCents)}, ${paymentId}, NULL, ${now})
          `;
        }
        return { payment, credited: true };
      });
    },
    async getPayment(chainId, txHash, logIndex) {
      const rows = await sql<Array<Record<string, unknown>>>`
        SELECT id, chain_id AS "chainId", tx_hash AS "txHash", log_index AS "logIndex", user_id AS "userId", asset, amount_raw AS "amountRaw", amount_cents AS "amountCents", price_usd AS "priceUsd", block_number AS "blockNumber", status, reason, created_at AS "createdAt"
        FROM polyagent_payments WHERE chain_id = ${chainId} AND tx_hash = ${txHash.toLowerCase()} AND log_index = ${logIndex}
      `;
      return rows[0] ? rowToPayment(rows[0]) : null;
    },
    async getPaymentById(id) {
      const rows = await sql<Array<Record<string, unknown>>>`
        SELECT id, chain_id AS "chainId", tx_hash AS "txHash", log_index AS "logIndex", user_id AS "userId", asset, amount_raw AS "amountRaw", amount_cents AS "amountCents", price_usd AS "priceUsd", block_number AS "blockNumber", status, reason, created_at AS "createdAt"
        FROM polyagent_payments WHERE id = ${id}
      `;
      return rows[0] ? rowToPayment(rows[0]) : null;
    },
    async listPayments(limit = 200) {
      const rows = await sql<Array<Record<string, unknown>>>`
        SELECT id, chain_id AS "chainId", tx_hash AS "txHash", log_index AS "logIndex", user_id AS "userId", asset, amount_raw AS "amountRaw", amount_cents AS "amountCents", price_usd AS "priceUsd", block_number AS "blockNumber", status, reason, created_at AS "createdAt"
        FROM polyagent_payments
        ORDER BY CASE WHEN status IN ('unmatched', 'flagged') THEN 0 WHEN status = 'pending' THEN 1 ELSE 2 END, created_at DESC
        LIMIT ${limit}
      `;
      return rows.map(rowToPayment);
    },
    async attachPayment(paymentId, userId, adminId, amountCents, now) {
      return sql.begin(async (tx) => {
        const rows = await tx<Array<Record<string, unknown>>>`
          SELECT id, chain_id AS "chainId", tx_hash AS "txHash", log_index AS "logIndex", user_id AS "userId", asset, amount_raw AS "amountRaw", amount_cents AS "amountCents", price_usd AS "priceUsd", block_number AS "blockNumber", status, reason, created_at AS "createdAt"
          FROM polyagent_payments WHERE id = ${paymentId} FOR UPDATE
        `;
        if (!rows[0]) throw new Error("Payment not found.");
        const payment = rowToPayment(rows[0]);
        if (payment.status === "credited") return { payment, credited: false };
        await tx`UPDATE polyagent_payments SET user_id = ${userId}, status = 'credited', amount_cents = ${amountCents}, reason = NULL WHERE id = ${paymentId}`;
        await tx`INSERT INTO polyagent_credit_accounts (user_id, balance_cents) VALUES (${userId}, 0) ON CONFLICT (user_id) DO NOTHING`;
        const updated = await tx<Array<{ balanceCents: number }>>`
          UPDATE polyagent_credit_accounts SET balance_cents = balance_cents + ${amountCents}
          WHERE user_id = ${userId} RETURNING balance_cents AS "balanceCents"
        `;
        const after = Number(updated[0].balanceCents);
        await tx`
          INSERT INTO polyagent_credit_ledger (id, user_id, kind, amount_cents, balance_after_cents, payment_id, request_id, created_at)
          VALUES (${`led_${paymentId}_attach`}, ${userId}, 'topup', ${amountCents}, ${after}, ${paymentId}, NULL, ${now})
        `;
        await tx`
          INSERT INTO polyagent_credit_ledger (id, user_id, kind, amount_cents, balance_after_cents, payment_id, request_id, created_at)
          VALUES (${`led_${paymentId}_audit`}, ${userId}, 'adjust', 0, ${after}, ${paymentId}, ${`admin:${adminId}`}, ${now})
        `;
        return { payment: { ...payment, userId, status: "credited" as PaymentStatus, amountCents, reason: null }, credited: true };
      });
    },
    async flagPayment(paymentId, reason) {
      await sql`UPDATE polyagent_payments SET status = 'flagged', reason = ${reason} WHERE id = ${paymentId}`;
    },
    async linkWallet(userId, address, now) {
      const lower = address.toLowerCase();
      const rows = await sql<Array<{ userId: string }>>`
        INSERT INTO polyagent_wallets (user_id, address, linked_at) VALUES (${userId}, ${lower}, ${now})
        ON CONFLICT (address) DO NOTHING RETURNING user_id AS "userId"
      `;
      if (rows[0]) return true;
      const owner = await store.getWalletOwner(lower);
      return owner === userId;
    },
    async getWallets(userId) {
      const rows = await sql<Array<{ userId: string; address: string; linkedAt: number }>>`
        SELECT user_id AS "userId", address, linked_at AS "linkedAt" FROM polyagent_wallets WHERE user_id = ${userId}
      `;
      return rows.map((r) => ({ userId: r.userId, address: r.address, linkedAt: Number(r.linkedAt) }));
    },
    async putBrokerCard(userId, card, now) {
      await sql`
        INSERT INTO polyagent_broker_cards (user_id, id, type, state, payload, created_at, updated_at)
        VALUES (${userId}, ${card.card_id}, ${card.type}, ${card.state}, ${JSON.stringify(card)}, ${now}, ${now})
        ON CONFLICT (user_id, id) DO UPDATE SET
          type = EXCLUDED.type, state = EXCLUDED.state,
          payload = EXCLUDED.payload, updated_at = EXCLUDED.updated_at
      `;
    },
    async getBrokerCard(userId, cardId) {
      const rows = await sql<Array<{ payload: BrokerCard }>>`
        SELECT payload FROM polyagent_broker_cards WHERE user_id = ${userId} AND id = ${cardId}
      `;
      return rows[0]?.payload ?? null;
    },
    async listBrokerCards(userId, limit = 100) {
      const rows = await sql<Array<{ payload: BrokerCard }>>`
        SELECT payload FROM polyagent_broker_cards
        WHERE user_id = ${userId} ORDER BY updated_at DESC LIMIT ${limit}
      `;
      return rows.map((r) => r.payload);
    },
    async withBrokerCardLock(userId, fn) {
      return sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtext(${`polyagent-broker-cards:${userId}`}))`;
        return fn();
      });
    },
    async getWalletOwner(address) {
      const rows = await sql<Array<{ userId: string }>>`
        SELECT user_id AS "userId" FROM polyagent_wallets WHERE address = ${address.toLowerCase()}
      `;
      return rows[0]?.userId ?? null;
    },
    async putWalletNonce(address, nonce, expiresAt) {
      await sql`
        INSERT INTO polyagent_wallet_nonces (address, nonce, expires_at) VALUES (${address.toLowerCase()}, ${nonce}, ${expiresAt})
        ON CONFLICT (address) DO UPDATE SET nonce = EXCLUDED.nonce, expires_at = EXCLUDED.expires_at
      `;
    },
    async takeWalletNonce(address, now) {
      const rows = await sql<Array<{ nonce: string; expiresAt: number }>>`
        DELETE FROM polyagent_wallet_nonces WHERE address = ${address.toLowerCase()}
        RETURNING nonce, expires_at AS "expiresAt"
      `;
      const row = rows[0];
      if (!row || Number(row.expiresAt) <= now) return null;
      return row.nonce;
    },
    async recordPriceReading(reading) {
      await sql`
        INSERT INTO polyagent_price_readings (recorded_at, sqrt_price_x96, eth_usd)
        VALUES (${reading.recordedAt}, ${reading.sqrtPriceX96}, ${reading.ethUsd})
      `;
    },
    async listPriceReadings(sinceMs) {
      const rows = await sql<Array<{ recordedAt: number; sqrtPriceX96: string; ethUsd: number }>>`
        SELECT recorded_at AS "recordedAt", sqrt_price_x96 AS "sqrtPriceX96", eth_usd AS "ethUsd"
        FROM polyagent_price_readings WHERE recorded_at >= ${sinceMs} ORDER BY recorded_at ASC
      `;
      return rows.map((r) => ({ recordedAt: Number(r.recordedAt), sqrtPriceX96: r.sqrtPriceX96, ethUsd: r.ethUsd }));
    },
    async reserveCredits(userId, requestId, reserveCents, now) {
      return sql.begin(async (tx) => {
        const existing = await tx<Array<{ userId: string; reserveCents: number; settled: boolean }>>`
          SELECT user_id AS "userId", reserve_cents AS "reserveCents", settled FROM polyagent_hosted_requests WHERE request_id = ${requestId}
        `;
        if (existing[0]) {
          const account = await store.getCreditAccount(userId);
          return { ok: true, balanceAfterCents: account?.balanceCents ?? 0 };
        }
        await tx`INSERT INTO polyagent_credit_accounts (user_id, balance_cents) VALUES (${userId}, 0) ON CONFLICT (user_id) DO NOTHING`;
        const updated = await tx<Array<{ balanceCents: number }>>`
          UPDATE polyagent_credit_accounts SET balance_cents = balance_cents - ${reserveCents}
          WHERE user_id = ${userId} AND balance_cents >= ${reserveCents}
          RETURNING balance_cents AS "balanceCents"
        `;
        if (!updated[0]) {
          const account = await store.getCreditAccount(userId);
          return { ok: false, balanceAfterCents: account?.balanceCents ?? 0 };
        }
        const after = Number(updated[0].balanceCents);
        await tx`
          INSERT INTO polyagent_hosted_requests (request_id, user_id, reserve_cents, settled, created_at)
          VALUES (${requestId}, ${userId}, ${reserveCents}, FALSE, ${now})
        `;
        await tx`
          INSERT INTO polyagent_credit_ledger (id, user_id, kind, amount_cents, balance_after_cents, payment_id, request_id, created_at)
          VALUES (${`led_res_${requestId}`}, ${userId}, 'reserve', ${-reserveCents}, ${after}, NULL, ${requestId}, ${now})
        `;
        return { ok: true, balanceAfterCents: after };
      });
    },
    async settleCredits(userId, requestId, actualCents, reserveCents, now, usage) {
      return sql.begin(async (tx) => {
        const rows = await tx<Array<{ userId: string; settled: boolean }>>`
          SELECT user_id AS "userId", settled FROM polyagent_hosted_requests WHERE request_id = ${requestId} FOR UPDATE
        `;
        if (!rows[0] || rows[0].userId !== userId || rows[0].settled) {
          const account = await store.getCreditAccount(userId);
          return { ok: false, balanceAfterCents: account?.balanceCents ?? 0 };
        }
        // The usage detail rides on the same row as the debit, in the
        // same transaction — a settled call is never charged without
        // being logged. Without usage the columns stay NULL (old
        // callers, e.g. a settle that never saw usage).
        await tx`
          UPDATE polyagent_hosted_requests
          SET settled = TRUE, kind = ${usage?.kind ?? null}, model = ${usage?.model ?? null},
            input_tokens = ${usage?.inputTokens ?? null}, output_tokens = ${usage?.outputTokens ?? null},
            cached_tokens = ${usage?.cachedTokens ?? null}, search_calls = ${usage?.searchCalls ?? null},
            cost_cents = ${actualCents}, status = 'settled'
          WHERE request_id = ${requestId}
        `;
        const release = Math.max(0, reserveCents - actualCents);
        let after = 0;
        if (release > 0) {
          const updated = await tx<Array<{ balanceCents: number }>>`
            UPDATE polyagent_credit_accounts SET balance_cents = balance_cents + ${release}
            WHERE user_id = ${userId} RETURNING balance_cents AS "balanceCents"
          `;
          after = Number(updated[0].balanceCents);
          await tx`
            INSERT INTO polyagent_credit_ledger (id, user_id, kind, amount_cents, balance_after_cents, payment_id, request_id, created_at)
            VALUES (${`led_rel_${requestId}`}, ${userId}, 'release', ${release}, ${after}, NULL, ${requestId}, ${now})
          `;
        } else {
          const account = await store.getCreditAccount(userId);
          after = account?.balanceCents ?? 0;
        }
        await tx`
          INSERT INTO polyagent_credit_ledger (id, user_id, kind, amount_cents, balance_after_cents, payment_id, request_id, created_at)
          VALUES (${`led_spend_${requestId}`}, ${userId}, 'spend', ${-actualCents}, ${after}, NULL, ${requestId}, ${now})
        `;
        return { ok: true, balanceAfterCents: after };
      });
    },
    async releaseReserve(userId, requestId, reserveCents, now) {
      await sql.begin(async (tx) => {
        const rows = await tx<Array<{ userId: string; settled: boolean }>>`
          SELECT user_id AS "userId", settled FROM polyagent_hosted_requests WHERE request_id = ${requestId} FOR UPDATE
        `;
        if (!rows[0] || rows[0].userId !== userId || rows[0].settled) return;
        await tx`UPDATE polyagent_hosted_requests SET settled = TRUE WHERE request_id = ${requestId}`;
        const updated = await tx<Array<{ balanceCents: number }>>`
          UPDATE polyagent_credit_accounts SET balance_cents = balance_cents + ${reserveCents}
          WHERE user_id = ${userId} RETURNING balance_cents AS "balanceCents"
        `;
        await tx`
          INSERT INTO polyagent_credit_ledger (id, user_id, kind, amount_cents, balance_after_cents, payment_id, request_id, created_at)
          VALUES (${`led_rel_${requestId}`}, ${userId}, 'release', ${reserveCents}, ${Number(updated[0].balanceCents)}, NULL, ${requestId}, ${now})
        `;
      });
    },
    async sweepStaleReserves(olderThanMs, now) {
      return sql.begin(async (tx) => {
        const stale = await tx<Array<{ requestId: string; userId: string; reserveCents: number }>>`
          SELECT request_id AS "requestId", user_id AS "userId", reserve_cents AS "reserveCents"
          FROM polyagent_hosted_requests
          WHERE settled = FALSE AND created_at <= ${now - olderThanMs}
          ORDER BY created_at ASC LIMIT 100 FOR UPDATE
        `;
        let cents = 0;
        for (const row of stale) {
          const reserveCents = Number(row.reserveCents);
          await tx`UPDATE polyagent_hosted_requests SET settled = TRUE WHERE request_id = ${row.requestId}`;
          const updated = await tx<Array<{ balanceCents: number }>>`
            UPDATE polyagent_credit_accounts SET balance_cents = balance_cents + ${reserveCents}
            WHERE user_id = ${row.userId} RETURNING balance_cents AS "balanceCents"
          `;
          if (updated[0]) {
            await tx`
              INSERT INTO polyagent_credit_ledger (id, user_id, kind, amount_cents, balance_after_cents, payment_id, request_id, created_at)
              VALUES (${`led_rel_${row.requestId}`}, ${row.userId}, 'release', ${reserveCents}, ${Number(updated[0].balanceCents)}, NULL, ${row.requestId}, ${now})
              ON CONFLICT (id) DO NOTHING
            `;
            cents += reserveCents;
          }
        }
        return { released: stale.length, cents };
      });
    },
    async recordHostedToolCall(userId, toolName, now) {
      const requestId = `tool_${userId}_${now}_${Math.random().toString(36).slice(2, 10)}`;
      await sql`
        INSERT INTO polyagent_hosted_requests (request_id, user_id, reserve_cents, settled, created_at, kind, model, cost_cents, status)
        VALUES (${requestId}, ${userId}, 0, TRUE, ${now}, 'tool', ${toolName}, 0, 'settled')
      `;
    },
    async listHostedCalls(userId, limit = 50) {
      const rows = await sql<Array<Record<string, unknown>>>`
        SELECT request_id AS "requestId", user_id AS "userId", kind, model,
          input_tokens AS "inputTokens", output_tokens AS "outputTokens", cached_tokens AS "cachedTokens",
          search_calls AS "searchCalls", cost_cents AS "costCents", status, created_at AS "createdAt"
        FROM polyagent_hosted_requests
        WHERE user_id = ${userId} AND settled = TRUE AND kind IS NOT NULL
        ORDER BY created_at DESC LIMIT ${Math.max(1, Math.min(100, limit))}
      `;
      return rows.map((r) => ({
        requestId: String(r.requestId), userId: String(r.userId),
        kind: r.kind as HostedCallKind, model: String(r.model),
        inputTokens: r.inputTokens == null ? null : Number(r.inputTokens),
        outputTokens: r.outputTokens == null ? null : Number(r.outputTokens),
        cachedTokens: r.cachedTokens == null ? null : Number(r.cachedTokens),
        searchCalls: r.searchCalls == null ? null : Number(r.searchCalls),
        costCents: Number(r.costCents ?? 0),
        status: "settled" as const,
        createdAt: Number(r.createdAt),
      }));
    },
    async hostedUsageTotals(userId) {
      const rows = await sql<Array<{ calls: number; costCents: number; inputTokens: number; outputTokens: number }>>`
        SELECT COUNT(*)::bigint AS calls, COALESCE(SUM(cost_cents), 0)::bigint AS "costCents",
          COALESCE(SUM(input_tokens), 0)::bigint AS "inputTokens", COALESCE(SUM(output_tokens), 0)::bigint AS "outputTokens"
        FROM polyagent_hosted_requests WHERE user_id = ${userId} AND settled = TRUE AND kind IS NOT NULL
      `;
      const row = rows[0] ?? { calls: 0, costCents: 0, inputTokens: 0, outputTokens: 0 };
      return { calls: Number(row.calls), costCents: Number(row.costCents), inputTokens: Number(row.inputTokens), outputTokens: Number(row.outputTokens) };
    },
    async grantTrial(userId, cents, now) {
      return sql.begin(async (tx) => {
        const rows = await tx<Array<{ trialGrantedAt: number | null }>>`
          SELECT trial_granted_at AS "trialGrantedAt" FROM polyagent_credit_accounts WHERE user_id = ${userId} FOR UPDATE
        `;
        if (!rows[0]) {
          await tx`INSERT INTO polyagent_credit_accounts (user_id, balance_cents, trial_granted_at) VALUES (${userId}, ${cents}, ${now})`;
          await tx`
            INSERT INTO polyagent_credit_ledger (id, user_id, kind, amount_cents, balance_after_cents, payment_id, request_id, created_at)
            VALUES (${`led_trial_${userId}`}, ${userId}, 'trial', ${cents}, ${cents}, NULL, NULL, ${now})
          `;
          return true;
        }
        if (rows[0].trialGrantedAt != null) return false;
        const updated = await tx<Array<{ balanceCents: number }>>`
          UPDATE polyagent_credit_accounts SET balance_cents = balance_cents + ${cents}, trial_granted_at = ${now}
          WHERE user_id = ${userId} RETURNING balance_cents AS "balanceCents"
        `;
        await tx`
          INSERT INTO polyagent_credit_ledger (id, user_id, kind, amount_cents, balance_after_cents, payment_id, request_id, created_at)
          VALUES (${`led_trial_${userId}`}, ${userId}, 'trial', ${cents}, ${Number(updated[0].balanceCents)}, NULL, NULL, ${now})
        `;
        return true;
      });
    },
    async totalBonusCents(userId) {
      const rows = await sql<Array<{ total: number }>>`
        SELECT COALESCE(SUM(amount_cents), 0)::bigint AS total FROM polyagent_credit_ledger WHERE user_id = ${userId} AND kind = 'bonus'
      `;
      return Number(rows[0]?.total ?? 0);
    },
    async listLedger(userId, limit = 100) {
      const rows = await sql<CreditLedgerRow[]>`
        SELECT id, user_id AS "userId", kind, amount_cents AS "amountCents", balance_after_cents AS "balanceAfterCents",
          payment_id AS "paymentId", request_id AS "requestId", created_at AS "createdAt"
        FROM polyagent_credit_ledger WHERE user_id = ${userId} ORDER BY created_at DESC LIMIT ${limit}
      `;
      return rows.map((r) => ({ ...r, amountCents: Number(r.amountCents), balanceAfterCents: Number(r.balanceAfterCents), createdAt: Number(r.createdAt) }));
    },
    async adminStats() {
      const outstanding = await sql<Array<{ total: number }>>`SELECT COALESCE(SUM(balance_cents), 0)::bigint AS total FROM polyagent_credit_accounts`;
      const spent = await sql<Array<{ total: number }>>`SELECT COALESCE(SUM(-amount_cents), 0)::bigint AS total FROM polyagent_credit_ledger WHERE kind = 'spend'`;
      const credited = await sql<Array<{ kind: string; total: number }>>`
        SELECT kind, COALESCE(SUM(amount_cents), 0)::bigint AS total FROM polyagent_credit_ledger
        WHERE kind IN ('topup', 'bonus', 'trial') GROUP BY kind
      `;
      const creditedByKind: Record<string, number> = {};
      for (const row of credited) creditedByKind[row.kind] = Number(row.total);
      const usageTotals = await sql<Array<{ calls: number; costCents: number; inputTokens: number; outputTokens: number }>>`
        SELECT COUNT(*)::bigint AS calls, COALESCE(SUM(cost_cents), 0)::bigint AS "costCents",
          COALESCE(SUM(input_tokens), 0)::bigint AS "inputTokens", COALESCE(SUM(output_tokens), 0)::bigint AS "outputTokens"
        FROM polyagent_hosted_requests WHERE settled = TRUE AND kind IS NOT NULL
      `;
      const usageByModel = await sql<Array<{ model: string; calls: number; costCents: number }>>`
        SELECT model, COUNT(*)::bigint AS calls, COALESCE(SUM(cost_cents), 0)::bigint AS "costCents"
        FROM polyagent_hosted_requests WHERE settled = TRUE AND kind IS NOT NULL GROUP BY model ORDER BY "costCents" DESC
      `;
      const usageByKind = await sql<Array<{ kind: string; calls: number; costCents: number }>>`
        SELECT kind, COUNT(*)::bigint AS calls, COALESCE(SUM(cost_cents), 0)::bigint AS "costCents"
        FROM polyagent_hosted_requests WHERE settled = TRUE AND kind IS NOT NULL GROUP BY kind ORDER BY "costCents" DESC
      `;
      const totals = usageTotals[0] ?? { calls: 0, costCents: 0, inputTokens: 0, outputTokens: 0 };
      return {
        outstandingCents: Number(outstanding[0]?.total ?? 0), spentCents: Number(spent[0]?.total ?? 0), creditedByKind,
        usage: {
          calls: Number(totals.calls),
          costCents: Number(totals.costCents),
          inputTokens: Number(totals.inputTokens),
          outputTokens: Number(totals.outputTokens),
          byModel: usageByModel.map((r) => ({ model: r.model, calls: Number(r.calls), costCents: Number(r.costCents) })),
          byKind: usageByKind.map((r) => ({ kind: r.kind as HostedCallKind, calls: Number(r.calls), costCents: Number(r.costCents) })),
        },
      };
    },

    // --- Hosted routines (Postgres) ---
    async createRoutine(input) {
      const id = `rtn_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const next = nextRunAt(input.schedule, input.now);
      await sql`
        INSERT INTO polyagent_routines (id, user_id, name, prompt, schedule, research, email_results, enabled, paused, consecutive_failures, last_run_at, next_run_at, created_at, updated_at)
        VALUES (${id}, ${input.userId}, ${input.name}, ${input.prompt}, ${JSON.stringify(input.schedule)}, ${input.research === true}, ${input.emailResults === true}, TRUE, FALSE, 0, NULL, ${next}, ${input.now}, ${input.now})
      `;
      const created = await store.getRoutine(input.userId, id);
      if (!created) throw new Error("Could not create the routine.");
      return created;
    },
    async listRoutines(userId) {
      const rows = await sql<Array<Record<string, unknown>>>`
        SELECT id, user_id AS "userId", name, prompt, schedule, research,
          email_results AS "emailResults", enabled, paused,
          consecutive_failures AS "consecutiveFailures", last_run_at AS "lastRunAt",
          next_run_at AS "nextRunAt", created_at AS "createdAt", updated_at AS "updatedAt"
        FROM polyagent_routines WHERE user_id = ${userId} ORDER BY created_at ASC
      `;
      return rows.map(rowToRoutine);
    },
    async getRoutine(userId, id) {
      const rows = await sql<Array<Record<string, unknown>>>`
        SELECT id, user_id AS "userId", name, prompt, schedule, research,
          email_results AS "emailResults", enabled, paused,
          consecutive_failures AS "consecutiveFailures", last_run_at AS "lastRunAt",
          next_run_at AS "nextRunAt", created_at AS "createdAt", updated_at AS "updatedAt"
        FROM polyagent_routines WHERE id = ${id} AND user_id = ${userId}
      `;
      return rows[0] ? rowToRoutine(rows[0]) : null;
    },
    async updateRoutine(userId, id, patch) {
      const current = await store.getRoutine(userId, id);
      if (!current) return null;
      const next: RoutineRecord = {
        ...current,
        ...patch,
        schedule: patch.schedule ? { ...patch.schedule } : { ...current.schedule },
        updatedAt: patch.updatedAt ?? Date.now(),
      };
      await sql`
        UPDATE polyagent_routines SET name = ${next.name}, prompt = ${next.prompt}, schedule = ${JSON.stringify(next.schedule)},
          research = ${next.research}, email_results = ${next.emailResults},
          enabled = ${next.enabled}, paused = ${next.paused}, consecutive_failures = ${next.consecutiveFailures},
          last_run_at = ${next.lastRunAt}, next_run_at = ${next.nextRunAt}, updated_at = ${next.updatedAt}
        WHERE id = ${id} AND user_id = ${userId}
      `;
      return next;
    },
    async deleteRoutine(userId, id) {
      await sql.begin(async (tx) => {
        await tx`DELETE FROM polyagent_routine_runs WHERE routine_id = ${id} AND user_id = ${userId}`;
        await tx`DELETE FROM polyagent_routines WHERE id = ${id} AND user_id = ${userId}`;
      });
    },
    async createRoutineRun(input) {
      const id = `run_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      await sql`
        INSERT INTO polyagent_routine_runs (id, routine_id, user_id, status, needs_approval, result_text, note, cost_cents, balance_after_cents, started_at, finished_at)
        VALUES (${id}, ${input.routineId}, ${input.userId}, ${input.status}, ${input.needsApproval}, ${input.resultText}, ${input.note}, ${input.costCents}, ${input.balanceAfterCents}, ${input.startedAt}, ${input.finishedAt})
      `;
      return { id, ...input };
    },
    async listRoutineRuns(userId, routineId, limit = 20) {
      const rows = await sql<Array<Record<string, unknown>>>`
        SELECT id, routine_id AS "routineId", user_id AS "userId", status, needs_approval AS "needsApproval",
          result_text AS "resultText", note, cost_cents AS "costCents",
          balance_after_cents AS "balanceAfterCents", started_at AS "startedAt", finished_at AS "finishedAt"
        FROM polyagent_routine_runs WHERE user_id = ${userId} AND routine_id = ${routineId}
        ORDER BY started_at DESC LIMIT ${limit}
      `;
      return rows.map(rowToRoutineRun);
    },
    async listRecentRoutineRuns(userId, limit = 50) {
      const rows = await sql<Array<Record<string, unknown>>>`
        SELECT id, routine_id AS "routineId", user_id AS "userId", status, needs_approval AS "needsApproval",
          result_text AS "resultText", note, cost_cents AS "costCents",
          balance_after_cents AS "balanceAfterCents", started_at AS "startedAt", finished_at AS "finishedAt"
        FROM polyagent_routine_runs WHERE user_id = ${userId}
        ORDER BY started_at DESC LIMIT ${limit}
      `;
      return rows.map(rowToRoutineRun);
    },
    async claimDueRoutines(now, limit) {
      // SKIP LOCKED so two concurrent cron ticks never claim the same
      // routine; each claim advances nextRunAt past this tick.
      return sql.begin(async (tx) => {
        const rows = await tx<Array<Record<string, unknown>>>`
          SELECT id, user_id AS "userId", name, prompt, schedule, research,
            email_results AS "emailResults", enabled, paused,
            consecutive_failures AS "consecutiveFailures", last_run_at AS "lastRunAt",
            next_run_at AS "nextRunAt", created_at AS "createdAt", updated_at AS "updatedAt"
          FROM polyagent_routines
          WHERE enabled AND NOT paused AND next_run_at <= ${now}
          ORDER BY next_run_at ASC LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        `;
        const claimed: RoutineRecord[] = [];
        for (const row of rows) {
          const routine = rowToRoutine(row);
          const next: RoutineRecord = {
            ...routine,
            lastRunAt: now,
            nextRunAt: nextRunAt(routine.schedule, now),
            updatedAt: now,
          };
          await tx`
            UPDATE polyagent_routines SET last_run_at = ${now}, next_run_at = ${next.nextRunAt}, updated_at = ${now}
            WHERE id = ${routine.id}
          `;
          claimed.push(next);
        }
        return claimed;
      });
    },
  };
  return store;
}

function rowToRoutine(row: Record<string, unknown>): RoutineRecord {
  const schedule = row.schedule;
  const parsed: RoutineSchedule = typeof schedule === "string"
    ? (JSON.parse(schedule) as RoutineSchedule)
    : (schedule as RoutineSchedule);
  return {
    id: String(row.id),
    userId: String(row.userId),
    name: String(row.name),
    prompt: String(row.prompt),
    schedule: parsed,
    research: Boolean(row.research ?? false),
    emailResults: Boolean(row.emailResults ?? false),
    enabled: Boolean(row.enabled),
    paused: Boolean(row.paused),
    consecutiveFailures: Number(row.consecutiveFailures ?? 0),
    lastRunAt: row.lastRunAt == null ? null : Number(row.lastRunAt),
    nextRunAt: Number(row.nextRunAt),
    createdAt: Number(row.createdAt),
    updatedAt: Number(row.updatedAt),
  };
}

function rowToRoutineRun(row: Record<string, unknown>): RoutineRunRecord {
  return {
    id: String(row.id),
    routineId: String(row.routineId),
    userId: String(row.userId),
    status: row.status as RoutineRunStatus,
    needsApproval: Boolean(row.needsApproval),
    resultText: (row.resultText as string | null) ?? null,
    note: (row.note as string | null) ?? null,
    costCents: Number(row.costCents ?? 0),
    balanceAfterCents: row.balanceAfterCents == null ? null : Number(row.balanceAfterCents),
    startedAt: Number(row.startedAt),
    finishedAt: Number(row.finishedAt),
  };
}

let singleton: AccountStore | null = null;

export function resetAccountStoreForTests(): void {
  singleton = null;
}

export async function getAccountStore(): Promise<AccountStore> {
  if (singleton) return singleton;
  const url = process.env.POLYAGENT_DATABASE_URL || process.env.DATABASE_URL || "";
  if (!url) {
    // Fail closed in production: a memory store on Vercel would silently
    // lose every account on the next cold start. Dev/test may use memory.
    if (process.env.NODE_ENV === "production") {
      throw new Error("Account storage is not configured. Set POLYAGENT_DATABASE_URL or DATABASE_URL.");
    }
    singleton = new MemoryAccountStore();
    return singleton;
  }
  singleton = await createPostgresStore(url);
  return singleton;
}
