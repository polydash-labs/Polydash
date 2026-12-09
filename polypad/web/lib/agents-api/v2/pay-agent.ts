/**
 * Pay another agent — the "Venmo for agents" core (Nov 28, 2026).
 *
 * One tool, one job: send a token from the caller's wallet to another
 * agent on Robinhood Chain or Arbitrum One. The recipient is an agent
 * name, an agent id, or a wallet address — names and ids resolve through
 * the AgentRegistry, and a plain address pays any wallet (registered or
 * not).
 *
 * Build #2 (Dec 2, 2026) — any-token pay: the tool is no longer USDG-only.
 * The payable tokens are the per-chain allowlist in PAY_TOKENS (Hood:
 * USDG + POLYDASH; Arbitrum: USDG only — POLYDASH has no bridge and no
 * Arbitrum pool, Jon's call). A token is accepted by symbol or by
 * contract address, and only when it is in the allowlist for the payment
 * chain — an arbitrary address is never accepted.
 *
 * Per-token-cap rule (build #1 audit, Dec 2): a token with no cap set on
 * the sender's session key is NOT delta-tracked by the module, so an
 * agent wallet may only pay in a token its key has a per-token cap for.
 * The handler enforces this at prepare time and fails closed: a sender
 * with a session key and no cap for the requested token is refused with
 * token_not_capped (the owner sets the cap with setTokenCaps first), and
 * an amount above the day's remaining cap is refused with
 * amount_exceeds_daily_cap. The module still enforces its own cap
 * on-chain when the payment is signed — the prepare-time check is the
 * fail-fast, not the enforcement. A plain wallet (no session key) has no
 * cap to enforce: the human signs in their own wallet.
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
 * tool returns an UNSIGNED ERC-20 transfer (to the token contract) plus a
 * summary, a signing link, and a digest. It NEVER signs, NEVER holds keys.
 * The caller signs in their own wallet. After the transaction confirms,
 * the payment can be checked with polypad_get_tx_status (multi-chain) —
 * and with polypad_verify_payment if it was an x402 payment (Wormhole
 * verifies x402 payments, not plain transfers, on either chain).
 *
 * Flag: PAY_AGENT_ENABLED, default false (Longbow pattern). While off the
 * tool is hidden from tools/list and calls are refused with 409.
 *
 * Guards (same shape as the Longbow USDG rules, now per token):
 *   - Per-payment cap + confirmLarge threshold per token (USDG 25,000 /
 *     1,000; POLYDASH 1,000,000 / 100,000 — the POLYDASH max matches the
 *     pilot's daily cap, so one payment can be at most a full day's cap).
 *   - The wallet must hold at least the amount (insufficient_balance).
 *   - No self-payments. No fee wallet.
 *   - The sender's on-chain session-key caps are SURFACED and, for agent
 *     wallets, ENFORCED at prepare time (token_not_capped /
 *     amount_exceeds_daily_cap — see the per-token-cap rule above). A cap
 *     read that fails (plain EOA, v1 wallet, RPC hiccup) comes back null,
 *     never an error — but a key that exists with no cap for the token is
 *     a refusal, not a null: the audit's untracked-token door must fail
 *     closed, never silently.
 *   - The recipient's credit score and the sender's credit score (when
 *     the sender is a registered agent) ride in the response and the
 *     summary, next to the amount, before confirmation — the score is
 *     read on-chain from AgentScore at prepare time.
 *
 * Gas is NOT abstracted: the transfer moves the token only, and the
 * signing wallet still needs a little ETH for gas. The paymaster (gasless
 * sends) is a separate later build — nothing here funds anything.
 *
 * The note is shown on the receipt, not stored on-chain: a plain ERC-20
 * transfer carries no memo field, and this tool does not smuggle text
 * into the calldata.
 */
