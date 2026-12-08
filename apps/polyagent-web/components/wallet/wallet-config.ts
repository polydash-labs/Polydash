// Reown AppKit (WalletConnect) modal for wallet sign-in.
//
// The standard path, per Jon (Dec 7): the modal comes from the Reown
// AppKit SDK, not hand-rolled connectors. A browser task is creating the
// Polyagent project in Reown Cloud under crixis31@gmail.com and setting
// NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID (and WALLETCONNECT_PROJECT_ID) in
// Vercel, Preview + Production.
//
// The modal is created only when the project ID exists at runtime. When
// it is missing, nothing here throws and no modal opens — the sign-in UI
// shows an honest "not set up yet" state instead (see wallet-auth.tsx).
// The project ID is public (NEXT_PUBLIC_), never a secret.

import { createAppKit } from "@reown/appkit/react";
import { WagmiAdapter } from "@reown/appkit-adapter-wagmi";
import { hoodChain } from "@/lib/privy-config";
import { FEATURED_WALLET_IDS } from "./featured-wallets";

export const WALLETCONNECT_PROJECT_ID = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? "";
export const walletConnectConfigured = WALLETCONNECT_PROJECT_ID.length > 0;

/**
 * The wagmi config AppKit manages, or null when the project ID is
 * missing. Created once at module load; AppKit is SSR-safe at module
 * scope (the modal only renders on the client).
 */
export const wagmiAdapter = walletConnectConfigured
  ? new WagmiAdapter({
      networks: [hoodChain],
      projectId: WALLETCONNECT_PROJECT_ID,
      ssr: true,
    })
  : null;

if (wagmiAdapter) {
  createAppKit({
    adapters: [wagmiAdapter],
    networks: [hoodChain],
    defaultNetwork: hoodChain,
    projectId: WALLETCONNECT_PROJECT_ID,
    metadata: {
      name: "Polyagent",
      description: "Your own AI agent. Live on Arbitrum and Robinhood Chain.",
      url: "https://polyagent.cloud",
      icons: ["https://polyagent.cloud/icon.png"],
    },
    themeMode: "dark",
    themeVariables: { "--w3m-accent": "#00E676" },
    // Wallets only: no email/social sign-in, no swaps, no on-ramp.
    // The modal lists MetaMask, Coinbase Wallet, Rainbow, Trust Wallet,
    // Ledger, and the rest via WalletConnect. The five named wallets
    // are featured explicitly (see featured-wallets.ts): the explorer's
    // chain filter drops Rainbow and Ledger for Robinhood Chain and
    // buries Coinbase Wallet, so the default list does not show them.
    featuredWalletIds: FEATURED_WALLET_IDS,
    features: {
      analytics: false,
      email: false,
      socials: false,
      swaps: false,
      onramp: false,
    },
    allWallets: "SHOW",
  });
}
