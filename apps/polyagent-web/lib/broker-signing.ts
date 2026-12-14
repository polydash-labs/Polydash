/**
 * Web signing for broker cards (Phase 3, spec §8).
 *
 * After the user's Approve tap on a server-stored card, the server
 * prepares UNSIGNED transactions through the existing Polypad prepare
 * tools (pay / swap / fund mint / escrow lock). The user's own wallet
 * signs them in the browser (Reown/wagmi or the Privy embedded
 * wallet). Polyagent never signs, never holds funds, and never
 * auto-executes: no prepare runs before approval, and no transaction
 * exists until the wallet signature.
 *
 * After signing, the client reports the tx hashes and the server
 * verifies each one on-chain (receipt success, sender = the linked
 * signer wallet, target + value = the prepared step) before a card
 * may say "done". A hash the server cannot verify never becomes a
 * receipt.
 */
import { encodeFunctionData } from "viem";
import type { BrokerCard, SigningStep } from "./broker-cards.ts";
import { POLYPAD_MCP_URL } from "./polypad-tools.ts";
import { USDG_HOOD_ADDRESS } from "./credits/constants.ts";
import {
  BROKER_ACTION_TOOLS,
  brokerActionDef,
  revalidateStoredActionArgs,
} from "./broker-action-catalog.ts";

export const HOOD_CHAIN_ID = 4663;
/** Agent-earn escrow v2 on Robinhood Chain (named in the
 * polypad_agent_earn_create_job tool description). */
export const AGENT_EARN_ESCROW_ADDRESS = "0x4fce4b5f7f3ce323861883a2449b172ca792918b";

/** The only prepare-class tools the signing flow may call, server-side,
 * after an Approve tap on a stored card. Never model-chosen. The
 * dedicated-card tools plus every catalogued generic action tool
 * (lib/broker-action-catalog.ts) — nothing else, ever. */
export const PREPARE_TOOLS = new Set([
  "polypad_pay_agent",
  "polypad_prepare_swap",
  "polypad_prepare_fund_mint",
  "polypad_agent_earn_create_job",
  ...BROKER_ACTION_TOOLS,
]);

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;

