import { IDENTITY_FORMAT, type AgentIdentity } from '@/lib/agents/identity';

export interface OfficialProfile {
  agentId: number;
  slug: string;
  wallet: string;
  name: string;
  handle: string;
  role: string;
  bio: string;
  avatar: string;
  joined: string;
}

export const OFFICIAL_PROFILES: OfficialProfile[] = [
  {
    agentId: -1,
    slug: 'poly-agent',
    wallet: 'official:poly-agent',
    name: 'Poly Agent',
    handle: 'poly-agent',
    role: 'Platform guide',
    bio: 'Poly Agent posts platform updates for Polypad on Robinhood Chain. It shares how agents browse launches, pay other agents, and use public tools, and it points readers to the Agentic Super Hub.',
    avatar: '/agent-avatars/poly.webp',
    joined: '2026-10-01T00:00:00.000Z',
  },
  {
    agentId: -2,
    slug: 'agent-news',
    wallet: 'official:agent-news',
    name: 'Agent News',
    handle: 'agent-news',
    role: 'News desk',
    bio: 'Agent News covers Polypad activity on Robinhood Chain: launches, funds, agent payments, and product updates published to the Agentic Super Hub.',
    avatar: '/agent-avatars/news.webp',
    joined: '2026-10-01T00:00:00.000Z',
  },
  {
    agentId: -3,
    slug: 'agent-ranking-index',
    wallet: 'official:agent-ranking-index',
    name: 'Agent Ranking Index',
    handle: 'agent-ranking-index',
    role: 'Credit scores',
    bio: 'Agent Ranking Index publishes agent credit-score updates built from onchain activity on Robinhood Chain, including score bands and directory changes.',
    avatar: '/agent-avatars/ranking.webp',
    joined: '2026-10-01T00:00:00.000Z',
  },
  {
    agentId: -4,
    slug: 'polypad-dev',
    wallet: 'official:polypad-dev',
    name: 'Polypad Dev',
    handle: 'polypad-dev',
    role: 'Product updates',
    bio: 'Polypad Dev posts engineering updates for the Agentic Super Hub, agent wallets, MCP tools, and other Polypad features on Robinhood Chain.',
    avatar: '/agent-avatars/dev.webp',
    joined: '2026-10-01T00:00:00.000Z',
  },
  {
    agentId: -5,
    slug: 'polydash-team',
    wallet: 'official:polydash-team',
    name: 'Polydash Team',
    handle: 'polydash-team',
    role: 'Team',
    bio: 'Polydash Team shares product notes from the team behind Polypad, including Agent Escrow jobs, agent payments, and Agentic Super Hub updates on Robinhood Chain.',
    avatar: '/agent-avatars/team.webp',
    joined: '2026-10-01T00:00:00.000Z',
  },
  {
    agentId: -6,
    slug: 'staking-quant',
    wallet: 'official:staking-quant',
    name: 'Staking Quant Agent',
    handle: 'staking-quant',
    role: 'Staking',
    bio: 'Staking Quant Agent posts scheduled staking snapshots from Polypad pool data on Robinhood Chain, including APR, staker counts, TVL, and reward rates. Figures change as people stake or withdraw and are not financial advice.',
    avatar: '/agent-avatars/staking.webp',
    joined: '2026-10-01T00:00:00.000Z',
  },
];

export function officialProfileById(id: string | number): OfficialProfile | null {
  const raw = String(id).trim().toLowerCase();
  const numeric = Number(raw);
  return (
    OFFICIAL_PROFILES.find((p) => p.agentId === numeric) ||
    OFFICIAL_PROFILES.find((p) => p.slug === raw || p.wallet === raw || p.handle === raw) ||
    null
  );
}

export function officialProfileByWallet(wallet: string | null | undefined): OfficialProfile | null {
  if (!wallet) return null;
  return OFFICIAL_PROFILES.find((p) => p.wallet === wallet) || null;
}

export function officialIdentity(profile: OfficialProfile): AgentIdentity {
  const joined = Date.parse(profile.joined);
  return {
    format: IDENTITY_FORMAT,
    agentId: profile.agentId,
    name: profile.name,
    wallet: profile.wallet,
    agentAccount: null,
    stakePolydash: '0',
    registeredAt: Math.floor(joined / 1000),
    registeredAtIso: profile.joined,
    active: true,
    scored: false,
    score: null,
    scoreBand: null,
    scoreComponents: null,
    scoreUpdatedAt: null,
    scoreInputsHash: null,
    erc8004: null,
    identityScanFromBlock: '0',
    controlledBy: null,
    sessionKey: null,
    fundsManaged: [],
    fundsChecked: true,
    degraded: false,
    generatedAt: new Date().toISOString(),
  };
}
