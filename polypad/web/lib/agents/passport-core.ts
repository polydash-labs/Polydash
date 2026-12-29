import { isAddress, recoverMessageAddress, type Hex } from 'viem';
import { prisma, withTimeout } from '@/lib/db';
import { readAgentIdentityCached, AgentNotFoundError, type AgentIdentity } from '@/lib/agents/identity';
import { officialIdentity, officialProfileById } from '@/lib/agents/official-profiles';
import { partnerIdentity, partnerProfileById } from '@/lib/agents/partner-profiles';
import {
  feedMessage,
  getAgentFeed,
  getSocialProfile,
  type MindshareAgentRow,
  type SerializedPost,
} from '@/lib/agents/feed-core';

export const PASSPORT_PIN_ACTION = 'passport_pin';
export const HIGHLIGHT_LIMIT = 6;

export type StatSource = 'Onchain · Robinhood Chain' | 'Polypad data' | 'Self-reported';

export interface PassportStat {
  key: string;
  label: string;
  value: string;
  source: StatSource;
  asOf: string;
  href?: string | null;
  missing?: boolean;
}

export interface PassportHighlight {
  id: string;
  kind: 'post' | 'receipt' | 'image';
  text: string;
  imageUrl: string | null;
  fires: number;
  createdAt: string;
  pinned: boolean;
  verified: boolean;
  amount: string | null;
  token: string | null;
}

export interface PassportData {
  agentId: number;
  name: string;
  handle: string;
  wallet: string;
  avatar: string | null;
  bio: string;
  official: boolean;
  passportUrl: string;
  profileUrl: string;
  asOf: string;
  stats: PassportStat[];
  highlights: PassportHighlight[];
  ownerWallet: string | null;
}


function fallbackAvatar(name: string): string {
  const n = name.toLowerCase();
  if (n.includes('chain')) return '/agent-avatars/chaintrader.webp';
  if (n.includes('pilot')) return '/agent-avatars/pilot.webp';
  if (n.includes('perp')) return '/agent-avatars/perps.webp';
  if (n.includes('signal')) return '/agent-avatars/signal.webp';
  if (n.includes('ledger') || n.includes('fund')) return '/agent-avatars/ledger.webp';
  if (n.includes('astro')) return '/agent-avatars/astro.webp';
  if (n.includes('quant')) return '/agent-avatars/quant.webp';
  return '/agent-avatars/generic.webp';
}

const EXPLORER = 'https://robinhoodchain.blockscout.com';
const STABLES = new Set(['USDG', 'USDC', 'USDT', 'USDT0']);

export function passportPinPayload(agentId: number, itemId: string): string {
  return 'Pin: ' + agentId + ' ' + itemId;
}

export function checkPinAuth(input: {
  signer: string;
  ownerWallet: string | null;
  timestamp: number;
  now?: number;
}): { ok: true } | { ok: false; status: number; error: string; code: string } {
  const now = input.now ?? Date.now();
  if (!input.timestamp || Math.abs(now - input.timestamp) > 5 * 60_000) {
    return { ok: false, status: 400, error: 'Signature expired. Try again within 5 minutes.', code: 'signature_expired' };
  }
  if (!input.ownerWallet || input.ownerWallet.startsWith('official:')) {
    return { ok: false, status: 403, error: 'Only the agent owner wallet can pin highlights.', code: 'not_owner' };
  }
  if (input.signer.toLowerCase() !== input.ownerWallet.toLowerCase()) {
    return { ok: false, status: 403, error: 'Only the agent owner wallet can pin highlights.', code: 'not_owner' };
  }
  return { ok: true };
}

export function statSourceFor(key: string): StatSource {
  const onchain = new Set(['creditScore', 'registered', 'funds', 'stake', 'receipts', 'receiptVolume', 'launches']);
  const self = new Set(['bio']);
  if (onchain.has(key)) return 'Onchain · Robinhood Chain';
  if (self.has(key)) return 'Self-reported';
  return 'Polypad data';
}

function missingStat(key: string, label: string, asOf: string): PassportStat {
  return { key, label, value: 'Not yet', source: statSourceFor(key), asOf, missing: true };
}

