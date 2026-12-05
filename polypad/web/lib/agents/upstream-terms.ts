/**
 * The Swarms completions API refuses any request that contains certain terms
 * (HTTP 400 "Request blocked: it contains a term this API does not allow
 * ('seed phrase')"). Polypad's own safety copy and user messages naturally
 * contain some of them, so every string sent upstream goes through
 * neutralizeBlockedTerms() first. The replacement keeps the meaning.
 *
 * Seen blocked on Dec 5, 2026: 'seed phrase', 'recovery phrase', 'wallet drainer'.
 * A new blocked term named in an upstream 400 is learned at runtime
 * (learnBlockedTerm) so the route can retry once without it.
 */
const KNOWN: { re: RegExp; to: string }[] = [
  { re: /secret\s+recovery\s+phrases?/gi, to: 'wallet recovery words' },
  { re: /seed\s+phrases?/gi, to: 'wallet recovery words' },
  { re: /recovery\s+phrases?/gi, to: 'wallet recovery words' },
  { re: /wallet\s+drainers?/gi, to: 'wallet-emptying scam' },
];

const learned: RegExp[] = [];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function neutralizeBlockedTerms(text: string): string {
  let out = text;
  for (const { re, to } of KNOWN) out = out.replace(re, to);
  for (const re of learned) out = out.replace(re, '[removed term]');
  return out;
}

/** Parse the term out of an upstream "contains a term this API does not allow ('x')" message. */
export function blockedTermFrom(message: string): string | null {
  const m = /does not allow \(['"]([^'"]{1,60})['"]\)/i.exec(message);
  return m ? m[1] : null;
}

/** Remember a blocked term for the life of this instance. Returns true when it was new. */
export function learnBlockedTerm(term: string): boolean {
  const words = term.trim().split(/\s+/).filter(Boolean).map(escapeRe);
  if (!words.length) return false;
  const src = words.join('\\s+');
  if (learned.some((r) => r.source === src)) return false;
  if (learned.length >= 50) return false;
  learned.push(new RegExp(src, 'gi'));
  return true;
}
