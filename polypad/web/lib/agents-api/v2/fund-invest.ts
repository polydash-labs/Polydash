/**
 * Invest agent earnings into a tokenized fund — the INVEST leg of the
 * earn -> invest loop (Dec 3, 2026).
 *
 * The loop: an agent earns USDG in the agent-earn escrow, the escrow
 * settles into the agent's Safe, and the agent invests those earnings
 * into the Polyfund by minting an NFT share. The missing piece this
 * file builds: a fund mint costs native ETH (0.01 ETH per Polyfund
 * share), but the agent holds USDG, not ETH — and the plain
 * `polypad_prepare_fund_mint` refuses any wallet whose ETH balance is
 * below the mint cost. This tool chains the two steps the agent needs:
 *
 *   1. swap USDG -> ETH on the best aggregator route (reusing the
 *      prepare-swap builder: exact-amount approval + swap), sized so
 *      the swap's slippage-adjusted minimum still covers the mint cost;
 *   2. mint the fund shares with the ETH the swap just delivered.
 *
 * Everything is prepared, never signed: the agent (or the wallet owner)
 * signs the returned steps. The session-key gates are checked up front
 * and fail fast — see `readInvestGates`. The module rules come from
 * `PolypadSessionKeyModuleV2.sol` (source: polydash-agent-wallets repo):
 *
 *   - `execute` refuses any target that is not allowlisted, so the
 *     fund AND the swap venue router (and Permit2, on the Uniswap
 *     route) must be allowlisted by the Safe owner first;
 *   - any call with ETH value charges that value against the key's
 *     address(0) (ETH) daily cap — a mint is a 0.01 ETH value call, so
 *     the key needs an ETH cap of at least the mint cost;
 *   - an ERC20 `approve` counts the approved amount against that
 *     token's daily cap immediately, and a later pull through the same
 *     spender is offset by that pre-payment — so the USDG cap is
 *     consumed once (the swap amount), not twice.
 *
 * Dividends are NOT promised anywhere here: the fund buys POLYDASH,
 * provides POLYDASH/WETH liquidity and stakes POLYDASH, and LP fees +
 * staking rewards flow back to NFT holders as dividends — only if and
 * when those fees and rewards exist.
 */
import { encodeFunctionData, getAddress, parseAbi, type Address } from 'viem';
import { AgentWalletModuleV2ABI } from '@/lib/agent-wallet/abi-v2';
import { ADDR, CHAIN_ID, WORDING } from './config';
import { ctxForChain } from './chains';
import {
  ApiError, assertNotFeeWallet, bodyGuard, cached, ethDisplay, guardAmountWei,
  optUint, parseUnits10, reqAddress, slippageOf, unitsDisplay,
  type Addr, type Ctx, type Meta,
} from './core';
import { erc20Abi, fundNftAbi } from './abis';
import { findFund, fundChainAddrs, fundView, notDeployedError } from './funds';
import { CHAINLINK_FEEDS } from './markets';
import { buildSwapSteps } from './prepare-swap';
import { resolveSwapToken, type AggregatorName } from './swap-quotes';
import { enforceTokenCap, readSenderCaps, resolvePayToken, type SenderCaps } from './pay-agent';
import { finishPrepared, validReturnUrl, type StepInput } from './prepared';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as Address;
/** Hood v2 session-key module (same value as pay-agent.ts — repeated because the client module is 'use client'). */
const SESSION_KEY_MODULE_V2 = '0xB8A927dfd18D87f5a041706b14424CBBA59Db270' as Address;
/** ETH kept aside for gas when checking the wallet before an invest. Same reserve the fund page uses for a mint. */
const GAS_RESERVE_WEI = 1_000_000_000_000_000n; // 0.001 ETH
/** Swap sizing buffer over the spot price, in basis points: the first quote sizes the USDG amount 2% above spot so a normal price move does not leave the swap short of the mint cost. */
const SPOT_BUFFER_BPS = 200;
/** Net USDG an agent keeps from one $10 pilot job after the 2.5% escrow fee: $9.75, in 6-decimal units. Observed live on the Pilot Agent's Dec 1 job. */
export const NET_PER_10_JOB_USDG = 9_750_000n;

