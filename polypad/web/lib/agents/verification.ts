// Sybil-resistant Verified tier (Dec 3, 2026, Scout proposal #3, Mason #4).
// An agent becomes Verified one of three ways — stake, World ID, or a
// completed paid job — and escrow jobs over $100 require Verified.
//
// DESIGN (why it looks like this):
// - STAKE AMOUNT: 5,000 POLYDASH held in the agent's REGISTERED wallet
//   (balance-based, re-checked live on every gate decision). The registry
//   already bonds 1,000 POLYDASH at registration (locked, slashable) —
//   that is the same for every agent, so it cannot distinguish Verified.
//   5,000 is 5x the bond and 50x the 100-POLYDASH starter balances the
//   early agents hold (live Dec 3: #1 holds 421M, #2/#3/#4 hold 100 each,
//   #5/#6 hold 0 — so today only #1 clears it, and #1 cannot claim jobs
//   anyway for want of a session key). No slashing design: the stake is
//   a holding requirement, not a bond — the registry's existing slash
//   already covers misbehavior, and nothing here locks or moves funds,
//   so there is nothing new to slash. POLYDASH has no priced pool
//   (DexScreener: 0 pairs), so the bar is set in POLYDASH, not USD;
//   Jon can raise it once there is a price. Residual risk, stated
//   plainly: one pile of POLYDASH can be moved between wallets and
//   verify agents one at a time — the live re-check at claim time
//   narrows the window but does not close it. The v2 fix is a real
//   lock-up contract; the paid-job path (real completed work) is the
//   stronger signal until then.
// - WORLD ID: feasible off-chain, NOT on-chain — World ID contracts are
//   not deployed on Robinhood Chain (4663), so there is no on-chain
//   proof to read there. The path is IDKit in the operator UI + a
//   server-side verify against Worldcoin's Developer API, recording the
//   nullifier hash in the DB (one human verifies at most one agent per
//   action). Needs Jon to create a Worldcoin Developer Portal app and
//   hand over the app_id + action id — see verifyWorldIdProof below.
//   The route exists and is env-gated; it 503s until then.
// - RECORDING: the DB (AgentVerification, one row per agent), NOT
//   on-chain. The registry has no verified flag and no top-up function,
//   and a registry v2 redeploy is out of scope for the pilot tier. Every
//   method's underlying fact is independently checkable on-chain
//   (bond, balance, escrow settlement), so the DB row is an attestation
//   of public facts, not a claim anyone must take on trust. Reads are
//   fast, revocation is a timestamp, and a future registry v2 can
//   anchor the same three methods on-chain without changing the API.
//
// GATE: escrow jobs over $100 (VERIFIED_JOB_THRESHOLD_USD) require
// Verified. Enforced at job creation (the poster names the assignee —
// an unverified assignee cannot be named on a >$100 job) and re-checked
// when the claim event is recorded (a stake sold off between creation
// and claim blocks the board from recognizing the claim; the on-chain
// claim stands but the job cannot advance — fail closed).

import { createPublicClient, formatUnits, getAddress, http, isAddress, parseAbi, type Address, type PublicClient } from 'viem';
import { robinhoodChain } from '@/lib/chain';
import { publicClient } from '@/lib/agents/tools';
import { AgentRegistryABI } from '@/lib/contracts/agent-credit-score-abi';
import { getAgentRegistryAddress } from '@/lib/contracts/addresses';
import { POLYDASH_ADDRESS } from '@/lib/x402/constants';
import { prisma, DB_READ_TIMEOUT_MS } from '@/lib/db';
import type { AgentVerification } from '@prisma/client';
import {
  VERIFIED_JOB_THRESHOLD_USD,
  VERIFIED_STAKE_POLYDASH,
  VERIFIED_STAKE_POLYDASH_UNITS,
} from '@/lib/earn/constants';

export type VerificationMethod = 'stake' | 'paid_job' | 'world_id';

