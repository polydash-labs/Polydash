/**
 * Outbound-URL guard for tools that fetch a caller-supplied URL (x402
 * cross-chain quote/pay). Only https URLs on public hosts are fetched:
 * loopback, private, link-local (cloud metadata), CGNAT, multicast and
 * reserved ranges are refused, both as literal IPs and after DNS resolution.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

function v4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, p) => (acc << 8) + Number(p), 0) >>> 0;
}

const V4_BLOCKED: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];

export function isPublicIp(ip: string): boolean {
  const fam = isIP(ip);
  if (fam === 4) {
    const n = v4ToInt(ip);
    return !V4_BLOCKED.some(([base, bits]) => {
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      return (n & mask) === (v4ToInt(base) & mask);
    });
  }
  if (fam === 6) {
    const s = ip.toLowerCase();
    if (s === '::' || s === '::1') return false;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return isPublicIp(mapped[1]);
    if (/^(fc|fd)/.test(s)) return false; // unique local
    if (/^fe[89ab]/.test(s)) return false; // link-local
    if (/^ff/.test(s)) return false; // multicast
    if (/^2001:db8/.test(s)) return false; // documentation
    return true;
  }
  return false;
}

export class UrlNotAllowed extends Error {}

/** Throws UrlNotAllowed unless the URL is https on a host that resolves only to public addresses. */
export async function assertPublicHttpsUrl(raw: string, resolve: typeof lookup = lookup): Promise<URL> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new UrlNotAllowed('The url is not a valid URL.'); }
  if (u.protocol !== 'https:') throw new UrlNotAllowed('Only https:// URLs can be fetched.');
  if (u.username || u.password) throw new UrlNotAllowed('URLs with credentials are not fetched.');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) {
    throw new UrlNotAllowed('That host is not a public internet host.');
  }
  if (isIP(host)) {
    if (!isPublicIp(host)) throw new UrlNotAllowed('That address is not a public internet address.');
    return u;
  }
  let addrs: { address: string }[];
  try { addrs = await resolve(host, { all: true, verbatim: true }) as { address: string }[]; } catch { throw new UrlNotAllowed('That host name does not resolve.'); }
  if (!addrs.length || addrs.some((a) => !isPublicIp(a.address))) throw new UrlNotAllowed('That host resolves to an address that is not public.');
  return u;
}
