import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { agentWalletGET, readAgentWallet, type AgentWalletDeps } from "./agent-wallet.ts";

const PILOT = "0x655E6F7B3392e20F77FFFA40Db2D755F0294065F";
const USDG = "0x1111111111111111111111111111111111111111";
const AGENT_KEY = "0x2222222222222222222222222222222222222222";

/** Canned chain answers for the Pilot wallet: $100 limit, $9.75 spent, $16.93 USDG, 0.0123 ETH. */
function pilotDeps(overrides: Partial<AgentWalletDeps> = {}): AgentWalletDeps {
  return {
    getBalance: async () => 12_300_000_000_000_000n,
    isPolypadWallet: async () => true,
    capToken: async () => USDG as `0x${string}`,
    balanceOf: async () => 16_928_000n,
    agentKeyOf: async () => AGENT_KEY as `0x${string}`,
    frozen: async () => false,
    isKeyActive: async () => true,
    getPolicy: async () => [AGENT_KEY as `0x${string}`, 0n, 0, 23, true] as const,
    getTokenCaps: async () => 100_000_000n,
    getSpent: async () => [9_750_000n, 0n] as const,
    ...overrides,
  };
}

describe("agent wallet read", () => {
  it("reads balances, cap, and spent from the chain", async () => {
    const read = await readAgentWallet(PILOT, pilotDeps());
    assert.equal(read.address, PILOT);
    assert.equal(read.ethBalance, "0.0123");
    assert.equal(read.capTokenBalance, "16.928");
    assert.equal(read.isPolypadWallet, true);
    assert.equal(read.frozen, false);
    assert.equal(read.dailyCap, "100");
    assert.equal(read.dailySpent, "9.75");
  });

  it("reports a frozen wallet and a wallet with no policy honestly", async () => {
    const frozen = await readAgentWallet(PILOT, pilotDeps({ frozen: async () => true }));
    assert.equal(frozen.frozen, true);
    assert.equal(frozen.dailyCap, "100");
    const noPolicy = await readAgentWallet(
      PILOT,
      pilotDeps({ getPolicy: async () => [AGENT_KEY as `0x${string}`, 0n, 0, 23, false] as const }),
    );
    assert.equal(noPolicy.dailyCap, null);
    assert.equal(noPolicy.dailySpent, null);
    const foreign = await readAgentWallet(
      PILOT,
      pilotDeps({ isPolypadWallet: async () => false, agentKeyOf: async () => "0x0000000000000000000000000000000000000000" as `0x${string}` }),
    );
    assert.equal(foreign.isPolypadWallet, false);
    assert.equal(foreign.dailyCap, null);
  });

  it("keeps balances when the token balance cannot be read", async () => {
    const read = await readAgentWallet(
      PILOT,
      pilotDeps({
        balanceOf: async () => {
          throw new Error("no token");
        },
      }),
    );
    assert.equal(read.capTokenBalance, null);
    assert.equal(read.dailyCap, "100");
  });

  it("rejects a bad address and answers 502 when the chain does not answer", async () => {
    await assert.rejects(() => readAgentWallet("not an address", pilotDeps()), /valid wallet address/);
    const bad = await agentWalletGET(new Request("https://polyagent.cloud/api/credits/agent-wallet?address=nope"));
    assert.equal(bad.status, 400);
    const down = await agentWalletGET(new Request(`https://polyagent.cloud/api/credits/agent-wallet?address=${PILOT}`), () => {
      throw new Error("rpc down");
    });
    assert.equal(down.status, 502);
    const body = (await down.json()) as { error?: string };
    assert.match(body.error ?? "", /Couldn't read the wallet/);
  });

  it("serves the read for a good address", async () => {
    const res = await agentWalletGET(
      new Request(`https://polyagent.cloud/api/credits/agent-wallet?address=${PILOT}`),
      () => pilotDeps(),
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok?: boolean; dailyCap?: string; dailySpent?: string };
    assert.equal(body.ok, true);
    assert.equal(body.dailyCap, "100");
    assert.equal(body.dailySpent, "9.75");
  });
});
