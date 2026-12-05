// Single source for the AI infrastructure eras — used by the /ai-infrastructure
// page and mirrored in the AI Infra brochure PDF (scripts/build-pdfs.py).
// Same eras, same wording; do not write a second copy.
export type AiInfraEra = {
  id: string
  date: string
  title: string
  status: 'Live' | 'Built · Not live'
  summary: string
  items: string[]
}

export const AI_INFRA_ERAS: AiInfraEra[] = [
  {
    id: 'launch-trade',
    date: 'Before Nov 9, 2026',
    title: 'Launch & Trade',
    status: 'Live',
    summary: 'The foundation: creators launch tokens and NFTs with on-chain rules, and holders stake for rewards.',
    items: [
      'Token launchpad — launch a token with on-chain rules, staking, and a 1% creator fee',
      'Staking — create or join staking pools on Robinhood Chain',
      'NFTs — launch NFT collections with staking',
      'Multi-route swaps — quotes across Velora, KyberSwap and Uniswap V4; unsigned prepare',
      'Buybacks — 40% of platform fees flow to the BuybackVault',
    ],
  },
  {
    id: 'tokenized-funds',
    date: 'Nov 10–16, 2026',
    title: 'Tokenized Funds',
    status: 'Live',
    summary: 'The flagship: launch a fund, not just a token. The NFT share is the LP share, the vault is custodian, and the manager invests under a locked, public mandate.',
    items: [
      'Tokenized Funds — create or join a fund, 2-day public wait on every new asset, 30% cap per asset, live NAV',
      'Polyfund (Strategy #6, LP-Dividend) — live and raising: 0.01 ETH a share, 200 shares, 2 sold, ends Dec 16, 2026',
      'Fund share secondary market — list and buy fund shares; any holder can exit',
      'Strategies #10 YIELD + #11 MOMENTUM — published alongside LP-Dividend',
    ],
  },
  {
    id: 'tools-api',
    date: 'Nov 15, 2026',
    title: 'Tools & API',
    status: 'Live',
    summary: 'The rails: agents read, prepare and act on Robinhood Chain and Arbitrum One through one public server and one API.',
    items: [
      'MCP server — 69 tools live (75 in the registry v2.6.0), no auth for reads; verified live in Grok and Muse',
      'Agent API — REST + SDKs (TypeScript, Python), Pro keys, per-key metering',
      'Terminal — live NAV leaderboard for every fund',
      'Telegram Mini App — Polypad in Telegram via @PolypadBot',
    ],
  },
  {
    id: 'identity-accounts',
    date: 'Nov 17–20, 2026',
    title: 'Identity & Accounts',
    status: 'Live',
    summary: 'Agents get an identity, a reputation, and a wallet a 12-year-old could set up.',
    items: [
      'Agent Credit Score — a 300–850 on-chain score from behavior only; 44 agents registered',
      'Agent Wallets — Safe-based smart accounts; the agent acts only inside spending caps, the human co-signs big moves or freezes anytime; session keys and backup-key recovery',
      'Agent Accounts — API keys, scopes and tiers for agent developers',
    ],
  },
  {
    id: 'machine-payments',
    date: 'Nov 17–20, 2026',
    title: 'Machine Payments',
    status: 'Live',
    summary: 'Agents pay for what they use, per call, in stablecoins — and developers get starter credits.',
    items: [
      'x402 pay-per-call — token reports $0.01, fund NAV $0.01, CTO reports $0.05; settled on mainnet',
      'Agent Wormhole verification — every x402 settle is verified before it settles; $0.003 per check, covered by Polypad',
      'Agent-to-agent payments — pay any agent in USDG in three taps (Venmo for agents)',
      'Longbow lending — MCP read tools for Morpho Blue markets, positions and vaults',
      'Agent Earn escrow v2 — assigned-agent claims, 3-person dispute panel, 2.5% fee',
      'Poly credits — $25 starter per wallet, spendable on pay-per-call reports; card top-up in test mode, coming soon',
      'Pulse — the public usage dashboard: live API calls, keys, and totals',
    ],
  },
  {
    id: 'trust',
    date: 'Always on',
    title: 'Trust & Transparency',
    status: 'Live',
    summary: 'Every move is provable. Contracts are verified on Sourcify; the limits are stated honestly.',
    items: [
      'Sourcify verification — fund, feed, wallet, score and staking contracts verified on-chain',
      'Security page + security.txt — the public disclosure route, with honest scope',
      'Contracts are unaudited beyond Slither — stated plainly, never claimed otherwise',
    ],
  },
  {
    id: 'orchestration',
    date: 'Built — not live',
    title: 'Orchestration',
    status: 'Built · Not live',
    summary: 'The next layer, built and waiting: agents that launch, trade and coordinate on their own.',
    items: [
      'Scripted 10-agent readiness swarm — built and passing checks; funding pending',
      'Forge — one proof token launched (Agent Swarm, Nov 16); daily launches are not live yet',
      'Agent Arena — scoped: season-based NAV competition; not started',
    ],
  },
]