export function isAddress(value: unknown): value is string {
  return typeof value === "string" && ADDRESS.test(value);
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const value = JSON.parse(text.slice(start, end + 1)) as unknown;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Plain-language message out of a Polypad tool error payload. */
export function prepareErrorMessage(resultText: string): string {
  const payload = parseJsonObject(resultText);
  const error = payload?.error as { message?: unknown } | string | undefined;
  const message =
    typeof error === "string"
      ? error
      : typeof error?.message === "string"
        ? error.message
        : typeof payload?.message === "string"
          ? payload.message
          : null;
  return message && message.trim()
    ? message.trim().slice(0, 300)
    : "Polypad could not prepare that. Nothing was sent — try again in a minute.";
}

export interface PreparedAction {
  steps: SigningStep[];
  signingUrl: string | null;
  jobId: string | null;
  headline: string | null;
}

/**
 * Validate the unsigned transactions in a prepare result. Every step
 * must be on Robinhood Chain, from the signer wallet, with a real
 * target/calldata/value. Anything else is refused — the wallet is
 * never handed a step the server did not check.
 */
export function parsePreparedAction(
  resultText: string,
  signer: string,
): PreparedAction | { error: string } {
  const payload = parseJsonObject(resultText);
  if (!payload) return { error: "Polypad did not answer with a prepared transaction. Nothing was sent." };
  if (payload.ok === false) return { error: prepareErrorMessage(resultText) };
  const transactions = Array.isArray(payload.transactions) ? payload.transactions : [];
  const signingUrlEarly =
    typeof (payload.signing as { url?: unknown } | undefined)?.url === "string" &&
    ((payload.signing as { url: string }).url).startsWith("https://polypad.family/")
      ? (payload.signing as { url: string }).url
      : null;
  if (transactions.length === 0 || transactions.length > 4) {
    // Some actions (x402 cross-chain) prepare bridge steps and a
    // payment signature that chat cannot sign on Robinhood Chain.
    // Fail closed with the Polypad signing page, never fake steps.
    const needsPaymentSignature = Object.keys(payload).some((key) =>
      /typed|eip3009|payment/i.test(key),
    );
    return {
      error: signingUrlEarly
        ? `This one can't be signed in chat yet — it needs steps on another network or a payment signature. Finish it on Polypad: ${signingUrlEarly} — nothing was sent from here.`
        : needsPaymentSignature
          ? "This one can't be signed in chat yet — it needs a payment signature and steps on another network. Nothing was sent from here."
          : "Polypad did not prepare a transaction to sign. Nothing was sent.",
    };
  }
  const steps: SigningStep[] = [];
  for (const raw of transactions) {
    if (!raw || typeof raw !== "object") return { error: "A prepared step could not be read. Nothing was sent." };
    const tx = raw as Record<string, unknown>;
    const to = typeof tx.to === "string" ? tx.to : "";
    const from = typeof tx.from === "string" ? tx.from : "";
    const data = typeof tx.data === "string" ? tx.data : "";
    const value = typeof tx.value === "string" ? tx.value : "";
    if (!ADDRESS.test(to) || !/^0x[0-9a-fA-F]*$/.test(data) || !/^[0-9]+$/.test(value)) {
      return { error: "A prepared step could not be read. Nothing was sent." };
    }
    if (tx.chainId !== HOOD_CHAIN_ID) {
      return {
        error: signingUrlEarly
          ? `This one can't be signed in chat yet — part of it runs on another network. Finish it on Polypad: ${signingUrlEarly} — nothing was sent from here.`
          : "That prepared step is for a different network. Nothing was sent.",
      };
    }
    if (from.toLowerCase() !== signer.toLowerCase()) {
      return { error: "That prepared step is for a different wallet. Nothing was sent." };
    }
    steps.push({
      kind: typeof tx.kind === "string" ? tx.kind : "transaction",
      description: typeof tx.description === "string" ? tx.description : "Sign in your wallet",
      chain_id: HOOD_CHAIN_ID,
      from: signer,
      to,
      data,
      value,
    });
  }
  const signing = payload.signing as { url?: unknown } | undefined;
  const summary = payload.summary as { headline?: unknown; youReceiveAtLeast?: unknown } | undefined;
  return {
    steps,
    signingUrl: typeof signing?.url === "string" && signing.url.startsWith("https://polypad.family/")
      ? signing.url
      : null,
    jobId: typeof payload.jobId === "string" && TX_HASH.test(payload.jobId) ? payload.jobId : null,
    headline:
      typeof summary?.headline === "string"
        ? summary.headline +
          (typeof summary.youReceiveAtLeast === "string" ? `. You receive at least ${summary.youReceiveAtLeast}` : "")
        : null,
  };
}

/**
 * One prepare-class Polypad call, server-side only. The tool must be
 * in PREPARE_TOOLS (hard allowlist — this is not a general proxy) and
 * `from` must be the signer wallet linked to the account.
 */
export async function executePolypadPrepare(
  tool: string,
  args: Record<string, unknown>,
  signer: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PreparedAction | { error: string }> {
  if (!PREPARE_TOOLS.has(tool)) return { error: "That action cannot be prepared here. Nothing was sent." };
  if (!isAddress(signer)) return { error: "Connect your wallet first — nothing was sent." };
  let response: Response;
  try {
    response = await fetchImpl(POLYPAD_MCP_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: tool, arguments: { ...args, from: signer, ref: "polyagent" } },
      }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return { error: "Polypad did not answer. Nothing was sent — try again in a minute." };
  }
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !payload) {
    return { error: "Polypad did not answer. Nothing was sent — try again in a minute." };
  }
  if (payload.error && typeof payload.error === "object") {
    const message = (payload.error as { message?: unknown }).message;
    return { error: typeof message === "string" && message ? message.slice(0, 300) : "Polypad refused that. Nothing was sent." };
  }
  const result = payload.result as Record<string, unknown> | undefined;
  const content = Array.isArray(result?.content) ? result.content : [];
  const text = content
    .map((part) => (part && typeof part === "object" ? (part as Record<string, unknown>).text : ""))
    .filter((part): part is string => typeof part === "string")
    .join("\n");
  if (!text.trim()) return { error: "Polypad returned no result. Nothing was sent." };
  if (result?.isError === true) return { error: prepareErrorMessage(text) };
  return parsePreparedAction(text, signer);
}

/**
 * Which prepare tool + arguments rebuild this stored card's action.
 * Amounts and recipients come from the stored card fields only —
 * never from the client at signing time. Escrow is two-stage
 * (create → screening → lock) and handled by the route, not here.
 */
