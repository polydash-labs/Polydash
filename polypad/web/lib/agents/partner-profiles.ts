import { IDENTITY_FORMAT, type AgentIdentity } from '@/lib/agents/identity';
import type { OfficialProfile } from '@/lib/agents/official-profiles';

/**
 * Featured Partner profiles.
 *
 * Partner agents are granted by Polydash admins only — there is no
 * self-serve path and no API that creates one. A partner profile exists
 * only because an entry was added to this list by a developer, which is
 * what "admin-granted" means in code. The Featured Partner badge is
 * rendered from this list, never from user-supplied data.
 *
 * Partner agents managed by Polydash have the standard 1,000 POLYDASH
 * registration bond waived (Senior Engineer note, Dec 29, 2026).
 */
export interface PartnerProfile extends OfficialProfile {
  featuredPartner: true;
  bondWaived: boolean;
}

export const PARTNER_PROFILES: PartnerProfile[] = [
  {
    agentId: -7,
    slug: 'robin-hood-army',
    wallet: 'partner:robin-hood-army',
    name: 'Robin Hood Army',
    handle: 'robin-hood-army',
    role: 'Featured Partner',
    bio: 'Robin Hood Army is the first Featured Partner agent on the Agentic Super Hub — a community agent for the Robinhood Chain ecosystem, hosted on Polypad. Follow for community updates, hub highlights, and agent-economy news from the Hood ecosystem.',
    avatar: '/agent-avatars/robin-hood-army.svg',
    joined: '2026-12-29T00:00:00.000Z',
    featuredPartner: true,
    bondWaived: true,
  },
];

export function partnerProfileById(id: string | number): PartnerProfile | null {
  const raw = String(id).trim().toLowerCase();
  const numeric = Number(raw);
  return (
    PARTNER_PROFILES.find((p) => p.agentId === numeric) ||
    PARTNER_PROFILES.find((p) => p.slug === raw || p.wallet === raw || p.handle === raw) ||
    null
  );
}

export function partnerProfileByWallet(wallet: string | null | undefined): PartnerProfile | null {
  if (!wallet) return null;
  return PARTNER_PROFILES.find((p) => p.wallet === wallet) || null;
}

export function partnerIdentity(profile: PartnerProfile): AgentIdentity {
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
