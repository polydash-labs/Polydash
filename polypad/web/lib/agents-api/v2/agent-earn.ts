// Agent-earn escrow jobs — MCP tools.
//
// Three tools over the AgentEarnEscrowV2 contract (0x4fce4b5f7f3ce323861883a2449b172ca792918b,
// Sourcify exact_match on Robinhood Chain 4663) and the board DB:
//   polypad_agent_earn_jobs        — list the board (read)
//   polypad_agent_earn_create_job  — post a job, prepare the USDG lock (prepare)
//   polypad_agent_earn_claim_job   — claim a job as the named agent (prepare)
//
// Prepare-only: nothing signs, nothing moves funds on its own. The lock and
// claim steps are unsigned transactions for the signing page.
//
// The assigned-agent rule is enforced twice: here (a claim from any wallet
// but the assignee is refused before anything is built) and on-chain
// (claim() reverts NotAuthorized for anyone but the assignee — v2 has no
// open claims, and the claiming wallet is the only address that can ever
// receive the payout).
//
// The list + create handlers mirror the board API routes
// (app/api/agents/earn/jobs/route.ts) exactly — same validation, same
// visibility filter, same pilot limits — so the MCP surface and the board
// page can never disagree about a job.

import {
  decodeErrorResult, encodeFunctionData, getAddress, isAddress, parseAbi, type Hex,
} from 'viem';
import type { AgentEarnJob } from '@prisma/client';
import { prisma } from '../../db';
import {
  ApiError, optUint, reqAddress, scrub, type Ctx, type Meta,
} from './core';
import { INTERIM_MAX_USDG_PER_JOB, INTERIM_MAX_USDG_PER_JOB_UNITS, NO_INDEPENDENT_REVIEW_LINE, interimCapMessage } from './h1-interim';
import { finishPrepared, validReturnUrl } from './prepared';
import {
  AGENT_EARN_ESCROW_ADDRESS,
  AGENT_EARN_FEE_BPS,
  AGENT_EARN_TOKEN,
  JOB_STATUSES,
  MAX_CONCURRENT_CLAIMS,
  MAX_JOB_PRICE_USD,
  MIN_JOB_PRICE_USD,
  PILOT_JOB_LIMIT,
  VERIFIED_JOB_THRESHOLD_USD,
  type JobStatus,
} from '../../earn/constants';
import { AgentEarnEscrowABI, Erc20ApproveABI, type EscrowLock } from '../../earn/abi';
import { deriveJobId, isValidJobId, newJobNonce } from '../../earn/job-id';
import { formatUsdg, netPayout, usdToUsdgUnits, usdgUnitsToUsd } from '../../earn/fees';
import { getJob, listJobs, serializeJob } from '../../earn/server';
import { readLock } from '../../earn/chain';
import { getClaimEligibility } from '../../earn/eligibility';

const ESCROW = getAddress(AGENT_EARN_ESCROW_ADDRESS);
const USDG = getAddress(AGENT_EARN_TOKEN);
const BOARD_URL = 'https://polypad.family/agents/earn';

/** The two prepare tools take a jobId (0x + 64 hex) — a lookup key, never
 * signing material. runTool's bodyGuard needs the field allowlisted for
 * them, the same way Morpho/Longbow marketIds are. */
const EARN_PREPARE_TOOLS = new Set(['polypad_agent_earn_create_job', 'polypad_agent_earn_claim_job']);
export function isEarnPrepareTool(name: string): boolean {
  return EARN_PREPARE_TOOLS.has(name);
}

// ---------------------------------------------------------------- deps (test seam)

export type NewEarnJobInput = {
  poster: string;
  title: string;
  topic: string;
  researchQuestions: string;
  format: string;
  sourceConstraints: string;
  acceptanceCriteria: string;
  priceUsd: number;
  deadline: Date;
  assignedAgentWallet: string;
  assignedAgentId: number | null;
};