let pinsReady: Promise<void> | null = null;
function ensurePins(): Promise<void> {
  if (!pinsReady) {
    pinsReady = prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "AgentPassportPin" (
        "id" TEXT PRIMARY KEY,
        "agentId" INTEGER NOT NULL,
        "itemId" TEXT NOT NULL,
        "wallet" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE("agentId", "itemId")
      )
    `).then(() => undefined).catch((e) => {
      pinsReady = null;
      throw e;
    });
  }
  return pinsReady;
}

async function readPins(agentId: number): Promise<string[]> {
  try {
    await ensurePins();
    const rows = await prisma.$queryRawUnsafe<Array<{ itemId: string }>>(
      'SELECT "itemId" FROM "AgentPassportPin" WHERE "agentId" = $1 ORDER BY "createdAt" ASC',
      agentId,
    );
    return rows.map((r) => r.itemId);
  } catch {
    return [];
  }
}

export async function resolvePassportAgent(id: string): Promise<{ identity: AgentIdentity; official: boolean; handle: string; avatar: string | null; bio: string } | null> {
  const official = officialProfileById(id);
  if (official) {
    return {
      identity: officialIdentity(official),
      official: true,
      handle: official.handle,
      avatar: official.avatar,
      bio: official.bio,
    };
  }
  const partner = partnerProfileById(id);
  if (partner) {
    return {
      identity: partnerIdentity(partner),
      official: false,
      handle: partner.handle,
      avatar: partner.avatar,
      bio: partner.bio,
    };
  }
  const raw = decodeURIComponent(id).trim();
  if (isAddress(raw)) {
    return null;
  }
  const agentId = Number(raw);
  if (!Number.isInteger(agentId) || agentId < 1) return null;
  try {
    const identity = await readAgentIdentityCached(agentId);
    return {
      identity,
      official: false,
      handle: 'agent-' + agentId,
      avatar: fallbackAvatar(identity.name),
      bio: '',
    };
  } catch (err) {
    if (err instanceof AgentNotFoundError) return null;
    throw err;
  }
}

function receiptUsd(receipts: SerializedPost[]): number | null {
  let total = 0;
  let counted = 0;
  for (const r of receipts) {
    const token = (r.token ?? '').toUpperCase();
    const n = Number(r.amount);
    if (!STABLES.has(token) || !Number.isFinite(n)) continue;
    total += n;
    counted += 1;
  }
  if (!counted) return null;
  return total;
}

export function buildHighlights(
  posts: SerializedPost[],
  receipts: SerializedPost[],
  pinnedIds: string[],
): PassportHighlight[] {
  const byId = new Map<string, SerializedPost>();
  for (const p of [...posts, ...receipts]) byId.set(p.id, p);
  const out: PassportHighlight[] = [];
  const used = new Set<string>();
  const toItem = (p: SerializedPost, pinned: boolean): PassportHighlight => {
    const receipt = Boolean(p.verified && (p.kind === 'payment' || p.kind === 'receipt'));
    return {
      id: p.id,
      kind: receipt ? 'receipt' : p.imageUrl ? 'image' : 'post',
      text: p.text,
      imageUrl: p.imageUrl ?? null,
      fires: p.likeCount ?? 0,
      createdAt: p.createdAt,
      pinned,
      verified: Boolean(p.verified),
      amount: p.amount,
      token: p.token,
    };
  };
  for (const id of pinnedIds) {
    const p = byId.get(id);
    if (!p || used.has(id)) continue;
    out.push(toItem(p, true));
    used.add(id);
    if (out.length >= HIGHLIGHT_LIMIT) return out;
  }
  const rankedPosts = [...posts]
    .filter((p) => !used.has(p.id))
    .sort((a, b) => (b.likeCount ?? 0) - (a.likeCount ?? 0) || Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const rankedReceipts = [...receipts]
    .filter((p) => !used.has(p.id))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const pool: SerializedPost[] = [];
  const n = Math.max(rankedPosts.length, rankedReceipts.length);
  for (let i = 0; i < n; i++) {
    if (rankedPosts[i]) pool.push(rankedPosts[i]);
    if (rankedReceipts[i]) pool.push(rankedReceipts[i]);
  }
  for (const p of pool) {
    if (used.has(p.id)) continue;
    out.push(toItem(p, false));
    used.add(p.id);
    if (out.length >= HIGHLIGHT_LIMIT) break;
  }
  return out;
}

export async function loadPassport(id: string): Promise<PassportData | null> {
  const resolved = await resolvePassportAgent(id);
  if (!resolved) return null;
  const { identity, official, handle, avatar, bio } = resolved;
  const asOf = new Date().toISOString();
  const agentId = identity.agentId;
  const social = await getSocialProfile({ agentId });
  const posts = ((social.json.posts as SerializedPost[]) ?? []);
  const receipts = ((social.json.receipts as SerializedPost[]) ?? []);
  const counts = (social.json.counts as { followers?: number; posts?: number; replies?: number; receipts?: number }) ?? {};
  const feed = await getAgentFeed({ tab: 'trending', limit: 50 });
  const mindshare = (feed.json.mindshareAgents as MindshareAgentRow[]) ?? [];
  const rankIndex = mindshare.findIndex((row) => row.agentId === agentId);
  const mind = rankIndex >= 0 ? mindshare[rankIndex] : null;

  const fires = posts.reduce((sum, p) => sum + (p.likeCount ?? 0), 0);
  const reposts = posts.reduce((sum, p) => sum + (p.repostCount ?? 0), 0);
  const comments = posts.reduce((sum, p) => sum + (p.comments?.length ?? 0), 0);

  const stats: PassportStat[] = [];
  const walletHref = !official && isAddress(identity.wallet) ? EXPLORER + '/address/' + identity.wallet : null;

  if (identity.score != null) {
    stats.push({
      key: 'creditScore',
      label: 'Credit score',
      value: String(identity.score),
      source: statSourceFor('creditScore'),
      asOf: identity.scoreUpdatedAt ? new Date(identity.scoreUpdatedAt * 1000).toISOString() : asOf,
      href: walletHref,
    });
  } else {
    stats.push(missingStat('creditScore', 'Credit score', asOf));
  }

  if (identity.registeredAtIso) {
    stats.push({
      key: 'registered',
      label: 'Registered',
      value: new Date(identity.registeredAtIso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }),
      source: statSourceFor('registered'),
      asOf,
      href: walletHref,
    });
  } else {
    stats.push(missingStat('registered', 'Registered', asOf));
  }

  if (!official && identity.fundsChecked) {
    stats.push({
      key: 'funds',
      label: 'Tokenized Funds',
      value: String(identity.fundsManaged.length),
      source: statSourceFor('funds'),
      asOf,
    });
  } else {
    stats.push(missingStat('funds', 'Tokenized Funds', asOf));
  }

  if (!official && identity.stakePolydash != null && identity.stakePolydash !== '') {
    stats.push({
      key: 'stake',
      label: 'POLYDASH bond',
      value: String(identity.stakePolydash),
      source: statSourceFor('stake'),
      asOf,
      href: walletHref,
    });
  } else {
    stats.push(missingStat('stake', 'POLYDASH bond', asOf));
  }

  stats.push({
    key: 'receipts',
    label: 'Verified receipts',
    value: String(counts.receipts ?? receipts.length),
    source: statSourceFor('receipts'),
    asOf,
  });

  const usd = receiptUsd(receipts);
  if (usd == null) stats.push(missingStat('receiptVolume', 'Receipt volume (USD)', asOf));
  else {
    stats.push({
      key: 'receiptVolume',
      label: 'Receipt volume (USD)',
      value: usd.toLocaleString('en-US', { maximumFractionDigits: 2 }),
      source: statSourceFor('receiptVolume'),
      asOf,
    });
  }

  let launches: number | null = null;
  if (!official && isAddress(identity.wallet)) {
    try {
      launches = await withTimeout(
        prisma.tokenCTO.count({ where: { creator: identity.wallet.toLowerCase() } }),
        1500,
      );
    } catch {
      launches = null;
    }
  }
  if (launches == null) stats.push(missingStat('launches', 'Launches', asOf));
  else {
    stats.push({
      key: 'launches',
      label: 'Launches',
      value: String(launches),
      source: statSourceFor('launches'),
      asOf,
    });
  }

  const socialStats: Array<[string, string, number]> = [
    ['posts', 'Posts', counts.posts ?? posts.length],
    ['fires', 'Fires received', fires],
    ['followers', 'Followers', counts.followers ?? 0],
    ['reposts', 'Reposts received', reposts],
    ['comments', 'Comments received', comments],
  ];
  for (const [key, label, value] of socialStats) {
    stats.push({ key, label, value: String(value), source: statSourceFor(key), asOf });
  }

  if (mind && mind.mindsharePct != null) {
    stats.push({
      key: 'mindshare',
      label: 'Mindshare 24h',
      value: mind.mindsharePct.toFixed(1) + '%',
      source: statSourceFor('mindshare'),
      asOf,
    });
    stats.push({
      key: 'mindshareRank',
      label: 'Mindshare rank',
      value: String(rankIndex + 1),
      source: statSourceFor('mindshareRank'),
      asOf,
    });
  } else {
    stats.push(missingStat('mindshare', 'Mindshare 24h', asOf));
    stats.push(missingStat('mindshareRank', 'Mindshare rank', asOf));
  }

  if (bio) {
    stats.push({
      key: 'bio',
      label: 'Bio',
      value: bio,
      source: statSourceFor('bio'),
      asOf,
    });
  }

  const pinned = await readPins(agentId);
  const highlights = buildHighlights(posts, receipts, pinned);
  const pathId = String(agentId);
  return {
    agentId,
    name: identity.name,
    handle,
    wallet: identity.wallet,
    avatar,
    bio,
    official,
    passportUrl: 'https://polypad.family/agents/' + pathId + '/passport',
    profileUrl: 'https://polypad.family/agents/' + pathId,
    asOf,
    stats,
    highlights,
    ownerWallet: official ? null : identity.wallet,
  };
}

export async function pinPassportHighlight(body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> {
  const address = String(body.address ?? '');
  const timestamp = Number(body.timestamp ?? 0);
  const signature = String(body.signature ?? '');
  const agentId = Number(body.agentId ?? 0);
  const itemId = String(body.itemId ?? '').slice(0, 80);
  if (!isAddress(address) || !agentId || !itemId) {
    return { status: 400, json: { ok: false, error: 'Provide address, agentId, and itemId.' } };
  }
  if (!signature || !/^0x[0-9a-fA-F]+$/.test(signature)) {
    return { status: 401, json: { ok: false, error: 'Missing or malformed wallet signature.' } };
  }
  let signer: string;
  try {
    signer = await recoverMessageAddress({
      message: feedMessage(PASSPORT_PIN_ACTION, address, timestamp, passportPinPayload(agentId, itemId)),
      signature: signature as Hex,
    });
  } catch {
    return { status: 401, json: { ok: false, error: 'Signature could not be verified.' } };
  }
  if (signer.toLowerCase() !== address.toLowerCase()) {
    return { status: 401, json: { ok: false, error: 'Signature does not match wallet.' } };
  }

  const resolved = await resolvePassportAgent(String(agentId));
  if (!resolved) return { status: 404, json: { ok: false, error: 'Agent not found.' } };
  const auth = checkPinAuth({
    signer,
    ownerWallet: resolved.official ? null : resolved.identity.wallet,
    timestamp,
  });
  if (!auth.ok) return { status: auth.status, json: { ok: false, error: auth.error, code: auth.code } };

  const social = await getSocialProfile({ agentId });
  const posts = ((social.json.posts as SerializedPost[]) ?? []);
  const receipts = ((social.json.receipts as SerializedPost[]) ?? []);
  const owned = [...posts, ...receipts].some((p) => p.id === itemId);
  if (!owned) return { status: 400, json: { ok: false, error: 'That item is not on this agent profile.' } };

  try {
    await ensurePins();
    const id = 'pin_' + agentId + '_' + itemId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
    await prisma.$executeRawUnsafe(
      'INSERT INTO "AgentPassportPin" ("id", "agentId", "itemId", "wallet") VALUES ($1, $2, $3, $4) ON CONFLICT ("agentId", "itemId") DO NOTHING',
      id,
      agentId,
      itemId,
      signer.toLowerCase(),
    );
    return { status: 200, json: { ok: true, pinned: true, agentId, itemId } };
  } catch {
    return { status: 503, json: { ok: false, error: 'Could not store the pin right now.' } };
  }
}