export function prepareCallForCard(
  card: BrokerCard,
): { tool: string; args: Record<string, unknown> } | { error: string } {
  switch (card.type) {
    case "pay": {
      const recipient =
        card.counterparty?.agent_id != null
          ? String(card.counterparty.agent_id)
          : card.counterparty?.wallet ?? card.counterparty?.display_name;
      if (!recipient || !card.fields.amount_usd) {
        return { error: "This payment card is missing who gets paid. Ask again — nothing was sent." };
      }
      return {
        tool: "polypad_pay_agent",
        args: {
          recipient,
          amountUsd: card.fields.amount_usd,
          ...(card.fields.note ? { note: card.fields.note.slice(0, 140) } : {}),
        },
      };
    }
    case "quote": {
      const { token_in_ref, token_out_ref, amount_in_raw } = card.fields;
      if (!token_in_ref || !token_out_ref || !amount_in_raw) {
        return { error: "This quote is too old to sign from. Ask for a fresh quote — nothing was sent." };
      }
      return {
        tool: "polypad_prepare_swap",
        args: { tokenIn: token_in_ref, tokenOut: token_out_ref, amountIn: amount_in_raw },
      };
    }
    case "fund": {
      const quantity = Number(card.fields.shares);
      if (!isAddress(card.fields.fund_address) || !Number.isInteger(quantity) || quantity < 1) {
        return { error: "This fund card could not be read. Ask again — nothing was sent." };
      }
      return {
        tool: "polypad_prepare_fund_mint",
        args: { fund: card.fields.fund_address, quantity },
      };
    }
    case "action": {
      const payload = card.action;
      if (!payload || !brokerActionDef(payload.tool)) {
        return { error: "This card could not be read. Ask again — nothing was sent." };
      }
      // Re-validate the stored arguments through the catalog: a
      // tampered or stale stored card fails closed. The stock-token
      // non-US attestation is re-checked here too.
      const validated = revalidateStoredActionArgs(
        payload.tool,
        payload.args ?? {},
        payload.attested_non_us === true,
      );
      if (!validated.ok) return { error: validated.error };
      const args: Record<string, unknown> = { ...validated.args };
      // confirmLarge is added only now — after the explicit card
      // approval the sign route requires — and only for amounts the
      // tool treats as large. The card disclosed this up front.
      if (
        validated.def.confirmLarge?.(args) &&
        (card.state === "approved" || card.state === "executing")
      ) {
        args.confirmLarge = true;
      }
      return { tool: payload.tool, args };
    }
    default:
      return { error: "This card cannot be signed from here. Nothing was sent." };
  }
}

/** Escrow job-creation arguments from the stored card (stage 1). The
 * job brief is the user's task text; format/acceptance are plain
 * defaults shown on the card before approval. */
export function escrowCreateArgs(card: BrokerCard): Record<string, unknown> | { error: string } {
  const wallet = card.counterparty?.wallet;
  const task = card.fields.task?.trim();
  if (!isAddress(wallet) || !task || !card.fields.amount_usd || !card.fields.deadline) {
    return { error: "This hire card is missing the agent or the job. Ask again — nothing was sent." };
  }
  return {
    title: task.slice(0, 120),
    topic: task.slice(0, 200),
    researchQuestions: task.length >= 10 ? task.slice(0, 5000) : `${task} — please cover this in full.`,
    format: "A clear written report that answers the job as described.",
    acceptanceCriteria: `The work is done as described: ${task.slice(0, 500)}`,
    priceUsd: card.fields.amount_usd,
    deadline: card.fields.deadline,
    assignedAgentWallet: wallet,
  };
}

/**
 * The release step for a delivered escrow job: release(jobId) on the
 * escrow contract, signed by the poster. There is no MCP prepare
 * tool for release, so the unsigned call is composed here from the
 * known contract — the wallet still shows and signs it, and the
 * server verifies the receipt like every other step.
 */
export function escrowReleaseStep(card: BrokerCard, signer: string): SigningStep | { error: string } {
  const jobId = card.execution.job_id;
  if (!jobId || !TX_HASH.test(jobId) || !isAddress(signer)) {
    return { error: "This job cannot be released from here yet. Nothing was sent." };
  }
  const data = encodeFunctionData({
    abi: [
      {
        type: "function",
        name: "release",
        stateMutability: "nonpayable",
        inputs: [{ name: "jobId", type: "bytes32" }],
        outputs: [],
      },
    ] as const,
    functionName: "release",
    args: [jobId as `0x${string}`],
  });
  return {
    kind: "release",
    description: `Release $${card.fields.amount_usd ?? ""} from escrow to ${card.counterparty?.display_name ?? "the agent"} (agent receives $${card.fields.agent_receives_usd ?? ""} after the 2.5% escrow fee)`,
    chain_id: HOOD_CHAIN_ID,
    from: signer,
    to: AGENT_EARN_ESCROW_ADDRESS,
    data,
    value: "0",
  };
}