const chainlinkAbi = parseAbi([
  'function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)',
  'function decimals() view returns (uint8)',
]);

/** USDG (6 decimals) needed to buy `costWei` of ETH at a Chainlink price of `answer` with `decimals` decimals. Ceiling division — never rounds the agent short. */
export function usdgUnitsForEth(costWei: bigint, answer: bigint, decimals: number): bigint {
  if (answer <= 0n) throw new Error('ETH price must be positive');
  // usdg = costEth * priceUsd * 1e6 = costWei * answer / 1e18 / 10^decimals * 1e6
  const denom = 10n ** BigInt(18 + decimals - 6);
  return (costWei * answer + denom - 1n) / denom;
}

/** How many further $10 pilot jobs (net $9.75 each) cover a USDG shortfall. */
export function jobsNeededForShortfall(shortfallUsdgUnits: bigint): number {
  if (shortfallUsdgUnits <= 0n) return 0;
  return Number((shortfallUsdgUnits + NET_PER_10_JOB_USDG - 1n) / NET_PER_10_JOB_USDG);
}

/** Live ETH/USD from the Hood Chainlink feed, cached 30s. Returns the price in USD with its decimals. */
export async function readEthUsd(ctx: Ctx): Promise<{ priceUsd: number; answer: bigint; decimals: number; updatedAt: number }> {
  const feed = CHAINLINK_FEEDS.ETH;
  return cached(ctx, 'fund-invest:eth-usd', 30_000, async () => {
    const [round, decimals] = await Promise.all([
      ctx.client.readContract({ address: feed.address, abi: chainlinkAbi, functionName: 'latestRoundData' }),
      ctx.client.readContract({ address: feed.address, abi: chainlinkAbi, functionName: 'decimals' }),
    ]);
    const answer = round[1] as bigint;
    if (answer <= 0n) throw new ApiError(503, 'price_unavailable', 'The Chainlink ETH/USD feed returned no price.');
    return { priceUsd: Number(answer) / 10 ** Number(decimals), answer, decimals: Number(decimals), updatedAt: Number(round[3]) };
  });
}

export type InvestGates = {
  hasKey: boolean;
  /** True when a key exists but the gate reads failed — the handler refuses instead of treating the wallet as a plain wallet. */
  readFailed: boolean;
  sessionKey: string | null;
  frozen: boolean;
  isActive: boolean;
  expiry: number;
  /** USDG cap state (the pay-agent read, reused so the two tools agree). */
  usdgCaps: SenderCaps;
  /** ETH (address 0) daily cap in wei, 0 when the key has no ETH cap. */
  ethDailyCap: bigint;
  ethSpentToday: bigint;
  ethRemaining: bigint;
  /** Whether every step target is allowlisted for the session key. */
  targetsAllowed: { target: Addr; allowed: boolean }[];
  missingTargets: Addr[];
};

/**
 * The session-key gates for an invest from this wallet: USDG cap, ETH
 * cap, and the allowlist for every contract the steps will touch.
 * Returns hasKey false for a plain wallet (no session key — the human
 * signs, so the module governs nothing). Never throws for a missing key.
 */
