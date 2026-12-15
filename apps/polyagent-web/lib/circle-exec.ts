/**
 * Circle testnet execution for the Pay USDC card. Server-only.
 *
 * Runs ONLY behind circleDemoGate (testnet mode + TEST key + entity
 * secret + wallet id). Balance is checked before submitting, the
 * transfer polls to a terminal state, and a receipt is only ever
 * built from a COMPLETE transfer with a real tx hash. The client is
 * injectable so tests never touch the network.
 */

import { createHash } from "node:crypto";
import { ARC_TESTNET, circleDemoGate } from "./circle-usdc.ts";

/**
 * Deterministic idempotency key from the card id, formatted as a
 * UUID for Circle. A retry of the same card reuses the same key,
 * so Circle dedupes instead of double-sending.
 */
export function circleIdempotencyKey(cardId: string): string {
  const hex = createHash("sha256").update(`polyagent:circle-testnet:${cardId}`).digest("hex");
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export interface CircleClientLike {
  getWalletTokenBalance(input: { id: string }): Promise<{
    data?: {
      tokenBalances?: Array<{
        amount: string;
        token: { id?: string; symbol?: string; tokenAddress?: string };
      }>;
    };
  }>;
  createTransaction(input: {
    walletId: string;
    tokenId: string;
    destinationAddress: string;
    amount: string[];
    fee: { type: "level"; config: { feeLevel: string } };
    idempotencyKey: string;
    refId: string;
  }): Promise<{ data?: { id?: string } }>;
  getTransaction(input: { id: string }): Promise<{
    data?: { transaction?: { state?: string; txHash?: string } };
  }>;
}

export type CircleExecResult =
  | { ok: true; circleTxId: string; txHash: string }
  | { ok: false; error: string; circleTxId?: string };

const TERMINAL = new Set(["COMPLETE", "FAILED", "DENIED", "CANCELLED"]);

async function defaultClient(
  env: Record<string, string | undefined>,
): Promise<CircleClientLike> {
  const sdk = await import("@circle-fin/developer-controlled-wallets");
  return sdk.initiateDeveloperControlledWalletsClient({
    apiKey: env.CIRCLE_API_KEY!.trim(),
    entitySecret: env.CIRCLE_ENTITY_SECRET!.trim(),
  }) as unknown as CircleClientLike;
}

export async function executeUsdcTransfer(
  input: { amountUsdc: string; destinationAddress: string; cardId: string },
  opts: {
    env?: Record<string, string | undefined>;
    client?: CircleClientLike;
    sleep?: (ms: number) => Promise<void>;
    pollAttempts?: number;
  } = {},
): Promise<CircleExecResult> {
  const env = opts.env ?? process.env;
  const gate = circleDemoGate(env);
  if (!gate.on) return { ok: false, error: gate.reason };
  if (!/^0x[0-9a-fA-F]{40}$/.test(input.destinationAddress)) {
    return { ok: false, error: "Recipient address is not a valid wallet address. Nothing was sent." };
  }
  const amount = Number(input.amountUsdc);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: "Amount must be more than 0 USDC. Nothing was sent." };
  }
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  try {
    const client = opts.client ?? (await defaultClient(env));
    const balances = await client.getWalletTokenBalance({ id: gate.walletId });
    const usdc = (balances.data?.tokenBalances ?? []).find(
      (b) => b.token.symbol?.toUpperCase() === "USDC" && b.token.id,
    );
    if (!usdc?.token.id) {
      return { ok: false, error: `Demo wallet has no USDC on ${ARC_TESTNET.label} yet. Nothing was sent.` };
    }
    if (Number(usdc.amount) < amount) {
      return {
        ok: false,
        error: `Demo wallet holds ${usdc.amount} test USDC — less than ${input.amountUsdc}. Nothing was sent.`,
      };
    }
    const submitted = await client.createTransaction({
      walletId: gate.walletId,
      tokenId: usdc.token.id,
      destinationAddress: input.destinationAddress,
      amount: [amount.toFixed(6).replace(/0+$/, "").replace(/\.$/, ".0")],
      fee: { type: "level", config: { feeLevel: "MEDIUM" } },
      idempotencyKey: circleIdempotencyKey(input.cardId),
      refId: `polyagent-usdc-card-${input.cardId}`.slice(0, 100),
    });
    const circleTxId = submitted.data?.id;
    if (!circleTxId) return { ok: false, error: "Circle did not accept the transfer. Nothing was sent." };
    const attempts = opts.pollAttempts ?? 40;
    for (let i = 0; i < attempts; i++) {
      const res = await client.getTransaction({ id: circleTxId });
      const tx = res.data?.transaction;
      if (tx?.state && TERMINAL.has(tx.state)) {
        if (tx.state === "COMPLETE" && tx.txHash) {
          return { ok: true, circleTxId, txHash: tx.txHash };
        }
        return {
          ok: false,
          circleTxId,
          error: `Circle transfer ended ${tx.state.toLowerCase()} on ${ARC_TESTNET.label}. No receipt was issued.`,
        };
      }
      await sleep(3000);
    }
    return {
      ok: false,
      circleTxId,
      error: "Transfer is still confirming on Arc testnet — check the card again in a minute.",
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Circle request failed.";
    return { ok: false, error: `Circle testnet transfer failed: ${message.slice(0, 200)}` };
  }
}