import { encodeFunctionData, formatUnits, getAddress, isAddress, parseAbiItem, type Address } from 'viem';
import { ARBITRUM_AGENT_WALLET_DEPLOY, ARBITRUM_CHAIN_ID, CHAIN_ID } from './config';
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
import { getTokenUsdPrice } from './dexscreener';
import {
  PAY_TOKENS, PAY_AGENT_USDG_CONFIRM, PAY_AGENT_USDG_DECIMALS, PAY_AGENT_USDG_MAX,
  PAY_AGENT_USD_MAX_PER_PAYMENT, PAY_AGENT_USD_CONFIRM_LARGE,
  type PayTokenDef,
} from '@/lib/agents/pay-tokens';

export { PAY_AGENT_USDG_CONFIRM, PAY_AGENT_USDG_DECIMALS, PAY_AGENT_USDG_MAX };
export { PAY_AGENT_USD_MAX_PER_PAYMENT, PAY_AGENT_USD_CONFIRM_LARGE };
export { PAY_TOKENS };

/** Flag. Default false; Jon flips it when the page + tool are ready. */
export function payAgentEnabled(): boolean {
  return process.env.PAY_AGENT_ENABLED === 'true';
}

export const PAY_AGENT_TOOL_NAME = 'polypad_pay_agent';
export function isPayAgentTool(name: string): boolean {
  return name === PAY_AGENT_TOOL_NAME;
}

/** A note is a receipt label, not on-chain data. */
export const PAY_AGENT_NOTE_MAX = 140;

/**
 * A payable token — one row of the shared allowlist
 * (lib/agents/pay-tokens.ts): USDG + POLYDASH with static caps, plus the
 * fund-allowlist tokens with USD-denominated caps resolved live at
 * prepare time. The table itself lives in the shared module so the pay
 * page and the signing-link parser read the same rows the tool enforces.
 */
export type PayToken = PayTokenDef;

/**
 * Resolve the payment token: `token` is a symbol ("USDG", "POLYDASH",
 * case-insensitive) or a contract address on the allowlist. Omitted
 * means USDG — the Nov 28 behavior, unchanged. Anything else is
 * refused with token_not_supported and the supported list for the chain,
 * never guessed and never passed through.
 */
export function resolvePayToken(chainId: number, input: Record<string, unknown>): PayToken {
  const list = PAY_TOKENS[chainId] ?? [];
  if (list.length === 0) {
    throw new ApiError(400, 'token_not_supported', 'No pay tokens are configured for this chain.', { field: 'token' });
  }
  const raw = typeof input.token === 'string' ? input.token.trim() : '';
  if (!raw) return list[0];
  const bySymbol = list.find((t) => t.symbol.toLowerCase() === raw.toLowerCase());
  if (bySymbol) return bySymbol;
  if (isAddress(raw, { strict: false })) {
    const addr = getAddress(raw);
    const byAddress = list.find((t) => t.address.toLowerCase() === addr.toLowerCase());
    if (byAddress) return byAddress;
  }
  throw new ApiError(
    400,
    'token_not_supported',
    `"${raw}" is not a payable token on this chain. Payable here: ${list.map((t) => t.symbol).join(', ')}. Pay another token by its contract address only when it is on the allowlist.`,
    { field: 'token', supported: list.map((t) => ({ symbol: t.symbol, address: t.address })) },
  );
}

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

/**
 * Enrich a resolved recipient with its live on-chain credit score.
 * The score read is FAIL-CLOSED for a registered agent: when the
 * recipient is a registered agent (agentId !== null) and the AgentScore
 * read fails, the payment is refused with score_unavailable instead of
 * proceeding with no score — the score shown before sending must be the
 * live on-chain value, never a silent gap. A registered agent that has
 * simply never been scored (exists: false) is different: that is an
 * honest "not scored yet", and the payment still prepares with the
 * score shown as missing. A plain wallet (agentId null) has no score
 * at all, and pays as before.
 */