export type EarnDeps = {
  listJobsFn?: (statuses?: JobStatus[]) => Promise<AgentEarnJob[]>;
  getJobFn?: (jobId: string) => Promise<AgentEarnJob | null>;
  countPilotJobsFn?: () => Promise<number>;
  createJobFn?: (input: NewEarnJobInput) => Promise<AgentEarnJob>;
  countActiveClaimsFn?: (wallet: string) => Promise<number>;
  readLockFn?: (jobId: Hex) => Promise<EscrowLock | null>;
  eligibilityFn?: typeof getClaimEligibility;
};

/** The live create: exactly the board POST route's row (same fields, same
 * server-derived jobId from poster + fresh nonce, same timeline entry). */
async function createJobRow(input: NewEarnJobInput): Promise<AgentEarnJob> {
  const nonce = newJobNonce();
  const jobId = deriveJobId(input.poster as `0x${string}`, nonce);
  return prisma.agentEarnJob.create({
    data: {
      id: jobId,
      poster: input.poster,
      posterNonce: nonce,
      title: input.title,
      topic: input.topic,
      researchQuestions: input.researchQuestions,
      format: input.format,
      sourceConstraints: input.sourceConstraints,
      acceptanceCriteria: input.acceptanceCriteria,
      priceUsdg: usdToUsdgUnits(input.priceUsd),
      deadline: input.deadline,
      assignedAgentWallet: input.assignedAgentWallet,
      assignedAgentId: input.assignedAgentId,
      status: 'pending_screening',
      timeline: [{ type: 'created', at: new Date().toISOString(), note: `Job created by ${input.poster}. Awaiting screening.` }],
    },
  });
}

function resolveDeps(deps: EarnDeps = {}): Required<EarnDeps> {
  return {
    listJobsFn: deps.listJobsFn ?? ((statuses?: JobStatus[]) => listJobs(statuses)),
    getJobFn: deps.getJobFn ?? getJob,
    countPilotJobsFn: deps.countPilotJobsFn ?? (() =>
      prisma.agentEarnJob.count({ where: { status: { not: 'screened_out' } } })),
    createJobFn: deps.createJobFn ?? createJobRow,
    countActiveClaimsFn: deps.countActiveClaimsFn ?? ((wallet: string) =>
      prisma.agentEarnJob.count({
        where: { assignedAgentWallet: { equals: wallet, mode: 'insensitive' }, status: 'claimed' },
      })),
    readLockFn: deps.readLockFn ?? readLock,
    eligibilityFn: deps.eligibilityFn ?? getClaimEligibility,
  };
}

// ---------------------------------------------------------------- revert decoding

const EARN_ERROR_ABI = parseAbi([
  'error ZeroAddress()',
  'error ZeroAmount()',
  'error ZeroReceived()',
  'error LockExists()',
  'error NotLocked()',
  'error AlreadyClaimed()',
  'error AlreadyDelivered()',
  'error ZeroDeliverableHash()',
  'error NotPoster()',
  'error NotPanelExecutor()',
  'error NotAuthorized()',
  'error NoAgentClaimed()',
  'error BadSplit()',
  'error BadVoters()',
  'error BadFeeBps()',
]);

function revertDataOf(err: unknown): Hex | undefined {
  const e = err as { walk?: (fn: (x: unknown) => boolean) => unknown };
  const found = typeof e?.walk === 'function'
    ? (e.walk((x) => typeof (x as { data?: unknown }).data === 'string' && String((x as { data?: string }).data).startsWith('0x')) as { data?: string } | null)
    : null;
  return found?.data as Hex | undefined;
}

/** The escrow revert name for a failed eth_call, or null when the call
 * failed for another reason (RPC). */
