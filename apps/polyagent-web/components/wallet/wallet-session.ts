// Wallet sign-in session markers in the browser.
//
// Two pieces of state, kept separate on purpose:
// - "polyagent:session" holds the Polyagent session token (same key the
//   Privy flow uses in app/chat/chat-client.tsx and
//   app/credits/pay/pay-client.tsx, so a wallet sign-in is a normal
//   sign-in to the rest of the site).
// - "polyagent:wallet-address" holds the wallet address that signed in,
//   so the header can show it and the Privy button can hide itself.
// Both are cleared on sign-out. Neither ever leaves the browser except
// as the Bearer token on API calls, like the email session.

export const SESSION_KEY = "polyagent:session";
export const WALLET_ADDRESS_KEY = "polyagent:wallet-address";
export const WALLET_SESSION_EVENT = "polyagent:wallet-session";

export function getWalletAddress(): string | null {
  try {
    return localStorage.getItem(WALLET_ADDRESS_KEY);
  } catch {
    return null;
  }
}

export function setWalletSession(sessionToken: string, address: string): void {
  try {
    localStorage.setItem(SESSION_KEY, sessionToken);
    localStorage.setItem(WALLET_ADDRESS_KEY, address.toLowerCase());
  } catch {
    // Private mode: the session still works for this page load, it
    // just will not survive a reload.
  }
  window.dispatchEvent(new Event(WALLET_SESSION_EVENT));
}

export function clearWalletSession(): void {
  try {
    localStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(WALLET_ADDRESS_KEY);
  } catch {
    // Nothing to clean up.
  }
  window.dispatchEvent(new Event(WALLET_SESSION_EVENT));
}

export function subscribeWalletSession(callback: () => void): () => void {
  window.addEventListener(WALLET_SESSION_EVENT, callback);
  return () => window.removeEventListener(WALLET_SESSION_EVENT, callback);
}