export async function readInvestGates(
  ctx: Ctx,
  from: Addr,
  targets: Addr[],
): Promise<InvestGates> {
  const empty: InvestGates = {
    hasKey: false, readFailed: false, sessionKey: null, frozen: false, isActive: false, expiry: 0,
    usdgCaps: null, ethDailyCap: 0n, ethSpentToday: 0n, ethRemaining: 0n,
    targetsAllowed: targets.map((t) => ({ target: t, allowed: true })), missingTargets: [],
  };
  let key: Address;
  try {
    key = (await ctx.client.readContract({ address: SESSION_KEY_MODULE_V2, abi: AgentWalletModuleV2ABI, functionName: 'agentKeyOf', args: [from] })) as Address;
  } catch {
    return empty;
  }
  if (!key || key.toLowerCase() === ZERO_ADDRESS.toLowerCase()) return empty;
  // A key exists: every later read must succeed. A failure here is a
  // 503 at the handler, never a silent downgrade to "plain wallet" —
  // the module enforces the gates on-chain, and a prepare that pretends
  // they do not exist would hand the agent steps that cannot execute.
  try {
    const usdgPayToken = resolvePayToken(CHAIN_ID, {});
    const [policy, frozen, isActive, allowed, usdgCaps] = await Promise.all([
      ctx.client.readContract({ address: SESSION_KEY_MODULE_V2, abi: AgentWalletModuleV2ABI, functionName: 'getPolicy', args: [from, key] }) as Promise<{ expiry: bigint; exists: boolean }>,
      ctx.client.readContract({ address: SESSION_KEY_MODULE_V2, abi: AgentWalletModuleV2ABI, functionName: 'frozen', args: [from] }) as Promise<boolean>,
      ctx.client.readContract({ address: SESSION_KEY_MODULE_V2, abi: AgentWalletModuleV2ABI, functionName: 'isKeyActive', args: [from, key] }) as Promise<boolean>,
      Promise.all(targets.map(async (t) => ({
        target: t,
        allowed: (await ctx.client.readContract({ address: SESSION_KEY_MODULE_V2, abi: AgentWalletModuleV2ABI, functionName: 'allowedTargets', args: [from, t] })) as boolean,
      }))),
      readSenderCaps(ctx, from, usdgPayToken, SESSION_KEY_MODULE_V2),
    ]);
    if (!policy.exists) return empty;
    const [ethCap, ethSpent] = await Promise.all([
      ctx.client.readContract({ address: SESSION_KEY_MODULE_V2, abi: AgentWalletModuleV2ABI, functionName: 'getTokenCaps', args: [from, key, ZERO_ADDRESS] }) as Promise<{ daily: bigint }>,
      ctx.client.readContract({ address: SESSION_KEY_MODULE_V2, abi: AgentWalletModuleV2ABI, functionName: 'getSpent', args: [from, key, ZERO_ADDRESS] }) as Promise<readonly [bigint, bigint]>,
    ]);
    const today = BigInt(Math.floor(Date.now() / 1000 / 86400));
    const ethSpentToday = ethSpent[1] === today ? ethSpent[0] : 0n;
    const ethRemaining = ethCap.daily > ethSpentToday ? ethCap.daily - ethSpentToday : 0n;
    return {
      hasKey: true,
      readFailed: false,
      sessionKey: getAddress(key),
      frozen,
      isActive,
      expiry: Number(policy.expiry),
      usdgCaps,
      ethDailyCap: ethCap.daily,
      ethSpentToday,
      ethRemaining,
      targetsAllowed: allowed,
      missingTargets: allowed.filter((a) => !a.allowed).map((a) => a.target),
    };
  } catch {
    return { ...empty, hasKey: true, readFailed: true, sessionKey: getAddress(key) };
  }
}

const RISK_INVEST = [
  'Investors can lose some or all of their ETH. A template limits a manager. It does not remove market risk.',
  'The swap price can move between the quote and signing: the slippage limit protects the minimum ETH received, and the signing page re-checks the mint before you sign.',
  'Dividends depend on LP fees and staking rewards the fund actually earns. They are not promised and not guaranteed.',
  WORDING.notAudited,
];

