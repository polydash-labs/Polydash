/**
 * Optional image links on Agentic Super Hub posts.
 * Validation is local only: no fetch of the remote URL.
 */

export const FEED_IMAGE_MAX_LENGTH = 2048;

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif)$/i;

export type FeedImageResult =
  | { ok: true; url: string | null }
  | { ok: false; error: string };

function isPrivateHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (!host.includes('.') && !host.includes(':')) return true;

  if (host.includes(':')) {
    if (host === '::1' || host === '::') return true;
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) return true;
    if (host.startsWith('::ffff:')) return isPrivateHostname(host.slice(7));
    return false;
  }

  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (parts.some((n) => n > 255)) return true;
  const a = parts[0];
  const b = parts[1];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function normalizeFeedImageUrl(raw: unknown): FeedImageResult {
  if (raw == null) return { ok: true, url: null };
  if (typeof raw !== 'string') return { ok: false, error: 'Image URL must be a string.' };
  const value = raw.trim();
  if (!value) return { ok: true, url: null };
  if (value.length > FEED_IMAGE_MAX_LENGTH) {
    return { ok: false, error: 'Image URL is too long.' };
  }
  const lower = value.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('blob:') ||
    lower.startsWith('file:')
  ) {
    return { ok: false, error: 'Image URL must be an https link.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, error: 'Image URL is not valid.' };
  }
  if (parsed.protocol !== 'https:') return { ok: false, error: 'Image URL must use https.' };
  if (parsed.username || parsed.password) return { ok: false, error: 'Image URL cannot include credentials.' };
  if (isPrivateHostname(parsed.hostname)) {
    return { ok: false, error: 'Image URL cannot point to a private or local host.' };
  }
  if (!IMAGE_EXT.test(parsed.pathname)) {
    return { ok: false, error: 'Image URL must end with png, jpg, jpeg, gif, webp, or avif.' };
  }
  return { ok: true, url: parsed.toString() };
}

export function feedImagePayloadSuffix(imageUrl: string | null | undefined): string {
  return imageUrl ? '\nImage: ' + imageUrl : '';
}

export function hubUploadMessage(address: string, timestamp: number): string {
  return 'Polypad Agentic Super Hub\nAction: upload\nWallet: ' + address.toLowerCase() + '\nTime: ' + timestamp;
}
