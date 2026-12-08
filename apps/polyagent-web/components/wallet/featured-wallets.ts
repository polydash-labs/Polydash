// Featured wallets for the Reown AppKit sign-in modal.
//
// These WalletConnect Explorer (WalletGuide) IDs are shown at the top
// of the modal's main view, in this order, and first in All Wallets.
// The order matches the sign-in copy ("MetaMask, Coinbase Wallet,
// Rainbow, Trust Wallet, Ledger, and more").
//
// Why featured IDs instead of the default list: the explorer's chain
// filter drops wallets for Robinhood Chain (eip155:4663). Verified
// live against api.web3modal.org on Dec 7: with chains=eip155:4663
// the explorer returns 107 wallets, but Rainbow and Ledger are absent
// from all of them, and the modal's search (which also passes the
// chain filter) returns "No Wallet found" for them. Featured wallets
// are fetched without the chain filter, so they appear. The modal
// search still cannot find Rainbow or Ledger — that is an explorer
// limitation, not a config gap; the wallets are visible at the top of
// the modal without searching.
//
// Name notes (the modal shows the explorer's display name):
// - Coinbase Wallet's live entry is "Base (formerly Coinbase Wallet)"
//   — the app rebranded. The legacy "Coinbase Wallet" entry is a dead
//   record (no WalletConnect, no links) and must NOT be featured.
// - Ledger's entry is "Ledger Wallet".

export const FEATURED_WALLET_IDS: string[] = [
  // MetaMask
  "c57ca95b47569778a828d19178114f4db188b89b763c899ba0be274e97267d96",
  // Base (formerly Coinbase Wallet)
  "fd20dc426fb37566d803205b19bbc1d4096b248ac04548e3cfb6b3a38bd033aa",
  // Rainbow
  "1ae92b26df02f0abca6304df07debccd18262fdf5fe82daa81593582dac9a369",
  // Trust Wallet
  "4622a2b2d6af1c9844944291e5e7351a6aa24cd7b23099efac1b2fd875da31a0",
  // Ledger Wallet
  "19177a98252e07ddfc9af2083ba8e07ef627cb6103467ffebb3f8f4205fd7927",
];
