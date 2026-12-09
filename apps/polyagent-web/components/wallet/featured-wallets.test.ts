import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FEATURED_WALLET_IDS } from "./featured-wallets.ts";

// The sign-in copy promises MetaMask, Coinbase Wallet, Rainbow, Trust
// Wallet, and Ledger, in that order. These WalletConnect Explorer IDs
// are what makes the modal actually show them: the explorer's chain
// filter drops Rainbow and Ledger for Robinhood Chain (eip155:4663),
// so without this list the copy would promise wallets the modal does
// not show. If an ID here changes, the copy and the modal must be
// re-checked together. IDs verified against api.web3modal.org, Dec 7.
describe("featured wallets", () => {
  it("features the five wallets the copy names, in copy order", () => {
    assert.deepEqual(FEATURED_WALLET_IDS, [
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
    ]);
  });
});
