// Email / social sign-in + embedded wallet, via Privy.
//
// Privy is the default provider (chosen Nov 2026; Dynamic was the other
// option — no concrete technical reason to switch: Privy supports the exact
// wagmi-bridge pattern used here and its embedded wallets are recoverable by
// email/passkey, which is what the newcomer flow needs).
//
// The Privy app ID is a PUBLIC client ID, not a secret — but there is no app
// yet. Until Jon creates the Privy app and sets NEXT_PUBLIC_PRIVY_APP_ID,
// every Privy path in the site is off and the site behaves exactly as before:
// `privyEnabled` is false, no Privy provider mounts, no sign-in button
// renders, and no Privy code runs.

import type { PrivyClientConfig } from '@privy-io/react-auth';
import { arbitrumChain, CHAIN_CHOICE_STORAGE_KEY, robinhoodChain } from './chain';

export const PRIVY_APP_ID = process.env.NEXT_PUBLIC_PRIVY_APP_ID ?? '';
export const privyEnabled = PRIVY_APP_ID.length > 0;

/**
 * The chain a fresh embedded wallet is created on. It follows the chain the
 * user picked at connect time (lib/chain-choice.tsx): the stored choice is
 * read here at page load, so a returning Arbitrum user gets an Arbitrum
 * wallet straight from the email sign-in, with no switch after. If the
 * choice changes mid-session, the bridge switches the wallet after login
 * (ApplyChainChoice), so the outcome is the same either way.
 */
function storedDefaultChain() {
  if (typeof window === 'undefined') return robinhoodChain;
  try {
    return window.localStorage.getItem(CHAIN_CHOICE_STORAGE_KEY) === String(arbitrumChain.id)
      ? arbitrumChain
      : robinhoodChain;
  } catch {
    return robinhoodChain;
  }
}

export const privyClientConfig: PrivyClientConfig = {
  // Email first, then the social login most newcomers already have.
  // Apple is NOT listed until its OAuth credentials are added in the Privy
  // dashboard (needs Jon's Apple Developer Services ID + key, Nov 25, 2026);
  // listing it here while disabled dashboard-side would show a dead button.
  loginMethods: ['email', 'google'],
  appearance: {
    theme: 'dark',
    accentColor: '#00E676',
    logo: '/polydash-mark-white.png',
  },
  // A wallet is made for the person when they sign in, but only if they do
  // not already have one — someone connecting MetaMask keeps using MetaMask.
  embeddedWallets: {
    ethereum: { createOnLogin: 'users-without-wallets' },
  },
  supportedChains: [robinhoodChain, arbitrumChain],
  defaultChain: storedDefaultChain(),
};