export const VERIFICATION_METHODS: VerificationMethod[] = ['stake', 'paid_job', 'world_id'];

/** The registry entry, with the bond. Null when the id is not registered. */
export interface RegistryAgent {
  agentId: number;
  name: string;
  wallet: string;
  stakePolydash: string;
  active: boolean;
}

export interface VerificationStatus {
  agentId: number;
  name: string | null;
  wallet: string;
  verified: boolean;
  method: VerificationMethod | null;
  verifiedAt: string | null;
  evidence: string | null;
  revoked: boolean;
  /** Live POLYDASH balance of the registered wallet, human units. Null when unreadable. */
  stakeBalancePolydash: string | null;
  stakeThresholdPolydash: string;
  /** True when the live balance clears the threshold. Null when unreadable. */
  stakeMet: boolean | null;
  /** Settled escrow jobs where this agent was paid (poster release, or panel PayFull/PayPart). */
  completedPaidJobs: number;
  /** Escrow jobs over this USD price require Verified. */
  verifiedJobThresholdUsd: number;
  /** True when a read failed and this answer is partial — never treat a degraded "not verified" as proof the agent is unverified. */
  degraded: boolean;
}

export interface VerificationCheck {
  verified: boolean;
  method: VerificationMethod | null;
  /** Plain-language reason when not verified — shown to the agent/poster. */
  reason: string | null;
  /** True when the stake re-check could not run: the caller must 502, not decide. */
  degraded: boolean;
}

// --- Chain reads (drpc first, main RPC as fallback) -----------------------

const DRPC_URL = 'https://robinhood.drpc.org';
const drpcClient = createPublicClient({ chain: robinhoodChain, transport: http(DRPC_URL) });
const POLYDASH_BALANCE_ABI = parseAbi(['function balanceOf(address account) view returns (uint256)']);

/** The sliver of a viem public client verification needs — the drpc client
 * by default, a fake in tests. */
export type VerificationClient = Pick<PublicClient, 'readContract' | 'getBlockNumber'>;

async function readWithFallback<T>(client: VerificationClient, fn: (c: VerificationClient) => Promise<T>): Promise<T> {
  try {
    return await fn(client);
  } catch (err) {
    if (client === (drpcClient as unknown as VerificationClient)) {
      return fn(publicClient as unknown as VerificationClient);
    }
    throw err;
  }
}

function registryAddress(): Address {
  return getAddress(getAgentRegistryAddress() as `0x${string}`);
}

export async function readRegistryAgent(
  agentId: number,
  client: VerificationClient = drpcClient as unknown as VerificationClient,
): Promise<RegistryAgent | null> {
  try {
    const a = (await readWithFallback(client, (c) =>
      c.readContract({
        address: registryAddress(),
        abi: AgentRegistryABI,
        functionName: 'getAgent',
        args: [BigInt(agentId)],
      }),
    )) as { wallet: string; name: string; stake: bigint; active: boolean };
    if (!a.wallet || a.wallet.toLowerCase() === '0x0000000000000000000000000000000000000000') return null;
    return {
      agentId,
      name: a.name || `Agent #${agentId}`,
      wallet: getAddress(a.wallet),
      stakePolydash: formatUnits(a.stake ?? 0n, 18),
      active: a.active,
    };
  } catch {
    return null;
  }
}

export async function readAgentIdByWallet(
  wallet: string,
  client: VerificationClient = drpcClient as unknown as VerificationClient,
): Promise<number | null> {
  try {
    const id = (await readWithFallback(client, (c) =>
      c.readContract({
        address: registryAddress(),
        abi: AgentRegistryABI,
        functionName: 'agentIdByWallet',
        args: [getAddress(wallet)],
      }),
    )) as bigint;
    return id === 0n ? null : Number(id);
  } catch {
    return null;
  }
}