async function enrichRecipient(ctx: Ctx, address: Addr, agentId: number | null, name: string | null): Promise<PayRecipient> {
  let score = { scored: false, score: null as number | null, scoreBand: null as string | null };
  if (agentId !== null) {
    try {
      score = await readScore(ctx, agentId);
    } catch {
      throw new ApiError(
        503,
        'score_unavailable',
        `The credit score for Agent #${agentId} could not be read from the chain right now, so this payment is blocked until the score can be read. Try again shortly.`,
        { field: 'recipient' },
      );
    }
  }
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
  /** The token these caps are for. */
  token: Addr;
  tokenSymbol: string;
  /** False when the key has no cap for the token — the token is NOT
   * delta-tracked by the module (build #1 audit). A false here is a
   * refusal at prepare time (token_not_capped), never a silent null. */
  tokenTracked: boolean;
  tokenDailyCap: string;
  tokenDailyCapFormatted: string;
  /** Spent today so far, in base units (0 when the stored day is not today). */
  dailySpent: string;
  dailySpentFormatted: string;
  dailyRemaining: string;
  dailyRemainingFormatted: string;
  /** Back-compat aliases: identical to tokenDailyCap* when the token is USDG. */
  usdgDailyCap: string;
  usdgDailyCapFormatted: string;
} | null;

/**
 * The sender wallet's on-chain session-key caps for one token, where
 * readable. Surfaced for the caller to show — and, for agent wallets,
 * enforced at prepare time by the caller (see enforceTokenCap below):
 * the wallet module enforces its own daily cap on-chain at signing
 * time, so this never blocks a prepare by itself. Null when the wallet
 * has no v2 session key, when the payment chain has no session-key
 * module yet, or when any read fails. NOT null when a key exists but
 * the token has no cap: that comes back with tokenTracked false, so the
 * caller can refuse it instead of mistaking it for "no key".
 *
 * The module address and the token are per payment chain: the Hood
 * module is never read against the Arbitrum client (it has no code
 * there). getSpent reports the stored day, so spent counts only when
 * the stored day is today (UTC) — the module's day is
 * block.timestamp / 1 days.
 */
export async function readSenderCaps(ctx: Ctx, from: Addr, token: PayToken, module: Address | null = SESSION_KEY_MODULE_V2): Promise<SenderCaps> {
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
    const tracked = tokens.some((t) => t.toLowerCase() === token.address.toLowerCase());
    if (!tracked) {
      return {
        sessionKey: getAddress(key),
        frozen,
        isActive,
        expiry: Number(policy.expiry),
        token: token.address,
        tokenSymbol: token.symbol,
        tokenTracked: false,
        tokenDailyCap: '0',
        tokenDailyCapFormatted: '0',
        dailySpent: '0',
        dailySpentFormatted: '0',
        dailyRemaining: '0',
        dailyRemainingFormatted: '0',
        usdgDailyCap: '0',
        usdgDailyCapFormatted: '0',
      };
    }
    const [cap, spent] = await Promise.all([
      ctx.client.readContract({ address: module, abi: AgentWalletModuleV2ABI, functionName: 'getTokenCaps', args: [from, key, token.address] }) as Promise<{ daily: bigint }>,
      // getSpent returns two bare uint256s (dailySpent, day) — viem types
      // it as a tuple, so read by index, not by name.
      ctx.client.readContract({ address: module, abi: AgentWalletModuleV2ABI, functionName: 'getSpent', args: [from, key, token.address] }) as Promise<readonly [bigint, bigint]>,
    ]);
    const today = BigInt(Math.floor(Date.now() / 1000 / 86400));
    const dailySpent = spent[1] === today ? spent[0] : 0n;
    const dailyRemaining = cap.daily > dailySpent ? cap.daily - dailySpent : 0n;
    const formatted = formatUnits(cap.daily, token.decimals);
    return {
      sessionKey: getAddress(key),
      frozen,
      isActive,
      expiry: Number(policy.expiry),
      token: token.address,
      tokenSymbol: token.symbol,
      tokenTracked: true,
      tokenDailyCap: cap.daily.toString(),
      tokenDailyCapFormatted: formatted,
      dailySpent: dailySpent.toString(),
      dailySpentFormatted: formatUnits(dailySpent, token.decimals),
      dailyRemaining: dailyRemaining.toString(),
      dailyRemainingFormatted: formatUnits(dailyRemaining, token.decimals),
      usdgDailyCap: token.symbol === 'USDG' ? cap.daily.toString() : '0',
      usdgDailyCapFormatted: token.symbol === 'USDG' ? formatted : '0',
    };
  } catch {
    return null;
  }
}

