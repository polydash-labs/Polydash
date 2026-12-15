/**
 * Arc mainnet execution for the Pay USDC card. Server-only.
 *
 * Real USDC from Polyagent's OWN dedicated agent wallet — not a
 * Circle Wallets live key. Runs ONLY behind arcMainnetGate
 * (POLYAGENT_ARC_MAINNET_MODE=enabled + agent wallet key in server
 * env + allowlisted approver). The private key is read from env,
 * used to sign in-process, and never logged, returned, or put on a
 * card. Chain id (5042) and the USDC ERC-20 address are pinned in
 * code and re-verified against the RPC before signing: a wrong
 * chain or a non-6-decimal token refuses, nothing is sent.
 *
 * Idempotency: the signed transaction's hash is computed locally
 * and persisted onto the executing card (onSigned) BEFORE
 * broadcast, so a crash or retry can never submit a second payment
 * for the same card — approve sees the stored hash and refuses.
 * The idempotency key is deterministic from the card id.
 *
 * The client is injectable so tests never touch the network.
 */

import { createHash } from "node:crypto";
import {
  createPublicClient,
  defineChain,
  encodeFunctionData,
  formatUnits,
  http,
  keccak256,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { ARC_MAINNET, arcMainnetGate } from "./circle-usdc.ts";

const GWEI = 1_000_000_000n;
/** Refuse rather than pay a fee spike: maxFeePerGas ceiling. */
export const ARC_MAINNET_MAX_FEE_PER_GAS = 500n * GWEI;
/** Priority fee is capped; a stuck tx is safer than an overpaid one. */
export const ARC_MAINNET_MAX_PRIORITY_FEE = 2n * GWEI;
/** An ERC-20 transfer is ~50–65k gas; anything far above is wrong. */
export const ARC_MAINNET_MAX_GAS_LIMIT = 200_000n;

const ERC20_ABI = [
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "decimals",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
  },
] as const;

export const arcMainnetChain = defineChain({
  id: ARC_MAINNET.chainId,
  name: ARC_MAINNET.label,
  nativeCurrency: { name: "USDC", symbol: "USDC", decimals: ARC_MAINNET.nativeDecimals },
  rpcUrls: { default: { http: [ARC_MAINNET.rpcUrl] } },
  blockExplorers: { default: { name: "Arc Explorer", url: "https://explorer.arc.io" } },
});

/** Deterministic idempotency key from the card id (stable across retries). */
export function deterministicIdempotencyKey(cardId: string, scope = "arc-mainnet"): string {
  return createHash("sha256").update(`polyagent:${scope}:${cardId}`).digest("hex");
}

/** Agent wallet public address from server env, or null. Never the key. */
export function arcMainnetSenderAddress(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const key = env.POLYAGENT_ARC_MAINNET_PRIVATE_KEY?.trim() ?? "";
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) return null;
  try {
    return privateKeyToAccount(key as Hex).address;
  } catch {
    return null;
  }
}

/** Exact USDC amount string → micro-USDC (6 decimals). Null if invalid. */
export function parseUsdcAmountToMicro(amountUsdc: string): bigint | null {
  const match = amountUsdc.trim().match(/^([0-9]+)(?:\.([0-9]{1,6}))?$/);
  if (!match) return null;
  const micro = BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? "").padEnd(6, "0") || "0");
  return micro > 0n ? micro : null;
}

/**
 * EIP-1559 maxFeePerGas with Arc's 20 gwei minimum base fee as a
 * floor: max(2×baseFee + priority, 20 gwei + priority), priority
 * capped. Null when the result would pass the fee-spike ceiling.
 */
export function computeMaxFeePerGas(
  baseFeePerGas: bigint | null,
  suggestedPriorityFee: bigint,
): { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } | null {
  const priority =
    suggestedPriorityFee > ARC_MAINNET_MAX_PRIORITY_FEE
      ? ARC_MAINNET_MAX_PRIORITY_FEE
      : suggestedPriorityFee < 0n
        ? 0n
        : suggestedPriorityFee;
  const floor = BigInt(ARC_MAINNET.minBaseFeeGwei) * GWEI + priority;
  const fromBase = baseFeePerGas != null && baseFeePerGas > 0n ? baseFeePerGas * 2n + priority : 0n;
  const maxFeePerGas = fromBase > floor ? fromBase : floor;
  if (maxFeePerGas > ARC_MAINNET_MAX_FEE_PER_GAS) return null;
  return { maxFeePerGas, maxPriorityFeePerGas: priority };
}

export interface ArcSignInput {
  chainId: number;
  to: string;
  data: Hex;
  value: bigint;
  gas: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  nonce: number;
}

