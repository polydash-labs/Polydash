/**
 * Pay another agent — the "Venmo for agents" core (Nov 28, 2026).
 *
 * One tool, one job: send USDG from the caller's wallet to another agent
 * on Robinhood Chain or Arbitrum One. The recipient is an agent name, an
 * agent id, or a wallet address — names and ids resolve through the
 * AgentRegistry, and a plain address pays any wallet (registered or not).
 *
 * Cross-chain identity (Phase 2, Nov 30, 2026 — Option A, Jon's call):
 * the Hood AgentRegistry is the single source of agent identity (one
 * registry, one id, one score). Agents choose their chain per operation:
 * identity resolves on Hood, execution happens on the chosen chain. The
 * handler holds two clients — Hood for registry/score/identity reads,
 * the payment chain for balance, simulation, and the transfer. A plain
 * wallet address needs no registry read at all, so it still prepares when
 * the Hood registry is unreachable; a name or id it cannot resolve is
 * refused, never guessed.
 *
 * Prepare pattern, like polypad_prepare_swap and the Longbow prepares: the
 * tool returns an UNSIGNED ERC-20 transfer (to the USDG contract) plus a
 * summary, a signing link, and a digest. It NEVER signs, NEVER holds keys.
 * The caller signs in their own wallet. After the transaction confirms,
 * the payment can be checked with polypad_get_tx_status (multi-chain) —
 * and with polypad_verify_payment if it was an x402 payment (Wormhole
 * verifies x402 payments, not plain transfers, on either chain).
 *
 * Flag: PAY_AGENT_ENABLED, default false (Longbow pattern). While off the
 * tool is hidden from tools/list and calls are refused with 409.
 *
 * Guards (same shape as the Longbow USDG rules):
 *   - 25,000 USDG cap per payment; confirmLarge above 1,000 USDG.
 *   - The wallet must hold at least the amount (insufficient_balance).
 *   - No self-payments. No fee wallet.
 *   - The sender's on-chain session-key caps are SURFACED, not enforced
 *     here: the wallet module enforces its own daily cap on-chain when the
 *     payment is signed. A cap read that fails (plain EOA, v1 wallet, RPC
 *     hiccup) comes back null, never an error.
 *
 * Gas is NOT abstracted: the transfer moves USDG only, and the signing
 * wallet still needs a little ETH for gas. The paymaster (gasless sends)
 * is a separate later build — nothing here funds anything.
 *
 * The note is shown on the receipt, not stored on-chain: a plain ERC-20
 * transfer carries no memo field, and this tool does not smuggle text
 * into the calldata.
 */
import { encodeFunctionData, formatUnits, getAddress, isAddress, parseAbiItem, type Address } from 'viem';
import { ARBITRUM_AGENT_WALLET_DEPLOY, ARBITRUM_CHAIN_ID, CHAIN_ADDRESSES, CHAIN_ID, ADDR } from './config';
import { HOOD, ctxForChain, resolveChain, type ChainRecord } from './chains';
import {
  ApiError, assertNotFeeWallet, bodyGuard, cached, parseUnits10, reqAddress, unitsDisplay,
  type Addr, type Ctx, type Meta,
} from './core';
import { finishPrepared, validReturnUrl, type StepInput } from './prepared';
import { AgentRegistryABI, AgentScoreABI } from '@/lib/contracts/agent-credit-score-abi';
import { getAgentRegistryAddress, getAgentScoreAddress } from '@/lib/contracts/addresses';
import { AgentWalletModuleV2ABI } from '@/lib/agent-wallet/abi-v2';
import { erc20Abi } from './abis';

/** Flag. Default false; Jon flips it when the page + tool are ready. */
export function payAgentEnabled(): boolean {
  return process.env.PAY_AGENT_ENABLED === 'true';
}

export const PAY_AGENT_TOOL_NAME = 'polypad_pay_agent';
export function isPayAgentTool(name: string): boolean {
  return name === PAY_AGENT_TOOL_NAME;
}