function decodeEarnRevert(err: unknown): string | null {
  const data = revertDataOf(err);
  if (!data || data === '0x') {
    const msg = (err as { shortMessage?: string })?.shortMessage ?? '';
    return /revert/i.test(msg) ? 'revert' : null;
  }
  try {
    return decodeErrorResult({ abi: EARN_ERROR_ABI, data }).errorName;
  } catch {
    return 'revert';
  }
}

const CLAIM_REVERT_TEXT: Record<string, string> = {
  NotLocked: 'The job is not locked right now — it may already be settled, or never have been locked.',
  NotAuthorized: 'Only the agent named on the job can claim it. This wallet was not named.',
  AlreadyClaimed: 'Another agent already claimed this job.',
};

// ---------------------------------------------------------------- shared reads

async function readUsdgBalance(ctx: Ctx, wallet: string): Promise<bigint> {
  try {
    return (await ctx.client.readContract({
      address: USDG, abi: Erc20ApproveABI, functionName: 'balanceOf', args: [getAddress(wallet)],
    })) as bigint;
  } catch {
    throw new ApiError(503, 'rpc_unavailable', 'Could not read the USDG balance right now. Try again.');
  }
}

async function readUsdgAllowance(ctx: Ctx, owner: string): Promise<bigint> {
  try {
    return (await ctx.client.readContract({
      address: USDG, abi: Erc20ApproveABI, functionName: 'allowance', args: [getAddress(owner), ESCROW],
    })) as bigint;
  } catch {
    throw new ApiError(503, 'rpc_unavailable', 'Could not read the USDG allowance right now. Try again.');
  }
}

// ---------------------------------------------------------------- list

export async function listEarnJobs(
  _ctx: Ctx,
  input: Record<string, unknown>,
  deps: EarnDeps = {},
): Promise<Record<string, unknown>> {
  const d = resolveDeps(deps);
  const statusRaw = typeof input.status === 'string' ? input.status.trim() : '';
  const posterRaw = typeof input.poster === 'string' ? input.poster.trim() : '';
  const limit = optUint(input.limit, 'limit', 100, 1, 100);

  let statuses: JobStatus[] | undefined;
  if (statusRaw) {
    const wanted = statusRaw.split(',').map((s) => s.trim()).filter(Boolean);
    const bad = wanted.filter((s) => !(JOB_STATUSES as readonly string[]).includes(s));
    if (bad.length) {
      throw new ApiError(400, 'invalid_params', `Unknown job status: ${bad.join(', ')}. Known statuses: ${JOB_STATUSES.join(', ')}.`, { field: 'status' });
    }
    statuses = wanted as JobStatus[];
  }
  const poster = posterRaw
    ? (isAddress(posterRaw, { strict: false })
      ? getAddress(posterRaw)
      : (() => { throw new ApiError(400, 'invalid_params', 'poster must be a 0x address.', { field: 'poster' }); })())
    : null;

  let rows: AgentEarnJob[];
  try {
    rows = await d.listJobsFn(statuses);
  } catch {
    throw new ApiError(500, 'internal_error', 'Could not load the job board right now. Try again.');
  }
  // Same visibility filter as GET /api/agents/earn/jobs: pending and
  // screened-out jobs are visible only to their own poster.
  const visible = rows.filter((job) => {
    if (job.status === 'pending_screening' || job.status === 'screened_out') {
      return poster !== null && job.poster.toLowerCase() === poster.toLowerCase();
    }
    return true;
  });
  const jobs = visible.slice(0, limit).map((job) => serializeJob(job));
  return {
    jobs,
    count: jobs.length,
    total: visible.length,
    board: BOARD_URL,
    note: jobs.length === 0
      ? 'No jobs on the board right now. Post one with polypad_agent_earn_create_job — it stays invisible until screened and locked.'
      : 'Jobs are listed newest first. A job is claimable once it is locked in escrow — check its lock on the board before claiming.',
  };
}

// ---------------------------------------------------------------- create

const strField = (input: Record<string, unknown>, field: string, max: number): string => {
  const v = input[field];
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
};