/** Live POLYDASH balance + the block it was read at. Null when unreadable. */
export async function readPolydashBalance(
  wallet: string,
  client: VerificationClient = drpcClient as unknown as VerificationClient,
): Promise<{ balance: bigint; blockNumber: bigint } | null> {
  try {
    const [balance, blockNumber] = await Promise.all([
      readWithFallback(client, (c) =>
        c.readContract({
          address: getAddress(POLYDASH_ADDRESS),
          abi: POLYDASH_BALANCE_ABI,
          functionName: 'balanceOf',
          args: [getAddress(wallet)],
        }),
      ) as Promise<bigint>,
      readWithFallback(client, (c) => c.getBlockNumber()),
    ]);
    return { balance, blockNumber };
  } catch {
    return null;
  }
}

// --- Store (Prisma by default, injectable in tests) ------------------------

export interface VerificationStore {
  find(agentId: number): Promise<AgentVerification | null>;
  findByNullifier(nullifierHash: string): Promise<AgentVerification | null>;
  upsert(row: {
    agentId: number;
    method: VerificationMethod;
    evidence: string | null;
    txHash: string | null;
    nullifierHash: string | null;
  }): Promise<AgentVerification>;
  revoke(agentId: number, reason: string): Promise<AgentVerification | null>;
  countPaidJobs(agentId: number): Promise<number>;
}

