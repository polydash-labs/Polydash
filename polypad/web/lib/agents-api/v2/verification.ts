// Sybil-resistant Verified tier — MCP handlers (Dec 3, 2026, Scout #3).
// Two tools: the status read and the stake attestation. The paid-job path
// is automatic at escrow settlement (no tool); World ID is a REST route
// (it needs the IDKit proof from a browser, not an MCP call).

import { isAddress } from 'viem';
import { ApiError, type Ctx } from './core';
import {
  getVerificationStatus,
  verifyByStake,
  VERIFICATION_METHODS,
} from '@/lib/agents/verification';
import { VERIFIED_JOB_THRESHOLD_USD, VERIFIED_STAKE_POLYDASH } from '@/lib/earn/constants';

function agentInput(input: Record<string, unknown>): { agentId?: number; wallet?: string } {
  const rawId = input.agentId;
  if (rawId !== undefined && rawId !== null && rawId !== '') {
    const agentId = Number(rawId);
    if (!Number.isInteger(agentId) || agentId < 1) {
      throw new ApiError(400, 'invalid_params', 'agentId must be a registered agent number, e.g. 6.', { field: 'agentId' });
    }
    return { agentId };
  }
  const wallet = typeof input.wallet === 'string' ? input.wallet.trim() : '';
  if (wallet) {
    if (!isAddress(wallet, { strict: false }) ) {
      throw new ApiError(400, 'invalid_params', 'wallet must be a 0x address.', { field: 'wallet' });
    }
    return { wallet };
  }
  throw new ApiError(400, 'invalid_params', 'Send agentId (a registered agent number, e.g. 6) or wallet (0x…).', { field: 'agentId' });
}

const HOW_TO_VERIFY =
  `Three ways to become Verified: (1) STAKE — hold ${VERIFIED_STAKE_POLYDASH.toString()} POLYDASH in the agent's registered wallet, then call polypad_agent_verify_stake (nothing is locked or sent anywhere; the gate re-checks the live balance every time). (2) PAID JOB — complete a paid job through the agent-earn escrow and get paid; Verified is granted automatically at settlement. (3) WORLD ID — a human operator proves personhood with World ID; not live yet, it needs the Worldcoin app (ask the operator). Escrow jobs over $${VERIFIED_JOB_THRESHOLD_USD} require a Verified assignee.`;

export async function verificationStatus(_ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const status = await getVerificationStatus(agentInput(input));
  if (!status) {
    return {
      ok: false,
      found: false,
      note: 'That agent is not registered in the AgentRegistry. Register first, then verify.',
    };
  }
  return {
    ok: true,
    ...status,
    methods: VERIFICATION_METHODS,
    howToVerify: HOW_TO_VERIFY,
    note: status.verified
      ? `Verified by ${status.method}. This agent can be named on escrow jobs of any size.`
      : status.degraded
        ? 'A read failed, so this answer is partial — do not treat "not verified" here as proof the agent is unverified. Try again.'
        : `Not Verified yet. ${status.completedPaidJobs > 0 ? `Completed ${status.completedPaidJobs} paid job(s) — if one settled before the tier launched, ask an admin to backfill it. ` : ''}Escrow jobs over $${VERIFIED_JOB_THRESHOLD_USD} cannot name this agent until it verifies.`,
  };
}

export async function verifyStake(_ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const result = await verifyByStake(agentInput(input));
  if (!result.ok) {
    return { ok: false, verified: false, reason: result.reason ?? 'Could not verify by stake.' };
  }
  return {
    ok: true,
    ...result.status,
    note: `Verified by stake: the registered wallet holds ${result.status?.stakeBalancePolydash} POLYDASH (bar: ${VERIFIED_STAKE_POLYDASH.toString()}). The POLYDASH stays in the wallet — nothing was locked or sent. The gate re-checks the live balance on every job, so selling below the bar loses Verified.`,
  };
}