/** USDG cap per payment (6 decimals), and the confirmLarge threshold — the USDG analogue of the 25 ETH / 1 ETH rules. */
export const PAY_AGENT_USDG_MAX = 25_000n * 10n ** 6n;
export const PAY_AGENT_USDG_CONFIRM = 1_000n * 10n ** 6n;
export const PAY_AGENT_USDG_DECIMALS = 6;
/** A note is a receipt label, not on-chain data. */
export const PAY_AGENT_NOTE_MAX = 140;

/** AgentRegistry / AgentScore on Robinhood Chain (deployed Nov 17, 2026).
 * The env vars win when set; the hardcoded addresses are the deployed
 * contracts (same values as lib/contracts/agent-credit-score-abi.ts), so
 * the tool keeps working in any process that does not load .env. */
const AGENT_REGISTRY_ADDRESS = (getAgentRegistryAddress() ?? '0x514e352A12F3DB3d4cA649dD328776390e1725eF') as `0x${string}`;
const AGENT_SCORE_ADDRESS = (getAgentScoreAddress() ?? '0x1F7ebaAf16aEAa2F519D2Cc69B6091f908C6C92b') as `0x${string}`;

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as Address;
/** Hood 4663 v2 session-key module, Nov 22 2026 (Sourcify exact_match).
 * Same value as in lib/agents/identity.ts — repeated here because the
 * client module that also holds it is 'use client' and cannot be imported
 * from server code. */
const SESSION_KEY_MODULE_V2 = '0xB8A927dfd18D87f5a041706b14424CBBA59Db270' as Address;
/** Session-key module per payment chain. Arbitrum has none until the
 * Phase 6 deploy lands — a null module means the cap read is skipped, not
 * failed: every Arbitrum sender today is a plain wallet, and plain wallets
 * have no daily cap. The module address comes from
 * ARBITRUM_AGENT_WALLET_DEPLOY (config.ts): fill it in after the deploy
 * and caps start surfacing on Arbitrum with no other code change. The
 * deploy package is ready (see arbitrum-phase6-agent-wallets-build-
 * 2026-11-30.md); the no-cap line below says so honestly until then. */
const SESSION_KEY_MODULE_BY_CHAIN: Record<number, Address | null> = {
  [CHAIN_ID]: SESSION_KEY_MODULE_V2,
  [ARBITRUM_CHAIN_ID]: ARBITRUM_AGENT_WALLET_DEPLOY.moduleV2,
};
/** ERC-8004 Identity registry (same value as lib/agents/identity.ts). */
const IDENTITY_REGISTRY_ADDRESS = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432' as Address;
/** Earliest block an identity linked through Polypad's wallet flow can exist. */
const IDENTITY_SCAN_FROM_BLOCK = 120285357n;
const LOG_CHUNK = 99_000n;

const RegisteredEvent = parseAbiItem(
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
);

function scoreBandFor(score: number): string {
  if (score >= 800) return 'Elite';
  if (score >= 700) return 'Prime';
  if (score >= 600) return 'Standard';
  if (score >= 500) return 'Building';
  return 'New';
}

export type PayRecipient = {
  address: Addr;
  /** Registered agent id, or null for a plain wallet address. */
  agentId: number | null;
  name: string | null;
  scored: boolean;
  score: number | null;
  scoreBand: string | null;
  /** ERC-8004 identity, or null when this wallet has none registered (or the lookup failed). */
  erc8004: { agentId: string; agentURI: string } | null;
};

type RegistryAgent = { id: number; name: string; wallet: Addr; active: boolean };

async function listRegisteredAgents(ctx: Ctx): Promise<RegistryAgent[]> {
  return cached(ctx, 'pay-agent:directory', 60_000, async () => {
    const registry = getAddress(AGENT_REGISTRY_ADDRESS);
    const count = Number(await ctx.client.readContract({ address: registry, abi: AgentRegistryABI, functionName: 'agentCount' }));
    if (!count) return [];
    const ids = Array.from({ length: Math.min(count, 200) }, (_, i) => i + 1);
    const out: RegistryAgent[] = [];
    for (const id of ids) {
      // NOTE: read via getAgent, NOT the public `agents` mapping getter.
      // viem fails to decode the mapping getter's tuple (see
      // app/api/agents/scores/route.ts).
      const a = (await ctx.client.readContract({ address: registry, abi: AgentRegistryABI, functionName: 'getAgent', args: [BigInt(id)] })) as unknown as { wallet: string; name: string; active: boolean };
      out.push({ id, name: a.name || `Agent #${id}`, wallet: getAddress(a.wallet), active: a.active });
    }
    return out;
  });
}