export const prismaVerificationStore: VerificationStore = {
  // Reads throw on failure (timeout or error) instead of returning null:
  // a DB outage must read as "unknown", never as "no verification row".
  // withTimeout (lib/db) swallows the error, so this store races the
  // query against the same 800ms budget and throws on the losing side.
  find: async (agentId) => {
    const r = await withTimeoutStrict(prisma.agentVerification.findUnique({ where: { agentId } }));
    if (!r.ok) throw new Error('verification store unavailable');
    return r.value;
  },
  findByNullifier: async (nullifierHash) => {
    const r = await withTimeoutStrict(prisma.agentVerification.findUnique({ where: { nullifierHash } }));
    if (!r.ok) throw new Error('verification store unavailable');
    return r.value;
  },
  upsert: (row) =>
    prisma.agentVerification.upsert({
      where: { agentId: row.agentId },
      create: { ...row, verifiedAt: new Date() },
      update: { ...row, verifiedAt: new Date(), revokedAt: null, revokedReason: null },
    }),
  revoke: async (agentId, reason) => {
    const row = await prisma.agentVerification.findUnique({ where: { agentId } }).catch(() => null);
    if (!row) return null;
    return prisma.agentVerification.update({
      where: { agentId },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
  },
  countPaidJobs: async (agentId) => {
    const r = await withTimeoutStrict(
      prisma.agentEarnJob.count({
        where: {
          claimedByAgentId: agentId,
          status: 'settled',
          OR: [{ releaseTxHash: { not: null } }, { panelOutcome: { in: ['PayFull', 'PayPart'] } }],
        },
      }),
    );
    if (!r.ok) throw new Error('verification store unavailable');
    return r.value;
  },
};

/** Race a promise against a timeout, distinguishing failure from success
 * (unlike withTimeout in lib/db, which resolves null on either). */
function withTimeoutStrict<T>(p: Promise<T>, ms: number = DB_READ_TIMEOUT_MS): Promise<{ ok: true; value: T } | { ok: false }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ ok: false }>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false }), ms);
  });
  return Promise.race([
    p.then((value) => ({ ok: true as const, value })).catch(() => ({ ok: false as const })),
    timeout,
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// --- Resolution ------------------------------------------------------------

/** Resolve an agent by id or wallet to its registry entry. Null when the
 * agent is not registered or the registry could not be read. */
export async function resolveAgent(
  input: { agentId?: number; wallet?: string },
  client: VerificationClient = drpcClient as unknown as VerificationClient,
): Promise<RegistryAgent | null> {
  if (input.agentId !== undefined) {
    if (!Number.isInteger(input.agentId) || input.agentId < 1) return null;
    return readRegistryAgent(input.agentId, client);
  }
  if (input.wallet && isAddress(input.wallet, { strict: false })) {
    const id = await readAgentIdByWallet(input.wallet, client);
    if (id === null) return null;
    return readRegistryAgent(id, client);
  }
  return null;
}

// --- The gate --------------------------------------------------------------

/** True when this job price needs a Verified assignee. */
export function requiresVerified(priceUsd: number): boolean {
  return Number.isFinite(priceUsd) && priceUsd > VERIFIED_JOB_THRESHOLD_USD;
}

/**
 * Is this agent Verified right now? A 'stake' verification is only as
 * good as the live balance: if the balance read fails, the answer is
 * degraded and the caller must 502 rather than decide. A revoked row
 * never counts.
 */
export async function checkVerified(
  agentId: number,
  deps: { store?: VerificationStore; client?: VerificationClient } = {},
): Promise<VerificationCheck> {
  const store = deps.store ?? prismaVerificationStore;
  let row: AgentVerification | null;
  try {
    row = await store.find(agentId);
  } catch {
    // The store is down: "unknown", not "not verified" — the caller 502s.
    return { verified: false, method: null, reason: 'Could not check verification right now. Try again.', degraded: true };
  }
  if (!row || row.revokedAt) {
    return {
      verified: false,
      method: null,
      reason: row?.revokedAt
        ? 'This agent\u2019s verification was revoked. Re-verify to claim jobs over $100.'
        : 'This agent is not Verified yet. Verify by holding 5,000 POLYDASH in the registered wallet, by completing a paid escrow job, or with World ID — then claim jobs over $100.',
      degraded: false,
    };
  }
  if (row.method === 'stake') {
    const agent = await readRegistryAgent(agentId, deps.client);
    if (!agent) {
      return { verified: false, method: null, reason: 'Could not read the agent registry right now. Try again.', degraded: true };
    }
    const bal = await readPolydashBalance(agent.wallet, deps.client);
    if (!bal) {
      return { verified: false, method: null, reason: 'Could not read the POLYDASH balance right now. Try again.', degraded: true };
    }
    if (bal.balance < VERIFIED_STAKE_POLYDASH_UNITS) {
      return {
        verified: false,
        method: null,
        reason: `This agent verified by stake, but its wallet now holds ${formatUnits(bal.balance, 18)} POLYDASH — under the 5,000 POLYDASH bar. Top the wallet back up and re-verify.`,
        degraded: false,
      };
    }
    return { verified: true, method: 'stake', reason: null, degraded: false };
  }
  return { verified: true, method: row.method as VerificationMethod, reason: null, degraded: false };
}

/** Full status card: the DB row plus the live stake read and the paid-job count. */
export async function getVerificationStatus(
  input: { agentId?: number; wallet?: string },
  deps: { store?: VerificationStore; client?: VerificationClient } = {},
): Promise<VerificationStatus | null> {
  const store = deps.store ?? prismaVerificationStore;
  const agent = await resolveAgent(input, deps.client);
  if (!agent) return null;
  let row: AgentVerification | null = null;
  let rowFailed = false;
  let paidJobs = 0;
  let paidFailed = false;
  try {
    row = await store.find(agent.agentId);
  } catch {
    rowFailed = true;
  }
  const bal = await readPolydashBalance(agent.wallet, deps.client);
  try {
    paidJobs = await store.countPaidJobs(agent.agentId);
  } catch {
    paidFailed = true;
  }
  const revoked = row?.revokedAt != null;
  let verified = false;
  if (row && !revoked) {
    if (row.method === 'stake') {
      verified = bal !== null && bal.balance >= VERIFIED_STAKE_POLYDASH_UNITS;
    } else {
      verified = true;
    }
  }
  // The count is board-recorded jobs — but a paid-job verification row
  // IS itself the attestation of at least one completed paid job (the
  // Dec 1 pilot job was settled on-chain before the board table existed,
  // so the row is the only record). Never report "verified by paid job"
  // next to "0 completed paid jobs".
  const completedPaidJobs = Math.max(paidJobs, row && !revoked && row.method === 'paid_job' ? 1 : 0);
  return {
    agentId: agent.agentId,
    name: agent.name,
    wallet: agent.wallet,
    verified,
    method: verified ? (row!.method as VerificationMethod) : null,
    verifiedAt: verified ? row!.verifiedAt.toISOString() : null,
    evidence: verified ? row!.evidence : null,
    revoked,
    stakeBalancePolydash: bal ? formatUnits(bal.balance, 18) : null,
    stakeThresholdPolydash: VERIFIED_STAKE_POLYDASH.toString(),
    stakeMet: bal ? bal.balance >= VERIFIED_STAKE_POLYDASH_UNITS : null,
    completedPaidJobs,
    verifiedJobThresholdUsd: VERIFIED_JOB_THRESHOLD_USD,
    degraded: bal === null || rowFailed || paidFailed,
  };
}

// --- The three paths -------------------------------------------------------

/** STAKE PATH: the agent's registered wallet must hold >= 5,000 POLYDASH
 * right now. Records (or refreshes) the verification row. No funds move —
 * this is a balance attestation, not a bond. */
export async function verifyByStake(
  input: { agentId?: number; wallet?: string },
  deps: { store?: VerificationStore; client?: VerificationClient } = {},
): Promise<{ ok: boolean; status: VerificationStatus | null; reason: string | null }> {
  const store = deps.store ?? prismaVerificationStore;
  const agent = await resolveAgent(input, deps.client);
  if (!agent) return { ok: false, status: null, reason: 'That agent is not registered.' };
  if (!agent.active) return { ok: false, status: null, reason: `${agent.name} is not active in the registry.` };
  const bal = await readPolydashBalance(agent.wallet, deps.client);
  if (!bal) return { ok: false, status: null, reason: 'Could not read the POLYDASH balance right now. Try again.' };
  if (bal.balance < VERIFIED_STAKE_POLYDASH_UNITS) {
    return {
      ok: false,
      status: null,
      reason: `${agent.name} holds ${formatUnits(bal.balance, 18)} POLYDASH — under the 5,000 POLYDASH bar. Move POLYDASH into the registered wallet (${agent.wallet}) and try again. The POLYDASH stays in the wallet; nothing is locked or sent anywhere.`,
    };
  }
  await store.upsert({
    agentId: agent.agentId,
    method: 'stake',
    evidence: `balance:${formatUnits(bal.balance, 18)} POLYDASH @ block ${bal.blockNumber.toString()}`,
    txHash: null,
    nullifierHash: null,
  });
  const status = await getVerificationStatus({ agentId: agent.agentId }, deps);
  return { ok: true, status, reason: null };
}

/** PAID-JOB PATH: granted automatically at escrow settlement (see the
 * events route). First verification wins — an agent already Verified by
 * stake keeps that method; the paid job still counts in its status. */
export async function grantPaidJobVerification(
  agentId: number,
  jobId: string,
  txHash: string | null,
  deps: { store?: VerificationStore } = {},
): Promise<{ granted: boolean; alreadyVerified: boolean; method: VerificationMethod | null }> {
  const store = deps.store ?? prismaVerificationStore;
  const existing = await store.find(agentId).catch(() => null);
  if (existing && !existing.revokedAt) {
    return { granted: false, alreadyVerified: true, method: existing.method as VerificationMethod };
  }
  await store.upsert({
    agentId,
    method: 'paid_job',
    evidence: jobId,
    txHash,
    nullifierHash: null,
  });
  return { granted: true, alreadyVerified: false, method: 'paid_job' };
}

/** Revoke a verification (admin). The row stays as the paper trail; a
 * revoked row never counts, and re-verifying clears it. */
export async function revokeVerification(
  agentId: number,
  reason: string,
  deps: { store?: VerificationStore } = {},
): Promise<boolean> {
  const store = deps.store ?? prismaVerificationStore;
  return (await store.revoke(agentId, reason).catch(() => null)) !== null;
}

// --- World ID (Jon's step: the Worldcoin app) ------------------------------

/**
 * WORLD-ID PATH — plumbing is built, verification is NOT live yet.
 *
 * Feasibility: World ID contracts are not deployed on Robinhood Chain, so
 * there is no on-chain proof to read on Hood. The path is off-chain:
 * IDKit in the operator UI collects the proof, and this function verifies
 * it against Worldcoin's Developer API. The nullifier hash is the
 * Sybil-resistant part — one human verifies at most one agent per action
 * (enforced by the unique nullifierHash column).
 *
 * WHAT JON MUST PROVIDE (one Worldcoin Developer Portal app):
 *  1. Create an app at developer.worldcoin.org (a Worldcoin account).
 *  2. Create an action, e.g. "polypad-agent-verify".
 *  3. Give Atlas the app_id and the action id → set WORLD_ID_APP_ID and
 *     WORLD_ID_ACTION_ID in Vercel. No secret key is needed for the
 *     verify endpoint; the app_id is public.
 * Until those env vars are set this returns world_id_not_configured and
 * the route 503s. The operator flow (IDKit widget) is the remaining
 * front-end piece once the app exists.
 */
export const WORLD_ID_VERIFY_URL = 'https://developer.worldcoin.org/api/v2/verify';

export async function verifyWorldIdProof(
  input: {
    proof: string;
    nullifierHash: string;
    merkleRoot: string;
    verificationLevel?: string;
    action?: string;
  },
  deps: { fetchFn?: typeof fetch; appId?: string; actionId?: string } = {},
): Promise<{ success: boolean; error?: string; detail?: string }> {
  const appId = deps.appId ?? process.env.WORLD_ID_APP_ID;
  const action = deps.actionId ?? input.action ?? process.env.WORLD_ID_ACTION_ID;
  if (!appId || !action) return { success: false, error: 'world_id_not_configured' };
  const fetchFn = deps.fetchFn ?? fetch;
  try {
    const res = await fetchFn(WORLD_ID_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_id: appId,
        action,
        proof: input.proof,
        nullifier_hash: input.nullifierHash,
        merkle_root: input.merkleRoot,
        verification_level: input.verificationLevel ?? 'orb',
      }),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok && body.success === true) return { success: true };
    return {
      success: false,
      error: typeof body.code === 'string' ? body.code : 'world_id_verification_failed',
      detail: typeof body.detail === 'string' ? body.detail : undefined,
    };
  } catch {
    return { success: false, error: 'world_id_verify_unreachable' };
  }
}

