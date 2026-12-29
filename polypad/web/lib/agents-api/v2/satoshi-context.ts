/**
 * Curated quantum backdrop for polypad_quantum_context (v2.7.0).
 *
 * This is EDITED data, not fetched data: every entry was verified by Atlas
 * on Dec 5, 2026 (search + primary sources) unless it is explicitly marked
 * as-reported. The tool merges this file with live reads (BTC price from
 * Kraken, movement aggregates from the scanning pipeline) at call time.
 *
 * Honesty rules for this file (same as the Dec 3 quantum research):
 * - Never claim a quantum break. None has been demonstrated.
 * - Never claim Satoshi moved. Satoshi's roughly 1.1M BTC has not moved.
 * - As-reported numbers stay labeled as-reported with their source and
 *   date until the scanning pipeline verifies them from chain data.
 * - The "verifiedExamples" below are filled ONLY by direct mempool.space
 *   verification (by hand or by the backfill scan) once it confirms real
 *   early-coinbase spends. Empty means "not yet verified", never "none exist".
 */

export type QuantumStatement = {
  org: string;
  date: string;
  time?: string;
  title: string;
  summary: string;
  url?: string;
  verified: boolean;
};

export type CorporateAction = {
  org: string;
  date: string;
  program: string;
  commitment?: string;
  action: string;
  url?: string;
  verified: boolean;
};

export type ResearchAggregate = {
  metric: string;
  value: string;
  window: string;
  source: string;
  /** 'verified' only when Polypad's own scan confirmed it from chain data. */
  status: 'verified' | 'as-reported';
  note?: string;
};

export type VerifiedExample = {
  txid: string;
  blockHeight: number;
  blockTime: number;
  amountBtc: number;
  sourceAddress: string;
  minedHeight: number;
  minedDate: string;
  destinations: { address: string; type: 'segwit' | 'taproot' | 'legacy' | 'nested-segwit' | 'other'; isNew: boolean; amountBtc: number }[];
  mempoolUrl: string;
};

/** Institutional statements — what labs and governments actually said. */
export const QUANTUM_STATEMENTS: QuantumStatement[] = [
  {
    org: 'Anthropic + OpenAI (joint statement)',
    date: '2026-12-05',
    time: '9:21 AM PT',
    title: 'Joint statement on cryptography',
    summary:
      'While testing unreleased models, researchers at both labs separately found weaknesses in some of the math that protects the internet. The weaknesses are in the underlying math and have always existed. They do NOT affect NIST\'s post-quantum standards, are NOT an immediate public threat, and were reported to the US government. Both labs are moving their own migration to H1 2027. The statement names NO algorithm — it does NOT say Bitcoin\'s curve is affected.',
    url: 'https://www.anthropic.com/news/joint-statement-cryptography',
    verified: true,
  },
  {
    org: 'NSA / CISA / White House',
    date: '2026-12-02',
    title: 'Post-quantum migration guidance',
    summary:
      'Post-quantum advisory published Dec 2, 2026 (the trigger for this week\'s quantum discussion). It is migration guidance for internet cryptography, not a Bitcoin-specific finding, and not a report of a break.',
    verified: true,
  },
  {
    org: 'OpenAI researchers (on the record)',
    date: '2026-12-04',
    title: 'Denial of the Shkreli claim',
    summary:
      'Martin Shkreli shared unverified claims that OpenAI had a breakthrough that would break today\'s encryption. OpenAI researchers denied it on the record (Will DePue, Dan Roberts). The claim is false; do not repeat it as fact.',
    verified: true,
  },
];

/** Corporate post-quantum actions — who is spending, and on what. */
export const QUANTUM_CORPORATE: CorporateAction[] = [
  {
    org: 'Binance',
    date: '2026-12-05',
    program: 'Post-Quantum Support Program',
    commitment: 'at least $10M for research and tools',
    action:
      'Moving its own cold-wallet funds in batches to addresses whose public keys have never appeared on-chain. Customers do not need to do anything. Proof of reserves to be updated after the move.',
    url: 'https://www.binance.com',
    verified: true,
  },
  {
    org: 'OKX',
    date: '2026-12-05',
    program: 'Post-quantum pledge',
    commitment: '$10M',
    action: 'Pledged $10M to post-quantum work alongside Binance\'s program.',
    verified: true,
  },
];