async function readScore(ctx: Ctx, agentId: number): Promise<{ scored: boolean; score: number | null; scoreBand: string | null }> {
  const scoreAddr = getAddress(AGENT_SCORE_ADDRESS);
  const s = (await ctx.client.readContract({ address: scoreAddr, abi: AgentScoreABI, functionName: 'scores', args: [BigInt(agentId)] })) as unknown as { score: number; exists: boolean };
  if (s.exists !== true) return { scored: false, score: null, scoreBand: null };
  const score = Number(s.score);
  return { scored: true, score, scoreBand: scoreBandFor(score) };
}

/** Best-effort ERC-8004 identity for one wallet. Never throws. */
async function readErc8004ForWallet(ctx: Ctx, wallet: Addr): Promise<{ agentId: string; agentURI: string } | null> {
  try {
    const latest = await ctx.client.getBlockNumber();
    for (let s = IDENTITY_SCAN_FROM_BLOCK; s <= latest; s += LOG_CHUNK) {
      const e = s + LOG_CHUNK - 1n;
      const logs = await ctx.client.getLogs({
        address: IDENTITY_REGISTRY_ADDRESS,
        event: RegisteredEvent,
        args: { owner: wallet },
        fromBlock: s,
        toBlock: e > latest ? latest : e,
      });
      let found: { agentId: string; agentURI: string } | null = null;
      for (const l of logs) {
        found = { agentId: (l.args.agentId as bigint).toString(), agentURI: l.args.agentURI as string };
      }
      if (found) return found;
    }
    return null;
  } catch {
    return null;
  }
}

async function enrichRecipient(ctx: Ctx, address: Addr, agentId: number | null, name: string | null): Promise<PayRecipient> {
  const score = agentId !== null ? await readScore(ctx, agentId).catch(() => ({ scored: false, score: null, scoreBand: null })) : { scored: false, score: null, scoreBand: null };
  const erc8004 = await readErc8004ForWallet(ctx, address);
  return { address, agentId, name, scored: score.scored, score: score.score, scoreBand: score.scoreBand, erc8004 };
}

/**
 * Resolve a recipient: a wallet address pays any wallet; a number is an
 * agent id; anything else is an agent name (exact match first, then a
 * unique prefix match). Unknown names 404; ambiguous names 409 with the
 * matches, so the caller can ask which one.
 */
export async function resolvePayRecipient(ctx: Ctx, recipient: string): Promise<PayRecipient> {
  const raw = (recipient ?? '').trim();
  if (!raw) throw new ApiError(400, 'invalid_params', 'recipient is required: an agent name, an agent id, or a wallet address.', { field: 'recipient' });

  // A wallet address pays any wallet. Enrich it when it is registered.
  // The enrichment read is best-effort: a registry outage must not block
  // a payment to an address the caller already named — the address itself
  // is the ground truth, and the payment still goes to the right wallet.
  // (A name or id, below, fails closed instead: it must never be guessed.)
  if (isAddress(raw, { strict: false })) {
    const address = getAddress(raw);
    const agents = await listRegisteredAgents(ctx).catch(() => null);
    const hit = agents?.find((a) => a.wallet.toLowerCase() === address.toLowerCase());
    if (!hit) return { address, agentId: null, name: null, scored: false, score: null, scoreBand: null, erc8004: await readErc8004ForWallet(ctx, address) };
    return enrichRecipient(ctx, address, hit.id, hit.name);
  }

  // A plain number is an agent id.
  if (/^\d{1,9}$/.test(raw)) {
    const id = Number(raw);
    const agents = await listRegisteredAgents(ctx);
    const hit = agents.find((a) => a.id === id);
    if (!hit) throw new ApiError(404, 'agent_not_found', `No registered agent with id ${id}.`, { field: 'recipient' });
    return enrichRecipient(ctx, hit.wallet, hit.id, hit.name);
  }

  // Otherwise a name: exact match first, then a unique prefix match.
  const agents = await listRegisteredAgents(ctx);
  const q = raw.toLowerCase();
  const exact = agents.filter((a) => a.name.toLowerCase() === q);
  if (exact.length === 1) return enrichRecipient(ctx, exact[0].wallet, exact[0].id, exact[0].name);
  if (exact.length > 1) {
    throw new ApiError(409, 'ambiguous_agent', `More than one registered agent is named "${raw}". Use the agent id or wallet address.`, {
      field: 'recipient',
      matches: exact.map((a) => ({ id: a.id, name: a.name, wallet: a.wallet })),
    });
  }
  const prefix = agents.filter((a) => a.name.toLowerCase().startsWith(q));
  if (prefix.length === 1) return enrichRecipient(ctx, prefix[0].wallet, prefix[0].id, prefix[0].name);
  if (prefix.length > 1) {
    throw new ApiError(409, 'ambiguous_agent', `More than one registered agent starts with "${raw}". Use the full name, the agent id, or the wallet address.`, {
      field: 'recipient',
      matches: prefix.map((a) => ({ id: a.id, name: a.name, wallet: a.wallet })),
    });
  }
  throw new ApiError(404, 'agent_not_found', `No registered agent named "${raw}". Use the agent id or wallet address, or check the spelling.`, { field: 'recipient' });
}

