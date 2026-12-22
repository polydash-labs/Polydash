import assert from "node:assert/strict";
import { test } from "node:test";
import {
  arcMainnetSenderAddress,
  computeMaxFeePerGas,
  deterministicIdempotencyKey,
  executeArcMainnetTransfer,
  parseUsdcAmountToMicro,
  type ArcMainnetClientLike,
  type ArcSignInput,
} from "./arc-mainnet-exec.ts";
import { ARC_MAINNET } from "./circle-usdc.ts";

const DEST = "0x161824039a4b9e248b50ffae2fa5ce8e3ff337ba";
const HASH = `0x${"b".repeat(64)}`;
const ENV = {
  POLYAGENT_ARC_MAINNET_MODE: "enabled",
  POLYAGENT_ARC_MAINNET_PRIVATE_KEY: `0x${"1".repeat(64)}`,
  POLYAGENT_ARC_MAINNET_ALLOWED_EMAILS: "jon@example.com",
};
const GWEI = 1_000_000_000n;

interface FakeState {
  chainId: number;
  decimals: number;
  usdcMicro: bigint;
  nativeWei: bigint;
  baseFee: bigint | null;
  priority: bigint;
  gas: bigint;
  receipt: { status: "success" | "reverted" } | null;
  signInputs: ArcSignInput[];
  broadcasts: string[];
  events: string[];
}

function fakeClient(over: Partial<FakeState> = {}): { client: ArcMainnetClientLike; state: FakeState } {
  const state: FakeState = {
    chainId: 5042,
    decimals: 6,
    usdcMicro: 10_000_000n, // 10 USDC
    nativeWei: 10n * 10n ** 18n, // same balance, 18-decimal view
    baseFee: 20n * GWEI,
    priority: 0n,
    gas: 52_000n,
    receipt: { status: "success" },
    signInputs: [],
    broadcasts: [],
    events: [],
    ...over,
  };
  const client: ArcMainnetClientLike = {
    async getChainId() { return state.chainId; },
    async readUsdcDecimals() { return state.decimals; },
    async getNativeBalance() { return state.nativeWei; },
    async getUsdcBalance() { return state.usdcMicro; },
    async estimateTransferGas() { return state.gas; },
    async getBaseFeePerGas() { return state.baseFee; },
    async getMaxPriorityFeePerGas() { return state.priority; },
    async getNonce() { return 7; },
    async signTransfer(input) {
      state.events.push("sign");
      state.signInputs.push(input);
      return { serializedTransaction: "0xdeadbeef", txHash: HASH };
    },
    async sendRawTransaction(serialized) {
      state.events.push("broadcast");
      state.broadcasts.push(serialized);
      return HASH;
    },
    async getReceipt() { return state.receipt; },
  };
  return { client, state };
}

const input = { amountUsdc: "0.50", destinationAddress: DEST, cardId: "card_mainnet_1", email: "jon@example.com" };

test("amount parsing is exact micro-USDC", () => {
  assert.equal(parseUsdcAmountToMicro("0.50"), 500_000n);
  assert.equal(parseUsdcAmountToMicro("1"), 1_000_000n);
  assert.equal(parseUsdcAmountToMicro("0.000001"), 1n);
  assert.equal(parseUsdcAmountToMicro("0.0000001"), null);
  assert.equal(parseUsdcAmountToMicro("0"), null);
  assert.equal(parseUsdcAmountToMicro("-1"), null);
  assert.equal(parseUsdcAmountToMicro("1e2"), null);
});

test("fee floor: maxFeePerGas never below 20 gwei base + priority", () => {
  assert.equal(computeMaxFeePerGas(1n * GWEI, 0n)!.maxFeePerGas, 20n * GWEI);
  assert.equal(computeMaxFeePerGas(null, 1n * GWEI)!.maxFeePerGas, 21n * GWEI);
  assert.equal(computeMaxFeePerGas(20n * GWEI, 0n)!.maxFeePerGas, 40n * GWEI);
  // Priority capped at 2 gwei; fee spike past ceiling refuses.
  assert.equal(computeMaxFeePerGas(20n * GWEI, 100n * GWEI)!.maxPriorityFeePerGas, 2n * GWEI);
  assert.equal(computeMaxFeePerGas(400n * GWEI, 0n), null);
});

test("gate OFF / wrong approver refuse before any client call", async () => {
  const { client, state } = fakeClient();
  const off = await executeArcMainnetTransfer(input, { env: {}, client });
  assert.equal(off.ok, false);
  assert.match((off as { error: string }).error, /not switched on/);
  const wrong = await executeArcMainnetTransfer(
    { ...input, email: "mallory@example.com" },
    { env: ENV, client },
  );
  assert.equal(wrong.ok, false);
  assert.equal(state.signInputs.length, 0);
  assert.equal(state.broadcasts.length, 0);
});