export interface ArcMainnetClientLike {
  getChainId(): Promise<number>;
  readUsdcDecimals(): Promise<number>;
  /** Native balance, 18 decimals (same USDC balance, gas view). */
  getNativeBalance(address: string): Promise<bigint>;
  /** ERC-20 balance, 6 decimals. */
  getUsdcBalance(address: string): Promise<bigint>;
  estimateTransferGas(input: { from: string; to: string; data: Hex }): Promise<bigint>;
  getBaseFeePerGas(): Promise<bigint | null>;
  getMaxPriorityFeePerGas(): Promise<bigint>;
  getNonce(address: string): Promise<number>;
  signTransfer(input: ArcSignInput): Promise<{ serializedTransaction: Hex; txHash: string }>;
  sendRawTransaction(serializedTransaction: Hex): Promise<string>;
  getReceipt(txHash: string): Promise<{ status: "success" | "reverted" } | null>;
}

function defaultClient(privateKey: Hex): ArcMainnetClientLike {
  const account = privateKeyToAccount(privateKey);
  const client = createPublicClient({ chain: arcMainnetChain, transport: http(ARC_MAINNET.rpcUrl) });
  const usdc = ARC_MAINNET.usdcAddress as Hex;
  return {
    getChainId: () => client.getChainId(),
    readUsdcDecimals: async () =>
      Number(await client.readContract({ address: usdc, abi: ERC20_ABI, functionName: "decimals" })),
    getNativeBalance: (address) => client.getBalance({ address: address as Hex }),
    getUsdcBalance: (address) =>
      client.readContract({
        address: usdc,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [address as Hex],
      }),
    estimateTransferGas: (input) =>
      client.estimateGas({ account: input.from as Hex, to: input.to as Hex, data: input.data }),
    getBaseFeePerGas: async () => {
      const block = await client.getBlock({ blockTag: "latest" });
      return block.baseFeePerGas ?? null;
    },
    getMaxPriorityFeePerGas: async () => {
      try {
        return await client.estimateMaxPriorityFeePerGas();
      } catch {
        return 0n;
      }
    },
    getNonce: (address) =>
      client.getTransactionCount({ address: address as Hex, blockTag: "pending" }),
    signTransfer: async (input) => {
      const serializedTransaction = await account.signTransaction({
        chainId: input.chainId,
        to: input.to as Hex,
        data: input.data,
        value: input.value,
        gas: input.gas,
        maxFeePerGas: input.maxFeePerGas,
        maxPriorityFeePerGas: input.maxPriorityFeePerGas,
        nonce: input.nonce,
        type: "eip1559",
      });
      return { serializedTransaction, txHash: keccak256(serializedTransaction) };
    },
    sendRawTransaction: (serializedTransaction) =>
      client.sendRawTransaction({ serializedTransaction }),
    getReceipt: async (txHash) => {
      try {
        const receipt = await client.getTransactionReceipt({ hash: txHash as Hex });
        return { status: receipt.status };
      } catch {
        return null; // not mined yet (or RPC hiccup) — keep polling
      }
    },
  };
}

export type ArcMainnetExecResult =
  | { ok: true; txHash: string; senderAddress: string; idempotencyKey: string }
  | { ok: false; error: string; txHash?: string; idempotencyKey: string };