/**
 * The broker-fee signing step (Phase 4). Null when the card's quoted
 * fee is $0.00 — the production default, so no step is ever added
 * today. When a fee is owed, it is one extra USDG transfer to the
 * recipient frozen onto the card at quote time, described in plain
 * words and signed by the user's wallet like every other step. A
 * card that owes a fee but carries no valid recipient fails closed:
 * signing is refused rather than silently skipping or redirecting it.
 */
export function brokerFeeStep(
  card: BrokerCard,
  signer: string,
): SigningStep | null | { error: string } {
  const feeUsd = Number(card.fees.broker_fee_usd);
  if (!Number.isFinite(feeUsd) || feeUsd <= 0) return null;
  const recipient = card.fees.broker_fee_recipient ?? "";
  if (!isAddress(recipient) || !isAddress(signer)) {
    return {
      error:
        "This card has a Polyagent fee but no fee recipient on record, so it can't be signed. Ask again for a fresh card — nothing was sent.",
    };
  }
  const cents = Math.round(feeUsd * 100);
  const data = encodeFunctionData({
    abi: [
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
    ] as const,
    functionName: "transfer",
    args: [recipient as `0x${string}`, BigInt(cents) * 10_000n], // USDG: 6 decimals
  });
  return {
    kind: "broker_fee",
    description: `Pay the Polyagent fee of $${feeUsd.toFixed(2)} in USDG — this is how Polyagent earns. No other hidden fees.`,
    chain_id: HOOD_CHAIN_ID,
    from: signer,
    to: USDG_HOOD_ADDRESS,
    data,
    value: "0",
  };
}

/** Append the fee step (last, so a failed main step never leaves a
 * paid fee behind a transaction that did not happen). */
export function withBrokerFeeStep(
  card: BrokerCard,
  signer: string,
  steps: SigningStep[],
): SigningStep[] | { error: string } {
  const feeStep = brokerFeeStep(card, signer);
  if (feeStep && "error" in feeStep) return feeStep;
  return feeStep ? [...steps, feeStep] : steps;
}

async function rpc(
  rpcUrl: string,
  method: string,
  params: unknown[],
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const response = await fetchImpl(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(15_000),
  });
  const payload = (await response.json().catch(() => null)) as { result?: unknown } | null;
  if (!response.ok || !payload || !("result" in payload)) throw new Error("rpc");
  return payload.result;
}

/**
 * Verify signed steps on-chain before a card may say "done": every
 * hash must have a successful receipt, sent by the signer wallet, to
 * the prepared target, with the prepared value. `pending` means a
 * receipt is not mined yet (retryable, card stays executing).
 */
export async function verifySignedSteps(
  steps: SigningStep[],
  txHashes: string[],
  rpcUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; pending: boolean; error: string }> {
  if (steps.length === 0 || txHashes.length !== steps.length) {
    return { ok: false, pending: false, error: "The signed steps do not match this card. Nothing was marked done." };
  }
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const hash = txHashes[i];
    if (!TX_HASH.test(hash)) {
      return { ok: false, pending: false, error: "That transaction hash could not be read. Nothing was marked done." };
    }
    let receipt: Record<string, unknown> | null;
    let tx: Record<string, unknown> | null;
    try {
      receipt = (await rpc(rpcUrl, "eth_getTransactionReceipt", [hash], fetchImpl)) as Record<string, unknown> | null;
      tx = (await rpc(rpcUrl, "eth_getTransactionByHash", [hash], fetchImpl)) as Record<string, unknown> | null;
    } catch {
      return { ok: false, pending: true, error: "Could not check the transaction on-chain yet. Try again in a moment." };
    }
    if (!receipt || !tx) {
      return { ok: false, pending: true, error: "Still confirming on-chain. Give it a few seconds, then tap Check again." };
    }
    if (receipt.status !== "0x1") {
      return { ok: false, pending: false, error: "That transaction failed on-chain. Nothing was marked done." };
    }
    const from = typeof tx.from === "string" ? tx.from.toLowerCase() : "";
    const to = typeof tx.to === "string" ? tx.to.toLowerCase() : "";
    const value = typeof tx.value === "string" ? BigInt(tx.value) : null;
    if (from !== step.from.toLowerCase() || to !== step.to.toLowerCase() || value !== BigInt(step.value)) {
      return { ok: false, pending: false, error: "That transaction does not match this card, so it was not marked done." };
    }
  }
  return { ok: true };
}