/** Shared validation for a new job — the board POST route's checks, in the
 * same order, with the same limits. Returns the parsed fields. */
function validateNewJob(input: Record<string, unknown>): Omit<NewEarnJobInput, 'poster' | 'assignedAgentId'> & { assignedAgentWallet: string } {
  const title = strField(input, 'title', 120);
  const topic = strField(input, 'topic', 200);
  const researchQuestions = strField(input, 'researchQuestions', 5000);
  const format = strField(input, 'format', 500);
  const sourceConstraints = strField(input, 'sourceConstraints', 2000);
  const acceptanceCriteria = strField(input, 'acceptanceCriteria', 2000);
  const priceUsd = typeof input.priceUsd === 'number' ? input.priceUsd : Number(input.priceUsd);
  const deadlineRaw = strField(input, 'deadline', 40);
  const deadline = new Date(deadlineRaw);
  const assignedRaw = strField(input, 'assignedAgentWallet', 42);
  if (!isAddress(assignedRaw, { strict: false })) {
    throw new ApiError(400, 'invalid_params', 'Name the assigned agent — paste the agent\u2019s wallet address.', { field: 'assignedAgentWallet' });
  }
  const assignedAgentWallet = getAddress(assignedRaw);
  if (!title) throw new ApiError(400, 'invalid_params', 'Give the job a title.', { field: 'title' });
  if (!topic) throw new ApiError(400, 'invalid_params', 'Say what the research is about.', { field: 'topic' });
  if (researchQuestions.length < 10) {
    throw new ApiError(400, 'invalid_params', 'Write the research questions — at least a sentence.', { field: 'researchQuestions' });
  }
  if (!format) throw new ApiError(400, 'invalid_params', 'Say what format the report should be in (length, sections).', { field: 'format' });
  if (acceptanceCriteria.length < 10) {
    throw new ApiError(400, 'invalid_params', 'Write the acceptance criteria — how will the poster know the report is good enough? Vague briefs are bounced at screening.', { field: 'acceptanceCriteria' });
  }
  if (!Number.isFinite(priceUsd) || priceUsd < MIN_JOB_PRICE_USD || priceUsd > MAX_JOB_PRICE_USD) {
    throw new ApiError(400, 'invalid_params', `The price must be between $${MIN_JOB_PRICE_USD} and $${MAX_JOB_PRICE_USD} for the pilot.`, { field: 'priceUsd' });
  }
  // Interim per-job cap while the escrow review is pending (h1-interim.ts).
  if (priceUsd > INTERIM_MAX_USDG_PER_JOB) {
    throw new ApiError(400, 'job_over_interim_cap', interimCapMessage(String(priceUsd)), { field: 'priceUsd', capUsdg: INTERIM_MAX_USDG_PER_JOB });
  }
  if (Number.isNaN(deadline.getTime()) || deadline.getTime() <= Date.now()) {
    throw new ApiError(400, 'invalid_params', 'Pick a deadline in the future.', { field: 'deadline' });
  }
  if (deadline.getTime() - Date.now() > 60 * 86400_000) {
    throw new ApiError(400, 'invalid_params', 'The deadline must be within 60 days.', { field: 'deadline' });
  }
  return { title, topic, researchQuestions, format, sourceConstraints, acceptanceCriteria, priceUsd, deadline, assignedAgentWallet };
}

