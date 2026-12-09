/**
 * Interim guards for the agent-earn escrow and the staking factory (Dec 5, 2026).
 *
 * Until Polydash Blockchain Security finishes its review of these contracts:
 *  - every escrow and staking prepare summary carries a fixed risk line, and
 *  - the agent-earn job prepares refuse jobs priced above a per-job USDG cap.
 *
 * The cap is a plain code constant (not an env var) so it is easy to read and
 * change in one place. Jon confirmed the 100 USDG default on Dec 5, 2026.
 */

/** Fixed risk line added to every escrow and staking prepare summary. */
export const NO_INDEPENDENT_REVIEW_LINE = 'This contract has not had an independent review.';

/** Per-job USDG cap for agent-earn jobs while the escrow review is pending. */
export const INTERIM_MAX_USDG_PER_JOB = 100;

/** The same cap in USDG base units (6 decimals). */
export const INTERIM_MAX_USDG_PER_JOB_UNITS = BigInt(INTERIM_MAX_USDG_PER_JOB) * 1_000_000n;

/** Contracts covered by the interim guards (also listed on /security). */
export const INTERIM_GUARDED_CONTRACTS = [
  { name: 'AgentEarnEscrowV2 (agent-earn escrow)', address: '0x4fce4b5f7f3ce323861883a2449b172ca792918b' },
  { name: 'Polypad staking factory', address: '0x4C87aff7009DE1c58E052FEe202349a10b28Be9c' },
] as const;

export function interimCapMessage(priceText: string): string {
  return `This job is priced at ${priceText} USDG, above the interim cap of ${INTERIM_MAX_USDG_PER_JOB} USDG per job. `
    + 'The cap applies while the escrow contract is waiting on an independent review. '
    + `Post the job at ${INTERIM_MAX_USDG_PER_JOB} USDG or less (for example priceUsd: ${INTERIM_MAX_USDG_PER_JOB}).`;
}
