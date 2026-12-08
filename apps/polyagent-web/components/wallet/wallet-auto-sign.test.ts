import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { shouldAutoSignWallet } from "./wallet-auto-sign.ts";

const ADDRESS = "0x825E0D093D584B3DC0E28AFC1BEBF39A95B693DA";

describe("shouldAutoSignWallet", () => {
  it("never auto-signs when no wallet is connected", () => {
    assert.equal(
      shouldAutoSignWallet({ isConnected: false, address: ADDRESS, connectRequested: true, attemptedFor: null }),
      false,
    );
    assert.equal(
      shouldAutoSignWallet({ isConnected: false, address: null, connectRequested: true, attemptedFor: null }),
      false,
    );
  });

  it("never auto-signs from a restored session — the Dec 8 /chat bug", () => {
    // Jon's phone wallet session was restored on page load and the
    // gate fired a signature request with no wallet tap. A connected
    // wallet with no Connect tap in this mount must stay silent.
    assert.equal(
      shouldAutoSignWallet({ isConnected: true, address: ADDRESS, connectRequested: false, attemptedFor: null }),
      false,
    );
  });

  it("auto-signs once right after the user taps Connect Wallet", () => {
    assert.equal(
      shouldAutoSignWallet({ isConnected: true, address: ADDRESS, connectRequested: true, attemptedFor: null }),
      true,
    );
  });

  it("does not auto-sign the same address twice in one mount", () => {
    assert.equal(
      shouldAutoSignWallet({
        isConnected: true,
        address: ADDRESS,
        connectRequested: true,
        attemptedFor: ADDRESS.toLowerCase(),
      }),
      false,
    );
  });

  it("matches the attempted address case-insensitively", () => {
    assert.equal(
      shouldAutoSignWallet({
        isConnected: true,
        address: ADDRESS.toLowerCase(),
        connectRequested: true,
        attemptedFor: ADDRESS.toLowerCase(),
      }),
      false,
    );
  });

  it("auto-signs a different wallet after one was already attempted", () => {
    assert.equal(
      shouldAutoSignWallet({
        isConnected: true,
        address: "0x1111111111111111111111111111111111111111",
        connectRequested: true,
        attemptedFor: ADDRESS.toLowerCase(),
      }),
      true,
    );
  });
});
