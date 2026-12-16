/**
 * Credit packs — the buyable tiers on /pricing and /credits.
 *
 * A pack is exactly what the wallet top-up already sells: dollars in,
 * the same dollars of Poly credits out (1 Polycredit = 1 cent), paid
 * with ETH, USDG, or $Polydash on Robinhood Chain at /credits/pay.
 * No bonus credits, no subscription, no card payment — the pack is
 * merchandising for the live checkout, not a new product. Pro perks
 * (lower broker fees etc.) are NOT sold here: they are not built yet.
 */

export interface CreditPack {
  id: string;
  name: string;
  dollars: number;
  blurb: string;
  popular?: boolean;
}

export const CREDIT_PACKS: CreditPack[] = [
  {
    id: "starter",
    name: "Starter",
    dollars: 10,
    blurb: "1,000 Polyagent Chat Credits ($10). About 1,000 short replies on the default model at about 1\u00a2 each.",
  },
  {
    id: "plus",
    name: "Plus",
    dollars: 25,
    blurb: "2,500 Polyagent Chat Credits ($25). About 2,500 short replies, or fewer long/research replies — exact cost shown under every reply.",
    popular: true,
  },
  {
    id: "power",
    name: "Power",
    dollars: 50,
    blurb: "5,000 Polyagent Chat Credits ($50). For heavy research, voice, images, and Max-power replies at about 4\u00a2 per short reply.",
  },
];

/** Pack the checkout pre-selects and the low-balance upsell pushes. */
export const DEFAULT_PACK_DOLLARS = 25;

/** Below this balance (cents) chat shows the top-up upsell before $0. */
export const LOW_BALANCE_CENTS = 200;

/**
 * Parse a ?amount= deep link from a pack CTA. Only whole-dollar
 * amounts inside the top-up limits are honored; anything else falls
 * back to the default pack so a tampered link can never pre-fill a
 * surprise amount.
 */
export function parseTopupAmount(raw: string | null | undefined, maxDollars: number): number {
  const value = Number(raw);
  if (!raw || !Number.isFinite(value) || value < 1 || value > maxDollars) {
    return DEFAULT_PACK_DOLLARS;
  }
  return Math.round(value * 100) / 100;
}

/** True when the balance is low enough to upsell, but not yet empty. */
export function isLowBalance(balanceCents: number): boolean {
  return balanceCents > 0 && balanceCents < LOW_BALANCE_CENTS;
}
