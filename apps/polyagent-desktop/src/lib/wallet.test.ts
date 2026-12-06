import { describe, expect, it } from "vitest";
import { AGENT_WALLET, ARBITRUM_CHAIN_ID, buildCreateWalletCall, dailyCapFromDollars } from "./wallet";

describe("wallet", () => {
  it("keeps createWallet unavailable while writes are off", () => {
    expect(() =>
      buildCreateWalletCall({
        writesEnabled: false,
        owner: "0x0000000000000000000000000000000000000001",
        backupKey: "0x0000000000000000000000000000000000000002",
        agentKey: "0x0000000000000000000000000000000000000003",
        dailyCap: dailyCapFromDollars(10),
        allowedTargets: [],
        saltNonce: 1n,
      }),
    ).toThrow(/writes are off/i);
  });

  it("encodes a createWallet call on Arbitrum only when writes are on", () => {
    const call = buildCreateWalletCall({
      writesEnabled: true,
      owner: "0x0000000000000000000000000000000000000001",
      backupKey: "0x0000000000000000000000000000000000000002",
      agentKey: "0x0000000000000000000000000000000000000003",
      dailyCap: dailyCapFromDollars(10),
      allowedTargets: [],
      saltNonce: 7n,
    });
    expect(call.chainId).toBe(ARBITRUM_CHAIN_ID);
    expect(call.to.toLowerCase()).toBe(AGENT_WALLET.factory.toLowerCase());
    expect(call.value).toBe(0n);
    expect(call.data.startsWith("0x")).toBe(true);
    expect(call.data.length).toBeGreaterThan(10);
    expect(() => dailyCapFromDollars(0)).toThrow(/\$1/);
    expect(dailyCapFromDollars(1)).toBe(1_000_000n);
    expect(dailyCapFromDollars(5000)).toBe(5_000_000_000n);
  });
});
