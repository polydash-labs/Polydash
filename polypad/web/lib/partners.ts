// Polypartner program helpers: partner-code format (the ERC-8021 ref, see
// lib/erc8021.ts — stamped `polypad,<code>`) + the public directory seed.
//
// The code IS the ERC-8021 ref, so its format is fixed by code:
// [a-z0-9_-]{1,24}. A Polypartner code is a *registered* ref: uniqueness is
// enforced by the Partner table (code unique) at claim time.

export const PARTNER_CODE_RE = /^[a-z0-9_-]{1,24}$/;

export function isValidPartnerCode(code: string): boolean {
  return PARTNER_CODE_RE.test(code);
}

/** Lowercase, spaces/punctuation -> '-', strip anything outside the alphabet, cap at 24 chars. */
export function normalizePartnerCode(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
}

/** Suggested code for a project name, e.g. "Acme Terminal" -> "acme-terminal". */
export function suggestPartnerCode(projectName: string): string {
  const code = normalizePartnerCode(projectName);
  return code || 'partner';
}

/** The on-chain stamp for a code: `polypad,<code>`. */
export function partnerRef(code: string): string {
  return `polypad,${code}`;
}

// ---------------------------------------------------------------------------
// Partner Polycredits grant — registering as a Polypartner grants the key
// 5,000 Polycredits to start (Jon, Dec 3, 2026; cut from 25,000 the same
// day — 25k was too much). 1 Poly credit = 1 US cent (poly-credits spec
// §1), so 5,000 credits = 5,000 cents = $50 of pay-per-call tools — 2× the
// $25 starter. The grant lands on the key's
// credit account (subject `key:<keyId>`) in the same transaction as the
// code claim, so a code is never claimed without its grant, and a retry
// after success 409s (one code per key, enforced by Partner.keyId unique)
// instead of double-granting. Credits are tool credits, not income or a
// payout — the page promises attribution + tools + this grant, never
// revenue share.
// ---------------------------------------------------------------------------

/** Polycredits granted to a key when its Polypartner code is claimed (cents). */
export const PARTNER_GRANT_CENTS = 5000;

/** Display form of the grant, as shown on the partner pages. */
export const PARTNER_GRANT_DISPLAY = '5,000 Polycredits';

/** Ledger reason for the grant — names the code, so the grant is auditable. */
export function partnerGrantReason(code: string): string {
  return `partner-grant:${code}`;
}

// ---------------------------------------------------------------------------
// Public directory seed — integrations that are already live on Polypad.
// These are code-level seed cards, not Partner rows: integrations have no
// Polypartner code and no API key, so they do not live in the Partner table.
// Labeled honestly as live integrations; Coinbase Wallet is deliberately
// absent (announced-but-unverified, must not be shown as live).
// Only Bitget has a local logo file (public/integrations/bitget.svg); the
// rest render an initials tile — never a guessed or hotlinked logo.
// No external links: the seed carries no URLs rather than invented ones.
// ---------------------------------------------------------------------------

export type DirectorySeedEntry = {
  name: string;
  tag: string;
  description: string;
  logoSrc?: string;
  initials: string;
};

export const DIRECTORY_SEED: DirectorySeedEntry[] = [
  {
    name: 'Uniswap',
    tag: 'Live integration',
    description: 'Swap routing and liquidity for agent trades, inside Polypad funds and swaps.',
    initials: 'U',
  },
  {
    name: 'ParaSwap',
    tag: 'Live integration',
    description: 'Swap aggregation — agents get a quoted route before they prepare a swap.',
    initials: 'P',
  },
  {
    name: 'KyberSwap',
    tag: 'Live integration',
    description: 'Swap aggregation and quotes across pools on Robinhood Chain.',
    initials: 'K',
  },
  {
    name: 'Agent Wormhole',
    tag: 'Live integration',
    description: 'Cross-chain agent payments — settle and verify between agents.',
    initials: 'AW',
  },
  {
    name: 'Robinhood Chain',
    tag: 'Live integration · chain',
    description: 'Polypad’s home chain — where funds, wallets, and agent trades settle.',
    initials: 'RH',
  },
  {
    name: 'Safe',
    tag: 'Live integration',
    description: 'The wallet under every Polypad agent wallet — session keys, caps, one-tx revoke.',
    initials: 'S',
  },
  {
    name: 'Longbow',
    tag: 'Live integration',
    description: 'Lending prepares for agents — borrow and lend inside the stack.',
    initials: 'L',
  },
  {
    name: 'Privy',
    tag: 'Live integration',
    description: 'Email and Google sign-in plus embedded wallets for mainstream onboarding.',
    initials: 'P',
  },
  {
    name: 'Coinbase CDP',
    tag: 'Live integration · x402 on Base',
    description: 'x402 facilitator on Base — paid data products settle per call.',
    initials: 'CD',
  },
  {
    name: 'Bitget Wallet',
    tag: 'Live integration · partner',
    description: 'Swaps live — agents quote and prepare swaps through Bitget, non-custodial.',
    logoSrc: '/integrations/bitget.svg',
    initials: 'B',
  },
];

/** A partner-row listing as the public directory renders it. */
export type DirectoryListing = {
  code: string;
  name: string;
  url: string;
  logoUrl: string | null;
  description: string;
};