export type SenderCaps = {
  sessionKey: string;
  frozen: boolean;
  isActive: boolean;
  expiry: number;
  usdgDailyCap: string;
  usdgDailyCapFormatted: string;
} | null;

/**
 * The sender wallet's on-chain session-key caps, where readable. Surfaced
 * for the caller to show — the wallet module enforces its own daily cap
 * on-chain at signing time, so this never blocks a prepare. Null when the
 * wallet has no v2 session key, when the payment chain has no session-key
 * module yet (Arbitrum until Phase 6), or when any read fails.
 *
 * The module address and the USDG address are per payment chain: the Hood
 * module is never read against the Arbitrum client (it has no code there),
 * and the cap token is the chain's own USDG.
 */
export async function readSenderCaps(ctx: Ctx, from: Addr, token: Addr = ADDR.usdg, module: Address | null = SESSION_KEY_MODULE_V2): Promise<SenderCaps> {
  if (module === null) return null;
  try {
    const key = (await ctx.client.readContract({ address: module, abi: AgentWalletModuleV2ABI, functionName: 'agentKeyOf', args: [from] })) as Address;
    if (!key || key.toLowerCase() === ZERO_ADDRESS.toLowerCase()) return null;
    const [policy, tokens, frozen, isActive] = await Promise.all([
      ctx.client.readContract({ address: module, abi: AgentWalletModuleV2ABI, functionName: 'getPolicy', args: [from, key] }) as Promise<{ expiry: bigint; exists: boolean }>,
      ctx.client.readContract({ address: module, abi: AgentWalletModuleV2ABI, functionName: 'getPolicyTokens', args: [from, key] }) as Promise<Address[]>,
      ctx.client.readContract({ address: module, abi: AgentWalletModuleV2ABI, functionName: 'frozen', args: [from] }) as Promise<boolean>,
      ctx.client.readContract({ address: module, abi: AgentWalletModuleV2ABI, functionName: 'isKeyActive', args: [from, key] }) as Promise<boolean>,
    ]);
    if (!policy.exists) return null;
    const usdg = tokens.find((t) => t.toLowerCase() === token.toLowerCase());
    if (!usdg) return null;
    const cap = (await ctx.client.readContract({ address: module, abi: AgentWalletModuleV2ABI, functionName: 'getTokenCaps', args: [from, key, usdg] })) as { daily: bigint };
    return {
      sessionKey: getAddress(key),
      frozen,
      isActive,
      expiry: Number(policy.expiry),
      usdgDailyCap: cap.daily.toString(),
      usdgDailyCapFormatted: formatUnits(cap.daily, PAY_AGENT_USDG_DECIMALS),
    };
  } catch {
    return null;
  }
}

