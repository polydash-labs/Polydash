/**
 * Wallet display math — pure, no chain calls, no secrets.
 *
 * Every number shown in the chat wallet strip and in approval summaries
 * comes from a live wallet read (see lib/wallet.ts) or is an honest
 * empty/error state. Nothing here invents a balance, a cap, or a spent
 * amount. Amounts are parsed from the decimal strings the read returns
 * (daily cap / spent are USDG dollars with 6 decimals); a value that
 * does not parse is treated as unknown, never as zero.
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

/**
 * What is left under the daily limit after this action, when the action
 * is priced in the same dollars as the limit (USDG). Any other token —
 * or an amount that does not parse — returns null: the strip shows the
 * limit left today instead of guessing a conversion.
 */
export function leftAfterAction(cap: CapSummary, amount: string | null | undefined, token: string | null | undefined): number | null {
  if (cap.left == null) return null;
  if (typeof token !== "string" || token.trim().toUpperCase() !== "USDG") return null;
  const value = parseMoney(amount);
  if (value == null) return null;
  return Math.max(0, cap.left - value);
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

/** Short plain-language status for a wallet read, or null when there is nothing to warn about. */
export function walletStatusLine(view: {
  isPolypadWallet: boolean;
  frozen: boolean | null;
  policy: { exists: boolean } | null;
}): string | null {
  if (view.frozen === true) return "This wallet is frozen — it can't spend right now.";
  if (!view.isPolypadWallet) return "This is not a Polypad agent wallet, so it has no daily limit here.";
  if (!view.policy || !view.policy.exists) return "No daily limit is set for this wallet yet.";
  return null;
}