test("happy path pins chain 5042 + USDC, persists hash before broadcast", async () => {
  const { client, state } = fakeClient();
  const signed: Array<{ txHash: string; nonce: number }> = [];
  const result = await executeArcMainnetTransfer(input, {
    env: ENV,
    client,
    sleep: async () => {},
    onSigned: async (s) => {
      state.events.push("persist");
      signed.push(s);
    },
  });
  assert.equal(result.ok, true);
  assert.equal((result as { txHash: string }).txHash, HASH);
  assert.equal(state.signInputs.length, 1);
  const sign = state.signInputs[0];
  assert.equal(sign.chainId, ARC_MAINNET.chainId);
  assert.equal(sign.to, ARC_MAINNET.usdcAddress);
  assert.equal(sign.value, 0n);
  assert.equal(sign.nonce, 7);
  assert.ok(sign.maxFeePerGas >= 20n * GWEI);
  assert.deepEqual(state.events, ["sign", "persist", "broadcast"]);
  assert.equal(signed[0].txHash, HASH);
  // Deterministic idempotency from card id.
  assert.equal(
    (result as { idempotencyKey: string }).idempotencyKey,
    deterministicIdempotencyKey("card_mainnet_1"),
  );
});

test("wrong chain or decimals refuse, nothing signed", async () => {
  for (const over of [{ chainId: 8453 }, { decimals: 18 }]) {
    const { client, state } = fakeClient(over);
    const result = await executeArcMainnetTransfer(input, { env: ENV, client, sleep: async () => {} });
    assert.equal(result.ok, false);
    assert.equal(state.signInputs.length, 0);
    assert.equal(state.broadcasts.length, 0);
  }
});

test("unfunded wallet refuses plainly (amount, and amount+gas)", async () => {
  const empty = fakeClient({ usdcMicro: 0n, nativeWei: 0n });
  const r1 = await executeArcMainnetTransfer(input, { env: ENV, client: empty.client, sleep: async () => {} });
  assert.equal(r1.ok, false);
  assert.match((r1 as { error: string }).error, /holds 0 USDC.*Fund the agent wallet/);
  assert.equal(empty.state.signInputs.length, 0);
  // Covers the amount exactly but not amount + gas.
  const tight = fakeClient({ usdcMicro: 500_000n, nativeWei: 500_000n * 10n ** 12n });
  const r2 = await executeArcMainnetTransfer(input, { env: ENV, client: tight.client, sleep: async () => {} });
  assert.equal(r2.ok, false);
  assert.match((r2 as { error: string }).error, /plus network fee/);
  assert.equal(tight.state.signInputs.length, 0);
});

test("persist failure aborts before broadcast; reverted/timeout keep hash", async () => {
  const a = fakeClient();
  const r1 = await executeArcMainnetTransfer(input, {
    env: ENV,
    client: a.client,
    sleep: async () => {},
    onSigned: async () => { throw new Error("db down"); },
  });
  assert.equal(r1.ok, false);
  assert.equal((r1 as { txHash?: string }).txHash, HASH);
  assert.equal(a.state.broadcasts.length, 0, "never broadcast unrecorded");

  const b = fakeClient({ receipt: { status: "reverted" } });
  const r2 = await executeArcMainnetTransfer(input, { env: ENV, client: b.client, sleep: async () => {} });
  assert.equal(r2.ok, false);
  assert.match((r2 as { error: string }).error, /reverted/);
  assert.equal((r2 as { txHash?: string }).txHash, HASH);

  const c = fakeClient({ receipt: null });
  const r3 = await executeArcMainnetTransfer(input, {
    env: ENV,
    client: c.client,
    sleep: async () => {},
    pollAttempts: 2,
  });
  assert.equal(r3.ok, false);
  assert.match((r3 as { error: string }).error, /do not pay again/);
  assert.equal((r3 as { txHash?: string }).txHash, HASH);
});

test("sender address derives from key; self-pay and zero address refuse", async () => {
  const sender = arcMainnetSenderAddress(ENV);
  assert.match(sender!, /^0x[0-9a-fA-F]{40}$/);
  assert.equal(arcMainnetSenderAddress({}), null);
  const { client, state } = fakeClient();
  const self = await executeArcMainnetTransfer(
    { ...input, destinationAddress: sender! },
    { env: ENV, client, sleep: async () => {} },
  );
  assert.equal(self.ok, false);
  const zero = await executeArcMainnetTransfer(
    { ...input, destinationAddress: "0x0000000000000000000000000000000000000000" },
    { env: ENV, client, sleep: async () => {} },
  );
  assert.equal(zero.ok, false);
  assert.equal(state.signInputs.length, 0);
});