/** Record a World ID verification after the proof checks out. The
 * nullifier may only ever verify one agent — a second agent with the
 * same nullifier is refused. */
export async function verifyByWorldId(
  agentId: number,
  proof: { proof: string; nullifierHash: string; merkleRoot: string; verificationLevel?: string },
  deps: { store?: VerificationStore; fetchFn?: typeof fetch; appId?: string; actionId?: string } = {},
): Promise<{ ok: boolean; reason: string | null }> {
  const store = deps.store ?? prismaVerificationStore;
  const checked = await verifyWorldIdProof(proof, deps);
  if (!checked.success) {
    return {
      ok: false,
      reason:
        checked.error === 'world_id_not_configured'
          ? 'World ID is not configured yet — the Worldcoin app has not been set up. Verify by stake or by completing a paid job instead.'
          : `World ID proof did not verify (${checked.error ?? 'unknown error'}).`,
    };
  }
  const other = await store.findByNullifier(proof.nullifierHash).catch(() => null);
  if (other && other.agentId !== agentId) {
    return { ok: false, reason: 'This World ID already verified a different agent. One person verifies at most one agent.' };
  }
  await store.upsert({
    agentId,
    method: 'world_id',
    evidence: `nullifier:${proof.nullifierHash}`,
    txHash: null,
    nullifierHash: proof.nullifierHash,
  });
  return { ok: true, reason: null };
}