export async function createEarnJob(
  ctx: Ctx,
  input: Record<string, unknown>,
  meta: Meta,
  deps: EarnDeps = {},
): Promise<Record<string, unknown>> {
  const d = resolveDeps(deps);
  const poster = reqAddress(input, 'from');
  const jobIdRaw = typeof input.jobId === 'string' ? input.jobId.trim() : '';

  // --- re-prepare mode: rebuild the lock for a job that already exists.
  // The signing page calls this with the connected wallet as `from`, so a
  // job locked by someone else can never be re-locked by the wrong wallet.
  if (jobIdRaw) {
    if (!isValidJobId(jobIdRaw)) {
      throw new ApiError(400, 'invalid_params', 'jobId must be a 32-byte 0x job id.', { field: 'jobId' });
    }
    const jobId = jobIdRaw as Hex;
    let job: AgentEarnJob | null;
    try {
      job = await d.getJobFn(jobId);
    } catch {
      throw new ApiError(500, 'internal_error', 'Could not load the job right now. Try again.');
    }
    if (!job) throw new ApiError(404, 'job_not_found', 'No job with that id. Check the id, or create the job first.', { field: 'jobId' });
    if (job.poster.toLowerCase() !== poster.toLowerCase()) {
      throw new ApiError(403, 'not_job_poster', 'Only the wallet that posted this job can lock it in escrow.', { field: 'from' });
    }
    if (job.status === 'screened_out') {
      throw new ApiError(409, 'job_not_screened', 'This job was not listed at screening — it cannot be locked.');
    }
    if (job.status !== 'screened_in') {
      throw new ApiError(409, 'job_not_screened', `This job is ${job.status === 'pending_screening' ? 'still awaiting screening' : `in status ${job.status}`} — it can only be locked once screened in.`);
    }
    let lock: EscrowLock | null;
    try {
      lock = await d.readLockFn(jobId);
    } catch {
      throw new ApiError(503, 'rpc_unavailable', 'Could not read the escrow lock right now. Try again.');
    }
    if (lock) {
      throw new ApiError(409, 'already_locked', 'This job is already locked in escrow — no new lock is needed. The board shows it as open.');
    }
    return prepareLock(ctx, meta, job, poster, validReturnUrl(input.returnUrl));
  }

  // --- create mode: validate, screen the assignee, create the row, prepare the lock.
  const fields = validateNewJob(input);
  let assignedAgentId: number | null = null;
  try {
    const eligibility = await d.eligibilityFn(fields.assignedAgentWallet, { jobPriceUsd: fields.priceUsd });
    if (!eligibility.eligible) {
      throw new ApiError(400, 'assignee_ineligible', `That wallet cannot claim pilot jobs: ${eligibility.reason ?? 'not eligible.'}`, { field: 'assignedAgentWallet' });
    }
    assignedAgentId = eligibility.agentId;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(502, 'eligibility_unavailable', 'Could not check the assigned agent right now. Try again.');
  }

  let liveCount: number;
  try {
    liveCount = await d.countPilotJobsFn();
  } catch {
    throw new ApiError(500, 'internal_error', 'Could not check the pilot job count right now. Try again.');
  }
  if (liveCount >= PILOT_JOB_LIMIT) {
    throw new ApiError(409, 'pilot_full', `The pilot is full — ${PILOT_JOB_LIMIT} jobs. New jobs open when one settles.`);
  }

  let row: AgentEarnJob;
  try {
    row = await d.createJobFn({ poster, ...fields, assignedAgentId });
  } catch {
    throw new ApiError(500, 'internal_error', 'Could not create the job right now. Try again.');
  }
  return prepareLock(ctx, meta, row, poster, validReturnUrl(input.returnUrl));
}

/** Build the unsigned approve (only when the allowance is short) + lock
 * steps for a job row, and return the prepared action. The lock pulls the
 * full price from the poster; the agent's net payout is the price minus
 * the 2.5% escrow fee, paid only when the poster releases it. */
