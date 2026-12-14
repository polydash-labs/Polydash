// Privy sign-in for Polyagent (same pattern as Polypad).
//
// The Privy app ID is a PUBLIC client ID, not a secret — but until it is
// set, every Privy path in the site is off and the site behaves exactly as
// before: `privyEnabled` is false, no Privy provider mounts, no sign-in
// button renders, and no Privy code runs. The polyagent Privy app lives
// under the operator account; NEXT_PUBLIC_PRIVY_APP_ID (Preview scope) and
// PRIVY_APP_SECRET (Secret type, Preview scope) are set on the Vercel
// project, so the next Preview deployment turns this on. The server
// verifies the Privy access token in lib/credits/privy.ts.

import type { PrivyClientConfig } from "@privy-io/react-auth";
import { defineChain } from "viem";

export const PRIVY_APP_ID = process.env.NEXT_PUBLIC_PRIVY_APP_ID ?? "";
export const privyEnabled = PRIVY_APP_ID.length > 0;

/** Robinhood Chain — the only chain Polyagent credits use. */
export const hoodChain = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } },
  blockExplorers: { default: { name: "Blockscout", url: "https://robinhoodchain.blockscout.com" } },
});

export const privyClientConfig: PrivyClientConfig = {
  // Email first, then the social login most newcomers already have.
  loginMethods: ["email", "google"],
  appearance: {
    theme: "dark",
    accentColor: "#00E676",
  },
  // A wallet is made for the person when they sign in, but only if they do
  // not already have one — someone connecting an external wallet keeps it.
  embeddedWallets: {
    ethereum: { createOnLogin: "users-without-wallets" },
  },
  supportedChains: [hoodChain],
  defaultChain: hoodChain,
};