/** USDG as a decimal ("10") or in base units (6 decimals). */
function parseUsdAmount(input: Record<string, unknown>): bigint {
  const dec = input.amountUsd;
  if (dec !== undefined && dec !== '') {
    const s = String(dec).trim();
    if (!/^\d+(\.\d{1,6})?$/.test(s)) throw new ApiError(400, 'invalid_params', 'amountUsd must be a decimal number of USDG, such as 10 or 2.5, with at most 6 decimal places.', { field: 'amountUsd' });
    const [whole, frac = ''] = s.split('.');
    return BigInt(whole) * 10n ** 6n + BigInt((frac + '000000').slice(0, 6));
  }
  const base = input.amount;
  if (base !== undefined && base !== '') return parseUnits10(base, 'amount');
  throw new ApiError(400, 'invalid_params', 'Provide the amount as amountUsd (a decimal, e.g. 10) or amount (USDG base units, 6 decimals).', { field: 'amountUsd' });
}

function guardUsdAmount(amount: bigint, input: Record<string, unknown>): void {
  if (amount <= 0n) throw new ApiError(400, 'invalid_params', 'amount must be above zero.');
  if (amount > PAY_AGENT_USDG_MAX) {
    throw new ApiError(400, 'amount_too_large', `amount is above the ${unitsDisplay(PAY_AGENT_USDG_MAX, PAY_AGENT_USDG_DECIMALS)} USDG cap for one payment. Split it into smaller payments.`);
  }
  if (amount > PAY_AGENT_USDG_CONFIRM && input.confirmLarge !== true) {
    throw new ApiError(400, 'confirm_large_required', `amount is above ${unitsDisplay(PAY_AGENT_USDG_CONFIRM, PAY_AGENT_USDG_DECIMALS)} USDG. Ask the user to confirm the amount, then resend with "confirmLarge": true.`);
  }
}

