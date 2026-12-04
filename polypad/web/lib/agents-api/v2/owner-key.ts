/**
 * Owner-only access for internal-workspace MCP tools (lockdown, Nov 30, 2026).
 *
 * Four tools read or draft against Polypad's OWN internal accounts: Slack search,
 * Notion search, Stripe reads, and Meta Ads. A Pro key (self-serve at
 * /agents/accounts) is not enough for those, so they also need an owner key.
 *
 * The owner key travels in its own header, `x-polypad-owner-key`, so it never
 * collides with the Pro key in x-api-key / Authorization and never touches the
 * key table (no database change). The server stores only SHA-256 hashes of the
 * owner keys, comma-separated, in POLYPAD_OWNER_KEY_HASHES. Fail closed: when that
 * variable is unset or empty, nobody is an owner, so the four tools refuse every
 * caller and stay hidden from tools/list.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

/** Tools only an owner may list or call. */
export const OWNER_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'polypad_slack_search',
  'polypad_notion_search',
  'polypad_stripe_reads',
  'polypad_meta_ads',
]);

export const OWNER_KEY_HEADER = 'x-polypad-owner-key';

export function isOwnerOnlyTool(name: string): boolean {
  return OWNER_ONLY_TOOLS.has(name);
}

function ownerHashes(): Buffer[] {
  const raw = process.env.POLYPAD_OWNER_KEY_HASHES ?? '';
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[0-9a-f]{64}$/.test(s))
    .map((s) => Buffer.from(s, 'hex'));
}

/** True when the request carries an owner key whose SHA-256 is in POLYPAD_OWNER_KEY_HASHES. Never logs the key. */
export function isOwnerRequest(req: Request | null | undefined): boolean {
  if (!req) return false;
  const raw = req.headers.get(OWNER_KEY_HEADER)?.trim() ?? '';
  if (raw.length < 32 || raw.length > 200) return false;
  const hashes = ownerHashes();
  if (hashes.length === 0) return false; // fail closed
  const got = createHash('sha256').update(raw).digest();
  let match = false;
  for (const h of hashes) if (timingSafeEqual(h, got)) match = true;
  return match;
}