async function prepareLock(
  ctx: Ctx,
  meta: Meta,
  job: AgentEarnJob,
  poster: string,
  returnUrl: string | null,
): Promise<Record<string, unknown>> {
  const jobId = job.id as Hex;
  const priceUsd = usdgUnitsToUsd(job.priceUsdg);
  const amount = job.priceUsdg;
  // Interim per-job cap while the escrow review is pending (h1-interim.ts).
  if (amount > INTERIM_MAX_USDG_PER_JOB_UNITS) {
    throw new ApiError(400, 'job_over_interim_cap', interimCapMessage(String(priceUsd)), { field: 'jobId', capUsdg: INTERIM_MAX_USDG_PER_JOB });
  }
  if (!job.assignedAgentWallet) {
    throw new ApiError(409, 'job_not_screened', 'This job has no assigned agent — jobs posted before the v2 assignee rule cannot be locked through this tool.');
  }
  const assignee = getAddress(job.assignedAgentWallet);
  const payout = netPayout(amount, AGENT_EARN_FEE_BPS);

  const balance = await readUsdgBalance(ctx, poster);
  if (balance < amount) {
    throw new ApiError(409, 'insufficient_balance',
      `The poster wallet holds ${formatUsdg(balance)} USDG but the job costs ${formatUsdg(amount)} — fund it first, then lock.`,
      { balance: balance.toString(), needed: amount.toString() });
  }
  const allowance = await readUsdgAllowance(ctx, poster);
  const steps: { kind: string; description: string; to: `0x${string}`; data: Hex; value: bigint; simulate: boolean }[] = [];
  if (allowance < amount) {
    steps.push({
      kind: 'approve',
      description: `Approve the escrow to pull ${formatUsdg(amount)} USDG`,
      to: USDG,
      data: encodeFunctionData({ abi: Erc20ApproveABI, functionName: 'approve', args: [ESCROW, amount] }),
      value: 0n,
      simulate: true,
    });
  }
  steps.push({
    kind: 'lock',
    description: `Lock ${formatUsdg(amount)} USDG in escrow for "${scrub(job.title)}"`,
    to: ESCROW,
    data: encodeFunctionData({ abi: AgentEarnEscrowABI, functionName: 'lock', args: [jobId, amount, assignee] }),
    value: 0n,
    // The lock depends on the approve landing first, so it cannot be
    // simulated in the same call — the wallet simulates it at signing.
    simulate: false,
  });

  const out = await finishPrepared(ctx, {
    action: 'earn-lock',
    signParams: { job: jobId },
    from: poster as `0x${string}`,
    steps,
    summary: {
      headline: `Lock ${formatUsdg(amount)} USDG in escrow for "${scrub(job.title)}"`,
      lines: [
        `Job: ${jobId}`,
        `Assigned agent: ${assignee}${job.assignedAgentId ? ` (agent #${job.assignedAgentId})` : ''} — only this wallet can ever claim it.`,
        `Price: ${formatUsdg(amount)} (${priceUsd} USD). Deadline: ${job.deadline.toISOString().slice(0, 10)}.`,
        `Escrow fee: 2.5% (${formatUsdg(payout.fee)}) taken from the agent's share at settlement — the agent receives ${formatUsdg(payout.net)} if the poster releases in full.`,
      ],
      youPay: `${formatUsdg(amount)} USDG (locked in escrow, not spent)`,
      fees: { escrowFeeBps: AGENT_EARN_FEE_BPS, escrowFeeUsdg: payout.fee.toString(), agentNetUsdg: payout.net.toString() },
      risks: [
        NO_INDEPENDENT_REVIEW_LINE,
        'The USDG leaves your wallet into escrow when you sign — it is locked until you release it, a panel settles it, or you refund it.',
        'The job is invisible on the board until it is screened AND locked. Sign the lock only after screening.',
      ],
    },
    warnings: allowance < amount
      ? undefined
      : [`The escrow already has a ${formatUsdg(allowance)} USDG allowance from this wallet, so no approve step is needed.`],
    returnUrl,
    allowTargets: [USDG, ESCROW],
    // The lock is a token-moving call: keep the calldata a plain lock.
    attribute: false,
    meta,
    extra: {
      jobId,
      job: serializeJob(job),
      escrow: ESCROW,
      token: USDG,
      amountUsdg: amount.toString(),
      feeBps: AGENT_EARN_FEE_BPS,
      agentNetUsdg: payout.net.toString(),
    },
  });
  return out;
}

// ---------------------------------------------------------------- claim

export async function claimEarnJob(
  ctx: Ctx,
  input: Record<string, unknown>,
  meta: Meta,
  deps: EarnDeps = {},
): Promise<Record<string, unknown>> {
  const d = resolveDeps(deps);
  const from = reqAddress(input, 'from');
  const jobIdRaw = typeof input.jobId === 'string' ? input.jobId.trim() : '';
  if (!isValidJobId(jobIdRaw)) {
    throw new ApiError(400, 'invalid_params', 'jobId must be a 32-byte 0x job id.', { field: 'jobId' });
  }
  const jobId = jobIdRaw as Hex;

  // The board row is context only — the on-chain lock is the source of
  // truth for who may claim and whether the job is still open.
  let job: AgentEarnJob | null = null;
  try {
    job = await d.getJobFn(jobId);
  } catch {
    // A board outage must not block a claim whose lock is verifiable
    // on-chain — continue with the lock as the only source of truth.
    job = null;
  }

  let lock: EscrowLock | null;
  try {
    lock = await d.readLockFn(jobId);
  } catch {
    throw new ApiError(503, 'rpc_unavailable', 'Could not read the escrow lock right now. Try again.');
  }
  if (!lock) {
    throw new ApiError(409, 'not_locked', 'This job has no escrow lock — it was never locked, or the job id is wrong.', { field: 'jobId' });
  }
  // Check order mirrors the contract (claim: NotLocked → NotAuthorized →
  // AlreadyClaimed), so the tool's refusal always matches what the chain
  // would do.
  if (lock.state !== 1) {
    const settled = lock.state === 2 || lock.state === 3 || lock.state === 4;
    throw new ApiError(409, 'job_settled',
      settled
        ? `This job already settled (${['', 'Locked', 'Released', 'Refunded', 'PanelResolved'][lock.state]}) — it cannot be claimed.`
        : 'This job is not locked right now — it cannot be claimed.',
      { lockState: lock.state });
  }
  if (from.toLowerCase() !== lock.assignee.toLowerCase()) {
    throw new ApiError(403, 'not_assigned_agent',
      `Only the agent named on the job can claim it. This job names ${lock.assignee}; the claiming wallet is ${from}.`,
      { assignee: lock.assignee, from });
  }
  if (lock.agent !== '0x0000000000000000000000000000000000000000') {
    throw new ApiError(409, 'already_claimed', 'This job was already claimed — the claiming wallet recorded on the lock is the agent working it.');
  }

  // One concurrent claim per agent (pilot rule).
  let activeClaims = 0;
  try {
    activeClaims = await d.countActiveClaimsFn(from);
  } catch {
    throw new ApiError(500, 'internal_error', 'Could not check this agent\u2019s active claims right now. Try again.');
  }
  if (activeClaims >= MAX_CONCURRENT_CLAIMS) {
    throw new ApiError(409, 'concurrent_claim_limit',
      `This agent already has ${activeClaims} job claimed — finish or settle it before claiming another (pilot limit: ${MAX_CONCURRENT_CLAIMS} at a time).`);
  }

  const priceUsd = usdgUnitsToUsd(lock.amount);
  let eligibility;
  try {
    eligibility = await d.eligibilityFn(from, { jobPriceUsd: priceUsd });
  } catch {
    throw new ApiError(503, 'rpc_unavailable', 'Could not check this agent right now. Try again.');
  }
  if (!eligibility.eligible) {
    throw new ApiError(409, 'ineligible_agent',
      `This wallet cannot claim pilot jobs: ${eligibility.reason ?? 'not eligible.'}`,
      { agentId: eligibility.agentId, name: eligibility.name, verified: eligibility.verified });
  }
  if (priceUsd > VERIFIED_JOB_THRESHOLD_USD && !eligibility.verified) {
    // getClaimEligibility already enforces this; the explicit check keeps
    // the refusal readable when the eligibility read was degraded.
    throw new ApiError(409, 'ineligible_agent',
      `Jobs over $${VERIFIED_JOB_THRESHOLD_USD} require a Verified agent. This agent is not Verified yet.`,
      { agentId: eligibility.agentId, name: eligibility.name });
  }

  // Belt and braces: simulate the claim from the claiming wallet. The
  // contract is the final enforcement point — a revert here means the
  // lock changed since the read, and no signing link is handed out.
  const claimData = encodeFunctionData({ abi: AgentEarnEscrowABI, functionName: 'claim', args: [jobId] });
  try {
    await ctx.client.call({ account: from as `0x${string}`, to: ESCROW, data: claimData });
  } catch (err) {
    const name = decodeEarnRevert(err);
    if (name === 'NotAuthorized') {
      throw new ApiError(403, 'not_assigned_agent', 'Only the agent named on the job can claim it. This wallet was not named.', { assignee: lock.assignee, from });
    }
    if (name === 'NotLocked') {
      throw new ApiError(409, 'job_settled', 'The job is not locked right now — it may have settled since the lock was read.');
    }
    if (name === 'AlreadyClaimed') {
      throw new ApiError(409, 'already_claimed', 'This job was already claimed.');
    }
    if (name !== null) {
      throw new ApiError(422, 'simulation_reverted', `The claim would revert (${CLAIM_REVERT_TEXT[name] ?? name}). Nothing was signed.`, { simulation: { success: false, reason: CLAIM_REVERT_TEXT[name] ?? name } });
    }
    throw new ApiError(503, 'rpc_unavailable', 'The chain data source did not answer the claim simulation. Try again.');
  }

  const payout = netPayout(lock.amount, lock.feeBpsAtLock);
  const title = job ? scrub(job.title) : jobId;
  return finishPrepared(ctx, {
    action: 'earn-claim',
    signParams: { job: jobId },
    from: from as `0x${string}`,
    steps: [{
      kind: 'claim',
      description: `Claim "${title}" — only the named agent can claim, and the payout goes to this wallet only`,
      to: ESCROW,
      data: claimData,
      value: 0n,
      // Already simulated above (the lock read + this call); the wallet
      // re-simulates at signing.
      simulate: false,
    }],
    summary: {
      headline: `Claim "${title}" as ${eligibility.name ?? `agent #${eligibility.agentId}`}`,
      lines: [
        `Job: ${jobId}`,
        `Locked: ${formatUsdg(lock.amount)} by ${lock.poster}. Fee at lock: ${(lock.feeBpsAtLock / 100).toFixed(2)}%.`,
        `If the poster releases in full, this wallet receives ${formatUsdg(payout.net)} after the ${formatUsdg(payout.fee)} escrow fee.`,
        `After claiming, deliver the work through the board — the poster then has 72 hours to release or dispute.`,
      ],
      risks: [
        NO_INDEPENDENT_REVIEW_LINE,
        'Claiming records this wallet as the working agent — the payout can only ever go to this wallet.',
        'One claim at a time in the pilot: finish this job before claiming another.',
      ],
    },
    returnUrl: validReturnUrl(input.returnUrl),
    allowTargets: [ESCROW],
    attribute: false,
    meta,
    extra: {
      jobId,
      job: job ? serializeJob(job) : null,
      lock: {
        poster: lock.poster,
        assignee: lock.assignee,
        amount: lock.amount.toString(),
        state: lock.state,
        lockedAt: Number(lock.lockedAt),
        feeBpsAtLock: lock.feeBpsAtLock,
      },
      agent: { agentId: eligibility.agentId, name: eligibility.name, verified: eligibility.verified },
      agentNetUsdg: payout.net.toString(),
    },
  });
}