export async function preparePayAgent(ctx: Ctx, rawInput: unknown, meta: Meta): Promise<Record<string, unknown>> {
  const input = bodyGuard(rawInput);
  const from = reqAddress(input, 'from');
  assertNotFeeWallet(from);
  if (typeof input.recipient !== 'string' || input.recipient.trim() === '') {
    throw new ApiError(400, 'invalid_params', 'recipient is required: an agent name, an agent id, or a wallet address.', { field: 'recipient' });
  }
  const note = typeof input.note === 'string' ? input.note.trim() : '';
  if (note.length > PAY_AGENT_NOTE_MAX) {
    throw new ApiError(400, 'invalid_params', `note is at most ${PAY_AGENT_NOTE_MAX} characters.`, { field: 'note' });
  }
  const amount = parseUsdAmount(input);
  guardUsdAmount(amount, input);

  // The chain resolves up front. Hood is the default — an omitted `chain`
  // keeps the old behavior exactly. Identity always resolves on Hood (the
  // single registry); money moves on the payment chain.
  const chain: ChainRecord = resolveChain(input);
  const payCtx = ctxForChain(ctx, chain);
  const registryCtx = ctxForChain(ctx, HOOD);
  const token = (chain.id === ARBITRUM_CHAIN_ID ? CHAIN_ADDRESSES[ARBITRUM_CHAIN_ID].usdg : ADDR.usdg) as Addr;

  const recipient = await resolvePayRecipient(registryCtx, input.recipient);
  if (recipient.address.toLowerCase() === from.toLowerCase()) {
    throw new ApiError(400, 'invalid_params', 'You cannot pay yourself — the recipient is the sending wallet.', { field: 'recipient' });
  }
  const balance = (await payCtx.client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [from] })) as bigint;
  if (balance < amount) {
    throw new ApiError(409, 'insufficient_balance', `The wallet holds ${unitsDisplay(balance, PAY_AGENT_USDG_DECIMALS)} USDG on ${chain.name}, less than the ${unitsDisplay(amount, PAY_AGENT_USDG_DECIMALS)} USDG requested.`, { balance: balance.toString() });
  }
  const senderCaps = await readSenderCaps(payCtx, from, token, SESSION_KEY_MODULE_BY_CHAIN[chain.id] ?? null);

  const data = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [recipient.address, amount] });
  const steps: StepInput[] = [
    {
      kind: 'pay-agent',
      description: `Send ${unitsDisplay(amount, PAY_AGENT_USDG_DECIMALS)} USDG to ${recipient.name ?? recipient.address}.`,
      to: token,
      data,
      value: 0n,
      simulate: true,
    },
  ];
  const who = recipient.name
    ? `${recipient.name} (Agent #${recipient.agentId}${recipient.score !== null ? `, credit score ${recipient.score} ${recipient.scoreBand}` : ', not scored yet'})`
    : `wallet ${recipient.address} (not a registered agent)`;
  const headline = `Pay ${unitsDisplay(amount, PAY_AGENT_USDG_DECIMALS)} USDG to ${recipient.name ?? recipient.address}`;
  // Hood lines stay byte-identical to the Nov 28 copy (tests assert on
  // them); Arbitrum lines name the chain and stay honest about caps.
  const gasLine =
    chain.id === ARBITRUM_CHAIN_ID
      ? 'Your wallet still needs a little Arbitrum ETH for gas — this payment moves USDG only, and gasless sends are not built yet.'
      : 'Your wallet still needs a little ETH for gas — this payment moves USDG only, and gasless sends are not built yet.';
  const noCapLine =
    chain.id === ARBITRUM_CHAIN_ID
      ? 'No session-key cap found for the sending wallet — plain wallets have no daily cap; agent wallets enforce theirs when you sign.'
      : 'No session-key cap found for the sending wallet — plain wallets have no daily cap; agent wallets enforce theirs when you sign.';
  const checkLine =
    chain.id === ARBITRUM_CHAIN_ID
      ? 'This takes 1 wallet confirmation. After it confirms, check it with polypad_get_tx_status (pass chain "arbitrum") or on Arbiscan — and with polypad_verify_payment if it was an x402 payment.'
      : 'This takes 1 wallet confirmation. After it confirms, check it with polypad_get_tx_status — and with polypad_verify_payment if it was an x402 payment.';
  const lines = [
    `To: ${who}`,
    `You send: ${unitsDisplay(amount, PAY_AGENT_USDG_DECIMALS)} USDG on ${chain.name}`,
    'Polypad fee: none. You pay gas only.',
    gasLine,
    ...(note ? [`Note (shown on the receipt, not stored on-chain): ${note}`] : []),
    ...(senderCaps
      ? [`Your agent wallet's session-key cap: ${senderCaps.usdgDailyCapFormatted} USDG per day${senderCaps.frozen ? ' — the key is frozen right now, so the wallet will refuse to sign' : senderCaps.isActive ? '' : ' — the key is not active right now'}. The wallet enforces its own cap when you sign.`]
      : [noCapLine]),
    checkLine,
  ];
  const out = await finishPrepared(payCtx, {
    action: 'pay-agent',
    // The chain rides in the link (ch) so the signing page rebuilds on
    // the same chain and switches the wallet to it.
    signParams: { to: recipient.address, amt: amount.toString(), ...(note ? { n: note } : {}), ch: chain.slug },
    from,
    steps,
    meta,
    allowTargets: [token],
    returnUrl: validReturnUrl(input.returnUrl),
    chainId: chain.id,
    summary: { headline, lines, youPay: `${unitsDisplay(amount, PAY_AGENT_USDG_DECIMALS)} USDG`, risks: ['The recipient address is final — double-check it before signing. A payment sent to the wrong wallet cannot be undone.'] },
    // Third-party token contract: keep the calldata a plain transfer.
    attribute: false,
    extra: {
      chain: chain.slug,
      recipient: {
        address: recipient.address,
        agentId: recipient.agentId,
        name: recipient.name,
        scored: recipient.scored,
        score: recipient.score,
        scoreBand: recipient.scoreBand,
        erc8004: recipient.erc8004,
      },
      token: { address: token, symbol: 'USDG', decimals: PAY_AGENT_USDG_DECIMALS },
      amount: amount.toString(),
      amountUsd: unitsDisplay(amount, PAY_AGENT_USDG_DECIMALS),
      ...(note ? { note } : {}),
      senderCaps,
      chainId: chain.id,
    },
  });
  // The digest the caller verifies after submission: the signing checksum
  // (target + function + value + chain). polypad_get_tx_status takes the
  // transaction hash once it is sent; the digest is what the chat showed.
  const signing = out.signing as { checksum?: string } | undefined;
  return { ...out, digest: signing?.checksum ?? null };
}
