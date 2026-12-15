/**
 * Wallet display math — pure, no chain calls, no secrets. Mirrors
 * apps/polyagent-desktop/src/lib/wallet-display.ts; keep the two in
 * step when the copy changes.
 *
 * Every number shown in the chat wallet card comes from a live read
 * (GET /api/credits/agent-wallet) or is an honest empty/error state.
 * Nothing here invents a balance, a cap, or a spent amount.
 */

export function truncateAddress(address: string): string {
  const trimmed = address.trim();
  if (trimmed.length <= 12) return trimmed;
  return `${trimmed.slice(0, 6)}…${trimmed.slice(-4)}`;
}

export function isAddressLike(value: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(value.trim());
}

/** Parse a decimal money string ("12.34") into a number, or null when it is not a usable amount. */
export function parseMoney(value: string | null | undefined): number | null {
  if (value == null) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export interface CapSummary {
  /** Daily limit in dollars, when the wallet reports one. */
  cap: number | null;
  /** Spent so far today in dollars, when the wallet reports it. */
  spent: number | null;
  /** Daily limit minus spent today, floored at zero, when both are known. */
  left: number | null;
}

export function capSummary(dailyCap: string | null | undefined, dailySpent: string | null | undefined): CapSummary {
  const cap = parseMoney(dailyCap);
  const spent = parseMoney(dailySpent);
  const left = cap != null && spent != null ? Math.max(0, cap - spent) : null;
  return { cap, spent, left };
}

export function formatUsd(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

/** "0.0123 ETH" — four decimals, trailing zeros trimmed, never a made-up price. */
export function formatEthBalance(ethBalance: string): string {
  const parsed = Number(String(ethBalance).trim());
  if (!Number.isFinite(parsed) || parsed < 0) return "—";
  if (parsed === 0) return "0 ETH";
  return `${parsed.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")} ETH`;
}

/**
 * Top-up link that carries the sign-in with it: the pay page reads
 * ?session=, saves it, and strips it from the address bar, so the user
 * is never asked to sign in again after topping up. Without a session
 * the plain pay page is returned.
 */
export function topUpHref(sessionToken: string | null | undefined, amountDollars?: number): string {
  const parts: string[] = [];
  if (sessionToken?.trim()) parts.push(`session=${encodeURIComponent(sessionToken.trim())}`);
  if (amountDollars != null && Number.isFinite(amountDollars) && amountDollars >= 1) {
    parts.push(`amount=${Math.round(amountDollars)}`);
  }
  const query = parts.join("&");
  return query ? `/credits/pay?${query}` : "/credits/pay";
}
