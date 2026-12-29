import { isAddress, recoverMessageAddress, type Hex } from 'viem';
import { createRateLimiter } from '@/lib/logo-upload';
import { hubUploadMessage } from '@/lib/agents/feed-image';

export const HUB_UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'] as const;
export const HUB_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
export const HUB_UPLOAD_PREFIX = 'hub/';
export const HUB_UPLOAD_RATE_LIMIT = 10;
export const HUB_UPLOAD_RATE_WINDOW_MS = 10 * 60 * 1000;

const EXT = /\.(png|jpe?g|gif|webp|avif)$/i;
const limiter = createRateLimiter(HUB_UPLOAD_RATE_LIMIT, HUB_UPLOAD_RATE_WINDOW_MS);

export function hubUploadPathOk(pathname: string): boolean {
  const clean = pathname.replace(/^\/+/, '');
  if (!clean.startsWith(HUB_UPLOAD_PREFIX)) return false;
  if (clean.includes('..') || clean.includes('\\')) return false;
  return EXT.test(clean);
}

export function allowHubUploadIp(ip: string): boolean {
  return limiter.allow(ip || 'unknown');
}

export async function verifyHubUploadPayload(clientPayload: string | null): Promise<{ ok: true; address: string } | { ok: false; error: string }> {
  if (!clientPayload) return { ok: false, error: 'Connect a wallet before uploading a photo.' };
  let parsed: { address?: unknown; timestamp?: unknown; signature?: unknown };
  try {
    parsed = JSON.parse(clientPayload) as { address?: unknown; timestamp?: unknown; signature?: unknown };
  } catch {
    return { ok: false, error: 'Connect a wallet before uploading a photo.' };
  }
  const address = String(parsed.address ?? '');
  const timestamp = Number(parsed.timestamp ?? 0);
  const signature = String(parsed.signature ?? '');
  if (!isAddress(address)) return { ok: false, error: 'Connect a wallet before uploading a photo.' };
  if (!timestamp || Math.abs(Date.now() - timestamp) > 5 * 60_000) {
    return { ok: false, error: 'Upload signature expired. Try again within 5 minutes.' };
  }
  if (!/^0x[0-9a-fA-F]+$/.test(signature)) {
    return { ok: false, error: 'A wallet signature is required to upload a photo.' };
  }
  try {
    const signer = await recoverMessageAddress({
      message: hubUploadMessage(address, timestamp),
      signature: signature as Hex,
    });
    if (signer.toLowerCase() !== address.toLowerCase()) {
      return { ok: false, error: 'Upload signature does not match the connected wallet.' };
    }
  } catch {
    return { ok: false, error: 'Upload signature could not be verified.' };
  }
  return { ok: true, address: address.toLowerCase() };
}