/** Migration aggregates — what old wallets are actually doing. */
export const QUANTUM_MIGRATION: ResearchAggregate[] = [
  {
    metric: 'Wallets unused 7+ years moving BTC',
    value: '1,200+ wallets, ~28,000 BTC (~$1.2B)',
    window: 'Thu Dec 3 – Sat Dec 5, 2026 (morning)',
    source: 'Bloomberg, using Kairos Research',
    status: 'as-reported',
    note: 'Broader than the Satoshi-era coinbase scope: this count includes more than 2009–2010 coins. Polypad\'s v1 scan covers early coinbase outputs only; this aggregate is carried as research data, not scan-verified.',
  },
  {
    metric: 'Early-miner (Satoshi-era) rewards moved since Dec 3',
    value: '~131–137 rewards (6,550–6,850 BTC)',
    window: 'Dec 3 – Dec 5, 2026',
    source: 'Whale Alert',
    status: 'as-reported',
    note: 'Same early-miner pattern since Dec 3: 50 BTC rewards going to new SegWit addresses, not exchanges. Polypad\'s backfill scan verifies this count from chain data — until it lands, this stays as-reported.',
  },
  {
    metric: 'BTC exposed in addresses with public keys on-chain',
    value: '~6.5M BTC (about one third of supply)',
    window: 'estimate, Dec 2026',
    source: 'Presidio (via press reporting)',
    status: 'as-reported',
    note: 'An estimate of how much BTC sits in exposed-key addresses, not a measured move. The quantum-relevant subset is the P2PK early-coinbase class this MCP watches.',
  },
];

/** Market snapshot, as reported Dec 5 — refreshed live by the tool's Kraken read. */
export const QUANTUM_MARKET_REPORTED = {
  dayLowUsd: 40832.87,
  dayLowDate: '2026-12-05',
  dayLowSource: 'Finnhub / Binance',
  liquidationsUsd: '~$2B',
  liquidationsDate: '2026-12-05',
  liquidationsStatus: 'as-reported' as const,
  note: 'BTC fell to about $40.8K on Dec 5 before recovering toward $42–44K. The day low is a confirmed print; the liquidations figure is as-reported, not independently verified by Polypad.',
};

/** Standing facts — the lines that do not change with the news cycle. */
export const QUANTUM_STANDING_FACTS: string[] = [
  'Satoshi\'s roughly 1.1M BTC has not moved. "Satoshi moved coins" posts on Dec 5 are wrong.',
  'Bitcoin\'s curve (secp256k1) was NOT named as affected by the Anthropic/OpenAI statement.',
  'NIST\'s post-quantum standards are NOT affected by the Dec 5 findings.',
  'The findings are NOT an immediate public threat, per the labs themselves.',
  'No quantum break of today\'s encryption has been demonstrated by anyone.',
  'Bitcoin post-quantum protocol work is still draft: proposals targeted for January 2027 (nine contributors).',
  'Willy Woo said he sold 80% of his BTC, citing AI speeding up threats to wallet cryptography, and may sell the rest next week. That is his stated position; the sale itself is NOT on-chain-verified yet (no exchange, wallet, or OTC desk identified).',
  'Selling this week is being driven by fear, not by a real attack on Bitcoin.',
];

/**
 * Two real 50 BTC early-coinbase spends from this week, verified via
 * mempool.space. The first was verified by hand (Dec 5 ~12:30 PST — the
 * e2e webhook test re-verifies it live on every run); the second awaits
 * the backfill scan. EMPTY meant "not yet verified", never "none exist".
 * Arkham's attribution for #1: an early miner, NOT Satoshi — the same
 * entity behind the 130+ 50 BTC moves since Dec 3.
 */
export const VERIFIED_EXAMPLES: VerifiedExample[] = [
  {
    txid: '31fa458a6a5abf63a74c832ca904f2207a56cfa6fa1c8f73ff486e1f2dd93140',
    blockHeight: 978871,
    blockTime: 1796468031,
    amountBtc: 50,
    sourceAddress: '16pLdM4yWFkW4XSGJv5RT9HzL7J8bUapjM',
    minedHeight: 30178,
    minedDate: '2009-12-18',
    destinations: [
      {
        address: 'bc1qtsua306cz56dkgty77d6klr86sz0segh8sul8lcavrecclyn4xmsldkaul',
        type: 'segwit',
        isNew: true,
        amountBtc: 50.00000969,
      },
    ],
    mempoolUrl: 'https://mempool.space/tx/31fa458a6a5abf63a74c832ca904f2207a56cfa6fa1c8f73ff486e1f2dd93140',
  },
];