export async function prepareFundMintFromEarnings(ctx: Ctx, rawInput: unknown, meta: Meta): Promise<Record<string, unknown>> {
  const input = bodyGuard(rawInput);
  const from = reqAddress(input, 'from');
  assertNotFeeWallet(from);
  // Hood only: funds are not deployed on Arbitrum yet, exactly like prepareFundMint.
  const addrs = fundChainAddrs(input);
  if (!addrs.deployed) throw notDeployedError();
  const cctx = ctxForChain(ctx, addrs.chain);
  const f = await findFund(ctx, String(input.fund ?? ''), { fresh: true, input });
  const now = ctx.nowSec();
  if (f.statusName !== 'raising' || f.deadline <= now) throw new ApiError(409, 'raise_closed', `${f.name} is not open for minting (status: ${f.statusName}).`);
  const qty = BigInt(optUint(input.quantity, 'quantity', 1, 1, 10_000));
  if (BigInt(f.maxSupply - f.minted) < qty) throw new ApiError(409, 'sold_out', `Only ${f.maxSupply - f.minted} shares are left.`);
  if (!f.publicOpen && f.manager !== from) {
    throw new ApiError(409, 'skin_required', `Public minting is not open yet. The manager has to mint ${f.skinRequired} shares (${f.managerMinted} so far).`, { sharesRequired: f.skinRequired, sharesMinted: f.managerMinted });
  }
  const cost = f.mintPriceWei * qty;
  guardAmountWei(cost, input, 'cost');
  const entry = (cost * BigInt(f.entryFeeBps)) / 10_000n;
  const protocol = (cost * BigInt(f.protocolFeeBps)) / 10_000n;

  // --- size the swap: USDG needed for the mint cost at the live ETH price
  const eth = await readEthUsd(cctx);
  const spotUsdg = usdgUnitsForEth(cost, eth.answer, eth.decimals);
  const slip = slippageOf(input);
  const requested = ((): AggregatorName | undefined => {
    const s = typeof input.aggregator === 'string' ? input.aggregator.trim().toLowerCase() : '';
    if (!s) return undefined;
    if (s === 'velora' || s === 'kyberswap' || s === 'bitget' || s === 'uniswap') return s;
    throw new ApiError(400, 'invalid_params', 'aggregator must be one of velora, kyberswap, bitget, uniswap.', { field: 'aggregator' });
  })();
  const usdg = ADDR.usdg as Addr;
  const usdgBalance = (await cctx.client.readContract({ address: usdg, abi: erc20Abi, functionName: 'balanceOf', args: [from] })) as bigint;
  const ethBalance = await cctx.client.getBalance({ address: from });

  // The first quote sizes 2% above spot. If the balance cannot cover even
  // that, say so now — with how many more $10 jobs close the gap — instead
  // of building a swap the wallet cannot pay for.
  let amountIn = (spotUsdg * BigInt(10_000 + SPOT_BUFFER_BPS)) / 10_000n + 1n;
  // A pinned amount (from the signing link) reproduces the sizing the
  // chat showed instead of re-sizing from the spot price at sign time.
  // It is still re-quoted and still has to cover the mint after slippage.
  if (input.amountIn !== undefined && input.amountIn !== '') {
    amountIn = parseUnits10(input.amountIn, 'amountIn');
    if (amountIn <= 0n) throw new ApiError(400, 'invalid_params', 'amountIn must be above zero.', { field: 'amountIn' });
  }
  if (usdgBalance < amountIn) {
    const shortfall = amountIn - usdgBalance;
    throw new ApiError(409, 'insufficient_balance', `The wallet holds ${unitsDisplay(usdgBalance, 6)} USDG, less than the about ${unitsDisplay(amountIn, 6)} USDG needed for ${qty} share${qty === 1n ? '' : 's'} at the current ETH price ($${eth.priceUsd.toFixed(2)}). Earn ${jobsNeededForShortfall(shortfall)} more $10 job${jobsNeededForShortfall(shortfall) === 1 ? '' : 's'} (net $9.75 each after the 2.5% escrow fee) to close the $${unitsDisplay(shortfall, 6)} gap.`, {
      balance: usdgBalance.toString(), usdgNeeded: amountIn.toString(), shortfallUsdg: shortfall.toString(),
      jobsNeeded: jobsNeededForShortfall(shortfall), ethPriceUsd: eth.priceUsd,
    });
  }

  // --- quote the swap; the slippage-adjusted minimum must cover the mint
  const tokenIn = await resolveSwapToken(cctx, 'USDG');
  const tokenOut = await resolveSwapToken(cctx, 'ETH');
  const sizeSwap = async (amount: bigint) => buildSwapSteps(ctx, cctx, addrs.chain, from, tokenIn, tokenOut, amount, slip, requested);
  let swap = await sizeSwap(amountIn);
  if (swap.minOut < cost) {
    // Scale the input so the minimum covers the mint, then re-quote once.
    // A second shortfall means the route moved against us: refuse honestly.
    amountIn = (amountIn * cost) / swap.minOut + 1n;
    amountIn = (amountIn * 1005n) / 1000n;
    if (usdgBalance < amountIn) {
      const shortfall = amountIn - usdgBalance;
      throw new ApiError(409, 'insufficient_balance', `The wallet holds ${unitsDisplay(usdgBalance, 6)} USDG, less than the about ${unitsDisplay(amountIn, 6)} USDG needed after re-quoting. Earn ${jobsNeededForShortfall(shortfall)} more $10 job${jobsNeededForShortfall(shortfall) === 1 ? '' : 's'} (net $9.75 each) to close the $${unitsDisplay(shortfall, 6)} gap.`, {
        balance: usdgBalance.toString(), usdgNeeded: amountIn.toString(), shortfallUsdg: shortfall.toString(),
        jobsNeeded: jobsNeededForShortfall(shortfall), ethPriceUsd: eth.priceUsd,
      });
    }
    swap = await sizeSwap(amountIn);
    if (swap.minOut < cost) {
      throw new ApiError(409, 'swap_shortfall', `The best swap route would deliver at most ${ethDisplay(swap.minOut)} ETH after slippage, less than the ${ethDisplay(cost)} ETH the mint costs. Try again — prices move — or raise the slippage limit.`, {
        minOutWei: swap.minOut.toString(), costWei: cost.toString(), usdgIn: amountIn.toString(),
      });
    }
  }

  // --- session-key gates: fail fast when the agent cannot execute alone.
  // A plain wallet (no key) skips these — the human signs, so the module
  // governs nothing. The USDG approve counts against the USDG daily cap
  // once (the module offsets the later pull against the pre-payment).
  const usdgPayToken = resolvePayToken(CHAIN_ID, {});
  const stepTargets = [usdg, ...swap.allowTargets, f.address];
  const gates = await readInvestGates(cctx, from, stepTargets);
  if (gates.readFailed) {
    throw new ApiError(503, 'rpc_unavailable', 'The session-key module could not be read, so the agent wallet gates cannot be checked. Try again — the prepare refuses rather than handing over steps that may not execute.');
  }
  if (gates.hasKey) {
    if (gates.frozen) {
      throw new ApiError(409, 'agent_key_frozen', 'This wallet\'s session key is frozen right now, so the wallet will refuse to sign. The wallet owner needs to unfreeze it first.', { field: 'from' });
    }
    if (!gates.isActive) {
      throw new ApiError(409, 'agent_key_not_active', 'This wallet\'s session key is not active right now (expired, or outside its active hours). The wallet owner needs to fix the key policy first.', { field: 'from', expiry: gates.expiry });
    }
    enforceTokenCap(gates.usdgCaps, amountIn, usdgPayToken);
    if (gates.missingTargets.length) {
      const names: Record<string, string> = { [f.address.toLowerCase()]: 'the fund', [usdg.toLowerCase()]: 'USDG (the approval step)' };
      const missing = gates.missingTargets.map((t) => names[t.toLowerCase()] ?? `the swap router ${t}`);
      throw new ApiError(409, 'agent_target_not_allowed', `This wallet's session key cannot call: ${missing.join(', ')}. The wallet owner needs to allowlist each one first (setAllowedTarget on the session-key module, via the Safe): ${gates.missingTargets.join(', ')}. Until then the agent cannot invest alone — the owner can still mint from the fund page.`, {
        missingTargets: gates.missingTargets, sessionKey: gates.sessionKey,
      });
    }
    if (gates.ethRemaining < cost) {
      throw new ApiError(409, 'agent_eth_cap_missing', `This wallet's session key has ${ethDisplay(gates.ethRemaining)} ETH of daily ETH cap left, less than the ${ethDisplay(cost)} ETH the mint sends. The wallet owner needs to set an ETH cap first (setTokenCaps on the session-key module for token 0x0000000000000000000000000000000000000000, daily at least ${ethDisplay(cost)} ETH) — the human picks the cap; the agent cannot raise its own.`, {
        ethRemainingWei: gates.ethRemaining.toString(), costWei: cost.toString(), sessionKey: gates.sessionKey,
      });
    }
  }

  // --- build the steps: swap (approval + swap), then the mint.
  // The mint cannot be simulated yet — the ETH it spends only arrives
  // with the swap — so it runs unsimulated here and the signing page
  // re-checks it after the swap confirms.
  const steps: StepInput[] = [
    ...swap.steps,
    {
      kind: 'fund_mint',
      description: `Mint ${qty} share${qty === 1n ? '' : 's'} of ${f.name} with the ETH from the swap.`,
      to: f.address,
      data: encodeFunctionData({ abi: fundNftAbi, functionName: 'mint', args: [qty] }),
      value: cost,
      simulate: false,
    },
  ];
  const gasFunded = ethBalance >= GAS_RESERVE_WEI;
  const blockers: string[] = [];
  if (!gasFunded) {
    blockers.push(`The wallet holds ${ethDisplay(ethBalance)} ETH for gas — the Safe needs a little ETH before it can send any transaction. The owner needs to fund gas ETH (the fund page reserves ${ethDisplay(GAS_RESERVE_WEI)} ETH per mint; budget a little more for the swap steps). Any ETH left over from the swap stays in the Safe and can pay later gas.`);
  }
  const excessEth = swap.expectedOut > cost ? swap.expectedOut - cost : 0n;

  return finishPrepared(cctx, {
    action: 'fund-mint-from-earnings',
    chainId: addrs.chain.id,
    signParams: { fund: f.address, q: qty.toString(), amt: amountIn.toString(), sl: slip, ag: swap.venue, ch: addrs.chain.slug },
    from, meta, allowTargets: [f.address, usdg, ...swap.allowTargets],
    returnUrl: validReturnUrl(input.returnUrl),
    steps,
    summary: {
      headline: `Invest ${unitsDisplay(amountIn, 6)} USDG of earnings into ${qty} share${qty === 1n ? '' : 's'} of ${f.name} (${ethDisplay(cost)} ETH)`,
      lines: [
        `Step 1 — swap: sell ${unitsDisplay(amountIn, 6)} USDG for about ${ethDisplay(swap.expectedOut)} ETH via ${swap.routeLabel} (minimum ${ethDisplay(swap.minOut)} ETH at the ${(slip / 100).toFixed(2)}% slippage limit).`,
        `Step 2 — mint: pay ${ethDisplay(cost)} ETH for ${qty} share${qty === 1n ? '' : 's'} of ${f.name} at ${ethDisplay(f.mintPriceWei)} ETH each.`,
        `Fees taken from your ETH: entry ${ethDisplay(entry, 8)} ETH, protocol ${ethDisplay(protocol, 8)} ETH.`,
        excessEth > 0n ? `About ${ethDisplay(excessEth)} ETH is expected to be left over after the mint — it stays in the wallet and can pay later gas.` : 'The swap is sized to just cover the mint.',
        `Raise ends ${new Date(f.deadline * 1000).toISOString()}. You can exit after the raise closes for a pro-rata share of the vault, or refund if the raise fails.`,
        gates.hasKey
          ? `Agent wallet: session key ${gates.sessionKey} — USDG cap ${gates.usdgCaps?.tokenDailyCapFormatted ?? '?'} per day (${gates.usdgCaps?.dailyRemainingFormatted ?? '?'} left today), ETH cap ${ethDisplay(gates.ethDailyCap)} per day (${ethDisplay(gates.ethRemaining)} left). The wallet enforces its own caps when you sign.`
          : 'No session-key cap found for the sending wallet — plain wallets have no daily cap; agent wallets enforce theirs when you sign.',
        ...blockers,
        'Dividends depend on the LP fees and staking rewards the fund actually earns. They are not promised and not guaranteed.',
      ],
      youPay: `${unitsDisplay(amountIn, 6)} USDG`,
      youReceiveAtLeast: `${qty} share${qty === 1n ? '' : 's'} of ${f.name}`,
      fees: { entryWei: entry.toString(), protocolWei: protocol.toString() },
      slippageBps: slip,
      risks: RISK_INVEST,
    },
    warnings: [
      ...blockers,
      'The swap was quoted seconds ago; the minimum protects you if the price moves before you sign. The signing page rebuilds this action and re-checks the mint after the swap confirms.',
    ],
    extra: {
      fund: fundView(f, now, addrs.chain),
      loop: {
        earn: 'USDG settled from the agent-earn escrow into the agent wallet',
        invest: `${unitsDisplay(amountIn, 6)} USDG -> about ${ethDisplay(swap.expectedOut)} ETH -> ${qty} ${f.name} share${qty === 1n ? '' : 's'}`,
        dividends: 'LP fees + staking rewards flow back to NFT holders as dividends, only if and when the fund earns them — not promised, not guaranteed.',
      },
      swap: {
        venue: swap.venue, route: swap.routeLabel,
        usdgIn: amountIn.toString(), usdgInDisplay: `${unitsDisplay(amountIn, 6)} USDG`,
        expectedEthOutWei: swap.expectedOut.toString(), expectedEthOutDisplay: `${ethDisplay(swap.expectedOut)} ETH`,
        minEthOutWei: swap.minOut.toString(), minEthOutDisplay: `${ethDisplay(swap.minOut)} ETH`,
        excessEthWei: excessEth.toString(),
      },
      ethPriceUsd: eth.priceUsd,
      costWei: cost.toString(),
      costDisplay: `${ethDisplay(cost)} ETH`,
      agentExecution: {
        hasSessionKey: gates.hasKey,
        sessionKey: gates.sessionKey,
        frozen: gates.frozen,
        isActive: gates.isActive,
        usdgCaps: gates.usdgCaps,
        ethDailyCapWei: gates.ethDailyCap.toString(),
        ethRemainingWei: gates.ethRemaining.toString(),
        targetsAllowed: gates.targetsAllowed,
        gas: { balanceWei: ethBalance.toString(), balanceDisplay: `${ethDisplay(ethBalance)} ETH`, reserveWei: GAS_RESERVE_WEI.toString(), funded: gasFunded },
        ready: blockers.length === 0,
        blockers,
        moduleExecute: gates.hasKey
          ? 'The agent executes each step through its session key as module.execute(safe, to, value, data, 0) on the session-key module 0xB8A927dfd18D87f5a041706b14424CBBA59Db270, signed by the session key — the owner never signs the agent\'s steps. The owner can also execute the same steps from the Safe.'
          : 'A plain wallet signs the steps directly. An agent wallet executes them through its session key (module.execute) instead.',
      },
    },
  });
}