/**
 * Fail-closed enforcement of the build #1 audit's per-token-cap rule.
 * A sender WITH a session key may only pay in a token its key has a cap
 * for (tokenTracked), and only up to the day's remaining cap. A sender
 * with NO key (plain wallet — caps is null) is not governed by the
 * module at all: the human signs in their own wallet, so there is
 * nothing to enforce here. The module re-enforces both rules on-chain
 * when the payment is signed; this is the fail-fast at prepare time.
 */
export function enforceTokenCap(caps: SenderCaps, amount: bigint, token: PayToken): void {
  if (caps === null) return;
  if (!caps.tokenTracked) {
    throw new ApiError(
      409,
      'token_not_capped',
      `This wallet's session key has no daily cap set for ${token.symbol} yet, so the wallet will refuse to sign a ${token.symbol} payment. The wallet owner needs to set a per-token cap first (setTokenCaps on the session-key module) before this agent can pay in ${token.symbol}.`,
      { field: 'token', token: token.symbol },
    );
  }
  const remaining = BigInt(caps.dailyRemaining);
  if (amount > remaining) {
    throw new ApiError(
      409,
      'amount_exceeds_daily_cap',
      `amount is above the ${unitsDisplay(remaining, token.decimals)} ${token.symbol} left of today's ${unitsDisplay(BigInt(caps.tokenDailyCap), token.decimals)} ${token.symbol} daily cap for this wallet's session key. Send a smaller amount, or wait until tomorrow's cap resets.`,
      { field: 'amount', dailyRemaining: caps.dailyRemaining },
    );
  }
}

