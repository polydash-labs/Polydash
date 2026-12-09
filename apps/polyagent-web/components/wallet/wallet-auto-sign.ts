// When a connected wallet may start wallet sign-in (nonce +
// personal_sign) on its own, with no tap.
//
// Auto-sign is allowed ONLY right after the user tapped "Connect
// Wallet" (or "Change wallet") in this mount — the AppKit modal they
// just opened connected the wallet, so finishing sign-in is what they
// asked for. A WalletConnect session restored on page load must NEVER
// fire a signature request by itself: wagmi restores the persisted
// session as soon as the page mounts, and the wallet app then pops a
// signing prompt on the user's phone with no tap on our site. That is
// exactly what happened to Jon on /chat, Dec 8, 2026 — he tapped
// "Continue with email" and a wallet signature request for his Quant
// Trader wallet (0x825e…) appeared instead, from a restored session
// he never asked to sign with. The email button was wired correctly
// to Privy the whole time; the wallet prompt was the restored
// session auto-signing underneath it.
//
// When the session is restored (or the wallet was already connected),
// the gate shows "Sign in with this wallet" and waits for the tap —
// that button is the explicit wallet action, and it calls signIn
// directly, never through here.

export function shouldAutoSignWallet(args: {
  isConnected: boolean;
  address: string | null | undefined;
  /** True only when the user tapped Connect/Change wallet in this mount. */
  connectRequested: boolean;
  /** Lowercase address already attempted this mount, or null. */
  attemptedFor: string | null;
}): boolean {
  if (!args.isConnected || !args.address) return false;
  if (!args.connectRequested) return false;
  if (args.attemptedFor === args.address.toLowerCase()) return false;
  return true;
}