export async function executeArcMainnetTransfer(
  input: { amountUsdc: string; destinationAddress: string; cardId: string; email?: string | null },
  opts: {
    env?: Record<string, string | undefined>;
    client?: ArcMainnetClientLike;
    sleep?: (ms: number) => Promise<void>;
    pollAttempts?: number;
    /**
     * Persist the signed tx hash + nonce onto the executing card.
     * Awaited BEFORE broadcast; if it throws, nothing is broadcast.
     */
    onSigned?: (signed: { txHash: string; nonce: number; idempotencyKey: string }) => Promise<void>;
  } = {},
): Promise<ArcMainnetExecResult> {
  const env = opts.env ?? process.env;
  const idempotencyKey = deterministicIdempotencyKey(input.cardId);
  const fail = (error: string, txHash?: string): ArcMainnetExecResult => ({
    ok: false,
    error,
    txHash,
    idempotencyKey,
  });
  const gate = arcMainnetGate(env, input.email);
  if (!gate.on) return fail(gate.reason);
  if (!/^0x[0-9a-fA-F]{40}$/.test(input.destinationAddress)) {
    return fail("Recipient address is not a valid wallet address. Nothing was sent.");
  }
  if (/^0x0{40}$/i.test(input.destinationAddress)) {
    return fail("Recipient address is the zero address. Nothing was sent.");
  }
  const amountMicro = parseUsdcAmountToMicro(input.amountUsdc);
  if (amountMicro == null) return fail("Amount must be more than 0 USDC. Nothing was sent.");
  const senderAddress = arcMainnetSenderAddress(env);
  if (!senderAddress) {
    return fail("Arc mainnet agent wallet is not set on the server yet. Nothing was sent.");
  }
  if (senderAddress.toLowerCase() === input.destinationAddress.toLowerCase()) {
    return fail("That is the agent wallet's own address. Nothing was sent.");
  }
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  try {
    const client =
      opts.client ?? defaultClient(env.POLYAGENT_ARC_MAINNET_PRIVATE_KEY!.trim() as Hex);
    // Pin the chain and token before anything is signed.
    const chainId = await client.getChainId();
    if (chainId !== ARC_MAINNET.chainId) {
      return fail(
        `Refusing to send: RPC reports chain ${chainId}, not Arc mainnet (${ARC_MAINNET.chainId}). Nothing was sent.`,
      );
    }
    const decimals = await client.readUsdcDecimals();
    if (decimals !== ARC_MAINNET.usdcDecimals) {
      return fail("Refusing to send: USDC contract decimals check failed. Nothing was sent.");
    }
    const data = encodeFunctionData({
      abi: ERC20_ABI,
      functionName: "transfer",
      args: [input.destinationAddress as Hex, amountMicro],
    });
    const [usdcBalance, nativeBalance, baseFee, suggestedPriority] = await Promise.all([
      client.getUsdcBalance(senderAddress),
      client.getNativeBalance(senderAddress),
      client.getBaseFeePerGas(),
      client.getMaxPriorityFeePerGas(),
    ]);
    const unfunded = () =>
      fail(
        `Agent wallet holds ${formatUnits(usdcBalance, ARC_MAINNET.usdcDecimals)} USDC on Arc mainnet — ` +
          `less than ${input.amountUsdc} USDC plus network fee. Fund the agent wallet first. Nothing was sent.`,
      );
    // Balance before gas estimation: estimating a transfer the
    // wallet can't cover reverts, which would mask the plain
    // "unfunded" refusal behind a raw RPC error.
    if (usdcBalance < amountMicro) return unfunded();
    const fees = computeMaxFeePerGas(baseFee, suggestedPriority);
    if (!fees) {
      return fail("Arc mainnet network fees are spiking right now. Nothing was sent — try again later.");
    }
    const estimatedGas = await client.estimateTransferGas({
      from: senderAddress,
      to: ARC_MAINNET.usdcAddress,
      data,
    });
    const gasLimit = (estimatedGas * 120n) / 100n;
    if (gasLimit > ARC_MAINNET_MAX_GAS_LIMIT) {
      return fail("Refusing to send: gas estimate is far above a normal USDC transfer. Nothing was sent.");
    }
    // One USDC balance, two views: the ERC-20 view covers the
    // amount (checked above), and the native (18-decimal) view must
    // cover amount + worst-case gas, since gas is paid in the
    // same USDC.
    const gasCostNative = gasLimit * fees.maxFeePerGas;
    const neededNative = amountMicro * 10n ** 12n + gasCostNative;
    if (nativeBalance < neededNative) return unfunded();
    const nonce = await client.getNonce(senderAddress);
    const signed = await client.signTransfer({
      chainId: ARC_MAINNET.chainId,
      to: ARC_MAINNET.usdcAddress,
      data,
      value: 0n,
      gas: gasLimit,
      maxFeePerGas: fees.maxFeePerGas,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
      nonce,
    });
    if (!/^0x[0-9a-fA-F]{64}$/.test(signed.txHash)) {
      return fail("Signing failed. Nothing was sent.");
    }
    // Record the hash BEFORE broadcast: from here on, this card can
    // never be submitted twice, even if the process dies mid-send.
    if (opts.onSigned) {
      try {
        await opts.onSigned({ txHash: signed.txHash, nonce, idempotencyKey });
      } catch {
        return fail(
          "Couldn't record the signed payment, so it was not broadcast. Ask for a fresh card — nothing was sent.",
          signed.txHash,
        );
      }
    }
    try {
      await client.sendRawTransaction(signed.serializedTransaction);
    } catch {
      return fail(
        "The payment was signed but broadcast didn't confirm — it may still land. Do not pay again; check the explorer link on the card.",
        signed.txHash,
      );
    }
    const attempts = opts.pollAttempts ?? 40;
    for (let i = 0; i < attempts; i++) {
      const receipt = await client.getReceipt(signed.txHash);
      if (receipt?.status === "success") {
        return { ok: true, txHash: signed.txHash, senderAddress, idempotencyKey };
      }
      if (receipt?.status === "reverted") {
        return fail("The Arc mainnet transfer reverted on-chain. No USDC moved.", signed.txHash);
      }
      await sleep(3000);
    }
    return fail(
      "Transfer is still confirming on Arc mainnet — do not pay again. Check the explorer link on the card in a minute.",
      signed.txHash,
    );
  } catch (err) {
    let message = err instanceof Error ? err.message : "Arc mainnet request failed.";
    const key = env.POLYAGENT_ARC_MAINNET_PRIVATE_KEY?.trim();
    if (key) message = message.split(key).join("[redacted]");
    return fail(`Arc mainnet transfer failed: ${message.slice(0, 200)}. Nothing was sent.`);
  }
}