/** A decimal string in token units ("10" USDG, "50000" POLYDASH), at most `decimals` places. */
function parseDecimalAmount(raw: unknown, decimals: number, field: string, tokenSymbol: string): bigint {
  const s = String(raw).trim();
  if (!new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`).test(s)) {
    throw new ApiError(400, 'invalid_params', `${field} must be a decimal number of ${tokenSymbol}, such as 10 or 2.5, with at most ${decimals} decimal places.`, { field });
  }
  const [whole, frac = ''] = s.split('.');
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt((frac + '0'.repeat(decimals)).slice(0, decimals));
}

/**
 * Amount in base units, from whichever form the caller used:
 * amountToken (a decimal in the payment token's units — the form for any
 * token), amountUsd (a decimal in USDG — USDG only), or amount (base
 * units — any token). Omitted token defaults to USDG, so the old
 * amountUsd / amount calls keep working exactly.
 */
function parseTokenAmount(input: Record<string, unknown>, token: PayToken): bigint {
  const dec = input.amountToken;
  if (dec !== undefined && dec !== '') return parseDecimalAmount(dec, token.decimals, 'amountToken', token.symbol);
  const usd = input.amountUsd;
  if (usd !== undefined && usd !== '') {
    if (token.symbol !== 'USDG') {
      throw new ApiError(400, 'invalid_params', `amountUsd is USDG only — for ${token.symbol} send amountToken (a decimal in ${token.symbol}, e.g. ${token.symbol === 'POLYDASH' ? '50000' : '100'}) or amount (${token.symbol} base units, ${token.decimals} decimals).`, { field: 'amountUsd' });
    }
    return parseDecimalAmount(usd, 6, 'amountUsd', 'USDG');
  }
  const base = input.amount;
  if (base !== undefined && base !== '') return parseUnits10(base, 'amount');
  throw new ApiError(400, 'invalid_params', `Provide the amount as amountToken (a decimal in ${token.symbol}, e.g. ${token.symbol === 'USDG' ? '10' : '50000'}) or amount (${token.symbol} base units, ${token.decimals} decimals).`, { field: 'amountToken' });
}

export type ResolvedTokenCaps = {
  /** Per-payment cap, in base units. */
  maxPerPayment: bigint;
  /** ConfirmLarge threshold, in base units. */
  confirmLarge: bigint;
  /** The live USD price the USD caps were resolved at (null for static-cap tokens). */
  priceUsd: number | null;
};

/**
 * A USD amount converted to token base units at a live price, in exact
 * integer math: the price is scaled to 1e12 (a price below $1e-12 rounds
 * to zero and is treated as no price). Doubles never carry the base-unit
 * value — a $25,000 cap at a $1e-6 price is 2.5e28 base units, far past
 * double precision, so the division runs on bigints throughout.
 */
export function usdCapToBase(usd: number, priceUsd: number, decimals: number): bigint {
  const scaled = BigInt(Math.round(priceUsd * 1e12));
  if (scaled <= 0n) throw new ApiError(503, 'price_unavailable', 'The token price is too small to price reliably right now. Try again shortly.');
  return (BigInt(Math.round(usd)) * 10n ** BigInt(decimals) * 1_000_000_000_000n) / scaled;
}

/**
 * Resolve a token's per-payment cap + confirmLarge threshold to base
 * units. Static-cap tokens (USDG, POLYDASH) keep their fixed caps.
 * USD-capped tokens (the fund tokens) resolve $25,000 / $1,000 at the
 * token's LIVE DexScreener price, read here at prepare time — and fail
 * closed when no price can be read: a token whose price is unavailable
 * is not payable, never guessed. The price is returned alongside so the
 * caller can show the USD value of the payment.
 */
export async function resolveTokenCaps(ctx: Ctx, token: PayToken): Promise<ResolvedTokenCaps> {
  if (token.maxPerPayment !== undefined && token.confirmLarge !== undefined) {
    return { maxPerPayment: token.maxPerPayment, confirmLarge: token.confirmLarge, priceUsd: null };
  }
  const priceUsd = await getTokenUsdPrice(ctx, token.address);
  if (priceUsd === null || !(priceUsd > 0)) {
    throw new ApiError(
      503,
      'price_unavailable',
      `No live price is available for ${token.symbol} right now, so the $${PAY_AGENT_USD_MAX_PER_PAYMENT.toLocaleString()} per-payment cap cannot be checked. The payment is refused until the price can be read again — try again shortly.`,
      { field: 'token', token: token.symbol },
    );
  }
  return {
    maxPerPayment: usdCapToBase(PAY_AGENT_USD_MAX_PER_PAYMENT, priceUsd, token.decimals),
    confirmLarge: usdCapToBase(PAY_AGENT_USD_CONFIRM_LARGE, priceUsd, token.decimals),
    priceUsd,
  };
}

function guardTokenAmount(amount: bigint, token: PayToken, caps: ResolvedTokenCaps, input: Record<string, unknown>): void {
  if (amount <= 0n) throw new ApiError(400, 'invalid_params', 'amount must be above zero.');
  if (amount > caps.maxPerPayment) {
    const capText = caps.priceUsd !== null
      ? `$${PAY_AGENT_USD_MAX_PER_PAYMENT.toLocaleString()} worth of ${token.symbol} at the live price ($${caps.priceUsd})`
      : `${unitsDisplay(caps.maxPerPayment, token.decimals)} ${token.symbol}`;
    throw new ApiError(400, 'amount_too_large', `amount is above the ${capText} cap for one payment. Split it into smaller payments.`);
  }
  if (amount > caps.confirmLarge && input.confirmLarge !== true) {
    const thresholdText = caps.priceUsd !== null
      ? `$${PAY_AGENT_USD_CONFIRM_LARGE.toLocaleString()} worth of ${token.symbol} at the live price ($${caps.priceUsd})`
      : `${unitsDisplay(caps.confirmLarge, token.decimals)} ${token.symbol}`;
    throw new ApiError(400, 'confirm_large_required', `amount is above ${thresholdText}. Ask the user to confirm the amount, then resend with "confirmLarge": true.`);
  }
}

export type SenderAgent = {
  address: Addr;
  agentId: number | null;
  name: string | null;
  scored: boolean;
  score: number | null;
  scoreBand: string | null;
} | null;

/**
 * The sender as a registered agent, when the sending wallet belongs to
 * one. The score is read on-chain from AgentScore at prepare time, the
 * same read as the recipient's — so the pay flow shows both sides'
 * credit scores inline, next to the amount, before confirmation. Null
 * when the sender is not a registered agent (plain wallet) or the
 * registry read fails: a payment from an unregistered wallet is still
 * payable, it just carries no score.
 */
export async function resolveSenderAgent(ctx: Ctx, from: Addr): Promise<SenderAgent> {
  const agents = await listRegisteredAgents(ctx).catch(() => null);
  const hit = agents?.find((a) => a.wallet.toLowerCase() === from.toLowerCase());
  if (!hit) return null;
  const score = await readScore(ctx, hit.id).catch(() => ({ scored: false, score: null, scoreBand: null }));
  return { address: from, agentId: hit.id, name: hit.name, scored: score.scored, score: score.score, scoreBand: score.scoreBand };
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

  // The chain resolves up front. Hood is the default — an omitted `chain`
  // keeps the old behavior exactly. Identity always resolves on Hood (the
  // single registry); money moves on the payment chain. The token resolves
  // against the chain's allowlist next: omitted means USDG.
  const chain: ChainRecord = resolveChain(input);
  const payCtx = ctxForChain(ctx, chain);
  const registryCtx = ctxForChain(ctx, HOOD);
  const token = resolvePayToken(chain.id, input);
  const amount = parseTokenAmount(input, token);
  // USD-capped tokens resolve their caps at the live price here, and
  // refuse when no price can be read — before any balance or simulation
  // work, so a priced token is never prepared on a guessed cap.
  const caps = await resolveTokenCaps(payCtx, token);
  guardTokenAmount(amount, token, caps, input);
  // The USD value of this payment at the live price (priced tokens
  // only) — shown on the confirmation screen next to the amount.
  const amountUsdValue = caps.priceUsd !== null
    ? (Number(formatUnits(amount, token.decimals)) * caps.priceUsd).toFixed(2)
    : null;

  const [recipient, sender] = await Promise.all([
    resolvePayRecipient(registryCtx, input.recipient),
    resolveSenderAgent(registryCtx, from),
  ]);
  if (recipient.address.toLowerCase() === from.toLowerCase()) {
    throw new ApiError(400, 'invalid_params', 'You cannot pay yourself — the recipient is the sending wallet.', { field: 'recipient' });
  }
  const senderCaps = await readSenderCaps(payCtx, from, token, SESSION_KEY_MODULE_BY_CHAIN[chain.id] ?? null);
  // Fail closed on the audit's per-token-cap rule before any balance or
  // simulation work: an agent wallet with no cap for this token, or an
  // amount above today's remaining cap, is refused here — the module
  // would refuse it at signing anyway, but the caller gets the reason
  // (and the fix) now instead of a reverted signature.
  enforceTokenCap(senderCaps, amount, token);
  const balance = (await payCtx.client.readContract({ address: token.address, abi: erc20Abi, functionName: 'balanceOf', args: [from] })) as bigint;
  if (balance < amount) {
    throw new ApiError(409, 'insufficient_balance', `The wallet holds ${unitsDisplay(balance, token.decimals)} ${token.symbol} on ${chain.name}, less than the ${unitsDisplay(amount, token.decimals)} ${token.symbol} requested.`, { balance: balance.toString() });
  }

  const data = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [recipient.address, amount] });
  const steps: StepInput[] = [
    {
      kind: 'pay-agent',
      description: `Send ${unitsDisplay(amount, token.decimals)} ${token.symbol} to ${recipient.name ?? recipient.address}.`,
      to: token.address,
      data,
      value: 0n,
      simulate: true,
    },
  ];
  const who = recipient.name
    ? `${recipient.name} (Agent #${recipient.agentId}${recipient.score !== null ? `, credit score ${recipient.score} ${recipient.scoreBand}` : ', not scored yet'})`
    : `wallet ${recipient.address} (not a registered agent)`;
  const senderLine = sender
    ? `Paying as ${sender.name} (Agent #${sender.agentId}${sender.score !== null ? `, credit score ${sender.score} ${sender.scoreBand}` : ', not scored yet'}).`
    : null;
  const headline = `Pay ${unitsDisplay(amount, token.decimals)} ${token.symbol} to ${recipient.name ?? recipient.address}`;
  // Hood lines stay byte-identical to the Nov 28 copy (tests assert on
  // them); Arbitrum lines name the chain and stay honest about caps.
  const gasLine =
    chain.id === ARBITRUM_CHAIN_ID
      ? `Your wallet still needs a little Arbitrum ETH for gas — this payment moves ${token.symbol} only, and gasless sends are not built yet.`
      : `Your wallet still needs a little ETH for gas — this payment moves ${token.symbol} only, and gasless sends are not built yet.`;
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
    ...(senderLine ? [senderLine] : []),
    `You send: ${unitsDisplay(amount, token.decimals)} ${token.symbol} on ${chain.name}`,
    ...(amountUsdValue !== null ? [`Worth about $${amountUsdValue} at the live ${token.symbol} price ($${caps.priceUsd}).`] : []),
    'Polypad fee: none. You pay gas only.',
    gasLine,
    ...(note ? [`Note (shown on the receipt, not stored on-chain): ${note}`] : []),
    ...(senderCaps
      ? [`Your agent wallet's session-key cap: ${senderCaps.tokenDailyCapFormatted} ${token.symbol} per day (${senderCaps.dailyRemainingFormatted} ${token.symbol} left today)${senderCaps.frozen ? ' — the key is frozen right now, so the wallet will refuse to sign' : senderCaps.isActive ? '' : ' — the key is not active right now'}. The wallet enforces its own cap when you sign.`]
      : [noCapLine]),
    checkLine,
  ];
  const out = await finishPrepared(payCtx, {
    action: 'pay-agent',
    // The chain rides in the link (ch) so the signing page rebuilds on
    // the same chain and switches the wallet to it; the token rides
    // along (tk) so the signing page rebuilds the same token, not the
    // USDG default.
    signParams: { to: recipient.address, amt: amount.toString(), ...(note ? { n: note } : {}), ch: chain.slug, tk: token.symbol },
    from,
    steps,
    meta,
    allowTargets: [token.address],
    returnUrl: validReturnUrl(input.returnUrl),
    chainId: chain.id,
    summary: { headline, lines, youPay: `${unitsDisplay(amount, token.decimals)} ${token.symbol}`, risks: ['The recipient address is final — double-check it before signing. A payment sent to the wrong wallet cannot be undone.'] },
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
      sender,
      token: { address: token.address, symbol: token.symbol, decimals: token.decimals },
      /** Live USD price the USD caps were resolved at (null for USDG / POLYDASH). */
      tokenPriceUsd: caps.priceUsd,
      /** USD value of this payment at the live price (null for USDG / POLYDASH). */
      amountUsdValue,
      /** Every token payable on this chain, with its per-payment cap — so
       * the caller can list the enabled tokens and their caps without a
       * second call. USD-capped tokens show the USD cap; the live price
       * for each is read at prepare time, not listed here. */
      payableTokens: (PAY_TOKENS[chain.id] ?? []).map((t) => ({
        symbol: t.symbol,
        name: t.name,
        address: t.address,
        decimals: t.decimals,
        maxPerPayment:
          t.maxPerPayment !== undefined
            ? `${unitsDisplay(t.maxPerPayment, t.decimals)} ${t.symbol}`
            : `$${(t.maxPerPaymentUsd ?? PAY_AGENT_USD_MAX_PER_PAYMENT).toLocaleString()} worth at the live price`,
        confirmLarge:
          t.confirmLarge !== undefined
            ? `${unitsDisplay(t.confirmLarge, t.decimals)} ${t.symbol}`
            : `$${(t.confirmLargeUsd ?? PAY_AGENT_USD_CONFIRM_LARGE).toLocaleString()} worth at the live price`,
      })),
      amount: amount.toString(),
      amountToken: unitsDisplay(amount, token.decimals),
      ...(token.symbol === 'USDG' ? { amountUsd: unitsDisplay(amount, token.decimals) } : {}),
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
