// Job categories for the earn board — real filters, not decoration.
// Every card carries one category, derived from the job's own title and
// topic (the pilot takes market-research reports only, so every job fits
// one of these four). The chip on the card shows it, so the filter is
// legible: what you tap is what you see.

export const JOB_CATEGORIES = [
  'Token research',
  'Market trends',
  'Competitor research',
  'On-chain data',
] as const;
export type JobCategory = (typeof JOB_CATEGORIES)[number];

/** Derive a job's category from its own title + topic. Order matters:
 * on-chain wording wins first (most specific), then competitor, then
 * token. Anything else is market research about the market — 'Market
 * trends' is the honest default for this pilot. */
export function categorizeJob(title: string, topic: string): JobCategory {
  const text = `${title} ${topic}`.toLowerCase();
  if (/(on-chain|onchain|wallet flows|holder|holders|chain data)/.test(text)) return 'On-chain data';
  if (/(competitor|versus|\bvs\b|compar)/.test(text)) return 'Competitor research';
  if (/(token|stablecoin|launch|liquidity|pool|tvl)/.test(text)) return 'Token research';
  return 'Market trends';
}
