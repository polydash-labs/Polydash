/**
 * Live safety verdict for a fund buying a token (Polypad build #3, Dec 3, 2026).
 *
 * Before a fund spends vault ETH on a token, three things are checked live:
 *   (a) simulated buy-sell — quote the buy across aggregators, then quote
 *       selling the proceeds straight back, and measure the round-trip cost
 *       (spread + price impact + fees). A buy that cannot be simulated, or
 *       that loses too much on the round trip, is not a buy the fund makes.
 *   (b) liquidity lock — for a Polypad launch token the V4 pool must be live
 *       with the hook holding the position (graduated); a token still on the
 *       bonding curve has no locked liquidity. For any other token the lock
 *       status cannot be confirmed on-chain, so the verdict says so.
 *   (c) token verification — the token must be on the fund allowlist
 *       (FundAllowlist.assetAllowed + feedOf, read on-chain), the address
 *       must be the canonical one for its symbol (copycat guard), and the
 *       token contract's source should be verified on Sourcify.
 *
 * Fail closed: a check that cannot be evaluated is reported as `unknown`
 * and the verdict is `caution` at best — and `block` when the unknown is
 * about something the buy depends on (allowlist membership, the pool
 * existing, or either leg of the simulation). A verdict never silently
 * passes. Nothing here signs, prepares, or moves funds: the verdict is a
 * read the manager sees before the buy executes.
 *
 * Verdicts:
 *   pass    — every check met and the round-trip cost is small.
 *   caution — something is unconfirmed or costly, but nothing blocks: the
 *             manager sees the reasons and decides.
 *   block   — the buy must not execute as sized: not allowlisted, liquidity
 *             not locked, simulation failed, or the round-trip cost is too
 *             high. The fund page disables the Buy button on a block.
 */
import { getAddress, isAddress, zeroAddress } from 'viem';
import { erc20Abi, hookAbi, stateViewAbi } from './abis';
import { ADDR, CHAIN_ID, EXPLORER, WORDING } from './config';
import { ctxForChain, resolveChain, type ChainRecord } from './chains';
import { ApiError, cached, ethDisplay, parseUnits10, type Addr, type Ctx } from './core';
import { dexscreenerPools } from './dexscreener';
import { ethToWei } from './intent';
import { protectionsFor, resolveLaunch, type Check, type LaunchInfo } from './launches';
import { quoteSwap } from './swap-quotes';
import { findFund } from './funds';

export type VerdictLevel = 'pass' | 'caution' | 'block';

/** Round-trip loss (buy then sell straight back) at or below this is fine. */
export const ROUND_TRIP_CAUTION_BPS = 500; // 5%
/** Round-trip loss above this blocks the buy. */
export const ROUND_TRIP_BLOCK_BPS = 1500; // 15%
/** Creator holding more than this share of supply is a caution reason. */
export const CREATOR_HOLDING_CAUTION_PCT = 25;
/** Reference buy size when the caller does not size the buy. */
export const DEFAULT_VERDICT_AMOUNT_WEI = 10n ** 16n; // 0.01 ETH
/** Largest buy the verdict will size (same cap as other prepares). */
const MAX_VERDICT_AMOUNT_WEI = 25n * 10n ** 18n;

const ALLOWLIST_ABI = [
  { name: 'assetAllowed', type: 'function', stateMutability: 'view', inputs: [{ name: 'asset', type: 'address' }], outputs: [{ type: 'bool' }] },
  { name: 'feedOf', type: 'function', stateMutability: 'view', inputs: [{ name: 'asset', type: 'address' }], outputs: [{ name: 'feed', type: 'address' }, { name: 'maxStale', type: 'uint64' }, { name: 'minPriceX18', type: 'uint256' }, { name: 'maxPriceX18', type: 'uint256' }] },
] as const;

const SOURCIFY_CHECK_URL = 'https://repo.sourcify.dev/check-by-addresses';
const SOURCIFY_TIMEOUT_MS = 5_000;

function check(id: string, status: Check['status'], title: string, plain: string, evidence?: string): Check {
  return evidence ? { id, status, title, plain, evidence } : { id, status, title, plain };
}

function ev(addr: string): string {
  return `${EXPLORER}/address/${addr}`;
}

/** Injectable seams: tests stub every live read through these. */
export type VerdictDeps = {
  quoteSwapFn?: typeof quoteSwap;
  protectionsFn?: typeof protectionsFor;
  dexscreenerFn?: typeof dexscreenerPools;
  resolveLaunchFn?: typeof resolveLaunch;
  /** (token) => { allowed, feed } — defaults to the on-chain FundAllowlist read. */
  allowlistRead?: (token: Addr) => Promise<{ allowed: boolean; feed: Addr | null }>;
  /** (token, chainId) => 'verified' | 'not_verified' | 'unknown'. */
  sourcifyCheck?: (token: Addr, chainId: number) => Promise<'verified' | 'not_verified' | 'unknown'>;
  /** (ctx, launch) => pool live? null when the read fails. Defaults to the StateView read. */
  poolLiveFn?: (ctx: Ctx, launch: LaunchInfo) => Promise<boolean | null>;
  /** Defaults to findFund (live fund read). */
  findFundFn?: typeof findFund;
};

async function defaultAllowlistRead(ctx: Ctx, token: Addr): Promise<{ allowed: boolean; feed: Addr | null }> {
  const [allowed, feed] = await Promise.all([
    ctx.client.readContract({ address: ADDR.fundAllowlist, abi: ALLOWLIST_ABI, functionName: 'assetAllowed', args: [token] }) as Promise<boolean>,
    ctx.client.readContract({ address: ADDR.fundAllowlist, abi: ALLOWLIST_ABI, functionName: 'feedOf', args: [token] }) as Promise<readonly [Addr, bigint, bigint, bigint]>,
  ]);
  return { allowed, feed: feed[0] === zeroAddress ? null : feed[0] };
}

async function defaultSourcifyCheck(token: Addr, chainId: number): Promise<'verified' | 'not_verified' | 'unknown'> {
  try {
    const url = `${SOURCIFY_CHECK_URL}?addresses=${token}&chainIds=${chainId}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(SOURCIFY_TIMEOUT_MS), headers: { accept: 'application/json' } });
    if (!res.ok) return 'unknown';
    const body = (await res.json()) as unknown;
    const rows = Array.isArray(body) ? body : [];
    for (const row of rows) {
      const r = row as { address?: string; status?: string; chainIds?: { chainId?: number; status?: string }[] };
      const status = r.status ?? r.chainIds?.find((c) => c.chainId === chainId)?.status;
      if (status === 'perfect' || status === 'partial') return 'verified';
      if (status === 'false') return 'not_verified';
    }
    return 'not_verified';
  } catch {
    return 'unknown';
  }
}

async function erc20Meta(ctx: Ctx, token: Addr): Promise<{ name: string; symbol: string; decimals: number }> {
  const [name, symbol, decimals] = await Promise.all([
    ctx.client.readContract({ address: token, abi: erc20Abi, functionName: 'name' }).catch(() => 'Unknown') as Promise<string>,
    ctx.client.readContract({ address: token, abi: erc20Abi, functionName: 'symbol' }).catch(() => '???') as Promise<string>,
    ctx.client.readContract({ address: token, abi: erc20Abi, functionName: 'decimals' }).catch(() => 18) as Promise<number>,
  ]);
  return { name: String(name ?? 'Unknown'), symbol: String(symbol ?? '???'), decimals: Number(decimals ?? 18) };
}

/**
 * Resolve the verdict's token to an address. An address is used as given.
 * A symbol/name resolves through the launch list (the fund allowlist is
 * launch tokens) — an ambiguous symbol throws 409 instead of guessing,
 * because a copycat with the same ticker is exactly what this check exists
 * to catch. Non-launch symbols are not resolved: use the token address.
 */
async function resolveVerdictToken(ctx: Ctx, ref: string, deps: VerdictDeps): Promise<{ address: Addr; launch: LaunchInfo | null }> {
  const q = ref.trim();
  const resolveLaunchFn = deps.resolveLaunchFn ?? resolveLaunch;
  if (isAddress(q, { strict: false })) {
    // An address may still be a launch token: resolve it so the graduated
    // pool / protections reads apply. A 404 means it is not a launch.
    const address = getAddress(q);
    try {
      const launch = await resolveLaunchFn(ctx, address, { fresh: true });
      return { address, launch };
    } catch {
      return { address, launch: null };
    }
  }
  const launch = await resolveLaunchFn(ctx, q, { fresh: true });
  return { address: launch.token, launch };
}

/** Pool-live read for a graduated launch token: the hook-held V4 pool must exist with a price. */
async function poolLive(ctx: Ctx, launch: LaunchInfo): Promise<boolean | null> {
  try {
    const poolId = (await ctx.client.readContract({ address: launch.hook, abi: hookAbi, functionName: 'computePoolId', args: [launch.token] })) as `0x${string}`;
    const slot0 = (await ctx.client.readContract({ address: ADDR.stateView, abi: stateViewAbi, functionName: 'getSlot0', args: [poolId] })) as readonly [bigint, number, number, number];
    return slot0[0] > 0n;
  } catch {
    return null;
  }
}

type SimLeg = { route: string | null; amountIn: string; amountOut: string | null; amountOutDisplay: string | null };

async function quoteLeg(
  ctx: Ctx, tokenIn: string, tokenOut: string, amountIn: bigint, chain: ChainRecord, quoteSwapFn: typeof quoteSwap,
): Promise<SimLeg | null> {
  try {
    const q = await quoteSwapFn(ctx, { tokenIn, tokenOut, amountIn: amountIn.toString(), chain: chain.slug });
    const out = typeof q.bestAmountOut === 'string' ? q.bestAmountOut : null;
    if (!out || BigInt(out) <= 0n) return null;
    return {
      route: typeof q.best === 'string' ? q.best : null,
      amountIn: amountIn.toString(),
      amountOut: out,
      amountOutDisplay: typeof q.bestAmountOutDisplay === 'string' ? q.bestAmountOutDisplay : null,
    };
  } catch {
    return null;
  }
}

/** Pure aggregation: block reasons win, then caution reasons, else pass. */
export function decideVerdict(blockReasons: string[], cautionReasons: string[]): { verdict: VerdictLevel; reasons: string[] } {
  if (blockReasons.length > 0) return { verdict: 'block', reasons: [...blockReasons, ...cautionReasons] };
  if (cautionReasons.length > 0) return { verdict: 'caution', reasons: cautionReasons };
  return { verdict: 'pass', reasons: [] };
}

export async function safetyVerdictForFundBuy(
  ctx: Ctx, rawInput: Record<string, unknown>, deps: VerdictDeps = {},
): Promise<Record<string, unknown>> {
  const chain: ChainRecord = resolveChain(rawInput);
  const cctx = ctxForChain(ctx, chain);
  const ref = String(rawInput.token ?? '').trim();
  if (!ref) throw new ApiError(400, 'invalid_params', 'token is required: a token address, or a launch symbol.', { field: 'token' });
  const fundRef = typeof rawInput.fund === 'string' && rawInput.fund.trim() ? rawInput.fund.trim() : null;

  // Amount to size the simulated buy: amountWei / amountEth, else the 0.01 ETH reference size.
  let amountIn = DEFAULT_VERDICT_AMOUNT_WEI;
  let sizedByCaller = false;
  if (rawInput.amountWei !== undefined && rawInput.amountWei !== '') {
    amountIn = parseUnits10(rawInput.amountWei, 'amountWei');
    sizedByCaller = true;
  } else if (rawInput.amountEth !== undefined && rawInput.amountEth !== '') {
    const wei = ethToWei(String(rawInput.amountEth));
    if (wei === null) throw new ApiError(400, 'invalid_params', 'amountEth must be a plain decimal number of ETH such as 0.01.', { field: 'amountEth' });
    amountIn = wei;
    sizedByCaller = true;
  }
  if (amountIn <= 0n) throw new ApiError(400, 'invalid_params', 'amount must be above zero.', { field: 'amount' });
  if (amountIn > MAX_VERDICT_AMOUNT_WEI) throw new ApiError(400, 'amount_too_large', 'The verdict sizes buys up to 25 ETH. Size a smaller buy.', { field: 'amount' });

  return cached(cctx, `fund-buy-verdict:${chain.slug}:${ref.toLowerCase()}:${amountIn}:${fundRef ?? ''}`, 15_000, async () => {
    const quoteSwapFn = deps.quoteSwapFn ?? quoteSwap;
    const protectionsFn = deps.protectionsFn ?? protectionsFor;
    const dexscreenerFn = deps.dexscreenerFn ?? dexscreenerPools;
    const allowlistRead = deps.allowlistRead ?? ((token: Addr) => defaultAllowlistRead(cctx, token));
    const sourcifyCheck = deps.sourcifyCheck ?? defaultSourcifyCheck;

    const checks: Check[] = [];
    const blockReasons: string[] = [];
    const cautionReasons: string[] = [];

    // --- resolve the token (throws 404/409 on unknown/ambiguous — never guess) ---
    const { address: token, launch } = await resolveVerdictToken(cctx, ref, deps);
    const meta = launch
      ? { name: launch.name, symbol: launch.symbol, decimals: 18 }
      : await erc20Meta(cctx, token);

    // --- (c) verification: allowlist, Sourcify, fund membership ---
    if (chain.id !== CHAIN_ID) {
      // The fund allowlist lives on Robinhood Chain only; on Arbitrum there
      // is nothing to verify against yet, so the buy cannot be cleared.
      checks.push(check('token_verified', 'unknown', 'Token verification',
        'The fund allowlist is not deployed on Arbitrum One yet, so this token cannot be verified as an approved fund asset.'));
      blockReasons.push('The fund allowlist is not deployed on this chain, so the token cannot be verified as an approved fund asset.');
    } else {
      let allow: { allowed: boolean; feed: Addr | null } | null = null;
      try {
        allow = await allowlistRead(token);
      } catch {
        allow = null;
      }
      if (allow === null) {
        checks.push(check('token_verified', 'unknown', 'Token verification',
          'Could not read the fund allowlist, so allowlist membership could not be confirmed. The buy is blocked until the read succeeds.', ev(ADDR.fundAllowlist)));
        blockReasons.push('Could not read the fund allowlist — allowlist membership is unconfirmed.');
      } else if (!allow.allowed) {
        checks.push(check('token_verified', 'not_met', 'Token verification',
          `${meta.symbol} is not on the fund allowlist, so the fund cannot buy it. Only allowlisted tokens can enter a fund.`, ev(ADDR.fundAllowlist)));
        blockReasons.push(`${meta.symbol} is not on the fund allowlist.`);
      } else {
        const verified = await sourcifyCheck(token, chain.id);
        if (verified === 'verified') {
          checks.push(check('token_verified', 'met', 'Token verification',
            `${meta.symbol} is on the fund allowlist${allow.feed ? ` with a live price feed` : ''}, and its contract source is verified on Sourcify.`, ev(ADDR.fundAllowlist)));
        } else if (verified === 'not_verified') {
          checks.push(check('token_verified', 'met', 'Token verification',
            `${meta.symbol} is on the fund allowlist${allow.feed ? ' with a live price feed' : ''}, but its contract source is not verified on Sourcify — the code cannot be read to confirm what it does.`, ev(ADDR.fundAllowlist)));
          cautionReasons.push(`${meta.symbol} is allowlisted, but its contract source is not verified on Sourcify.`);
        } else {
          checks.push(check('token_verified', 'unknown', 'Token verification',
            `${meta.symbol} is on the fund allowlist${allow.feed ? ' with a live price feed' : ''}, but the Sourcify verification check did not answer, so contract verification is unconfirmed.`, ev(ADDR.fundAllowlist)));
          cautionReasons.push('The Sourcify verification check did not answer, so contract verification is unconfirmed.');
        }
      }
    }

    // Fund membership, when a fund was named: the token must be one of the
    // assets this fund's mandate allows.
    if (fundRef) {
      const findFundFn = deps.findFundFn ?? findFund;
      const f = await findFundFn(cctx, fundRef, { fresh: true, input: rawInput });
      const inFund = f.assets.some((a) => a.address.toLowerCase() === token.toLowerCase());
      if (f.assets.length === 0) {
        checks.push(check('fund_membership', 'not_met', 'Fund membership',
          `${f.name} holds ETH and WETH only — it has no approved asset list, so it cannot buy ${meta.symbol}.`));
        blockReasons.push(`${f.name} holds ETH and WETH only and cannot buy ${meta.symbol}.`);
      } else if (!inFund) {
        checks.push(check('fund_membership', 'not_met', 'Fund membership',
          `${meta.symbol} is not one of the approved assets for ${f.name}.`));
        blockReasons.push(`${meta.symbol} is not an approved asset for ${f.name}.`);
      } else {
        checks.push(check('fund_membership', 'met', 'Fund membership',
          `${meta.symbol} is one of the approved assets for ${f.name}.`));
      }
    }

    // --- (b) liquidity lock ---
    if (launch) {
      if (launch.phase < 4) {
        checks.push(check('liquidity_locked', 'not_met', 'Liquidity lock',
          `${meta.symbol} is still on the bonding curve (${launch.progressPct}% to graduation). There is no locked pool liquidity yet — a fund buy here would be into the curve, not a locked pool.`, ev(launch.launch)));
        blockReasons.push(`${meta.symbol} has not graduated, so its liquidity is not locked.`);
      } else {
        const live = await (deps.poolLiveFn ?? poolLive)(cctx, launch);
        if (live === true) {
          checks.push(check('liquidity_locked', 'met', 'Liquidity lock',
            `${meta.symbol} has graduated. Its liquidity sits in a Uniswap V4 pool and the Polypad hook holds the position. The hook has no code that removes it. Locked liquidity does not mean the price will hold.`, ev(launch.hook)));
        } else if (live === false) {
          checks.push(check('liquidity_locked', 'not_met', 'Liquidity lock',
            `${meta.symbol} has graduated but its V4 pool shows no price, so the pool does not look live.`, ev(launch.hook)));
          blockReasons.push(`${meta.symbol}'s V4 pool does not look live.`);
        } else {
          checks.push(check('liquidity_locked', 'unknown', 'Liquidity lock',
            'The V4 pool read failed, so it could not be confirmed that the graduated pool is live. The buy is blocked until the read succeeds.', ev(launch.hook)));
          blockReasons.push('Could not confirm the V4 pool is live — the pool read failed.');
        }
      }
    } else if (chain.id === CHAIN_ID) {
      // Not a Polypad launch: DexScreener can show the liquidity exists,
      // but lock status cannot be confirmed on-chain for these tokens.
      let liquidityUsd: number | null = null;
      let pairsFound = 0;
      try {
        const pools = await dexscreenerFn(cctx, { token: token });
        const pairs = Array.isArray(pools.pairs) ? (pools.pairs as { liquidityUsd?: number }[]) : [];
        pairsFound = typeof pools.pairsFound === 'number' ? pools.pairsFound : pairs.length;
        liquidityUsd = pairs.reduce((sum, p) => sum + (typeof p.liquidityUsd === 'number' ? p.liquidityUsd : 0), 0);
      } catch {
        liquidityUsd = null;
      }
      if (liquidityUsd === null) {
        checks.push(check('liquidity_locked', 'unknown', 'Liquidity lock',
          'The liquidity read failed, so it could not be confirmed how much liquidity exists or whether it is locked.'));
        cautionReasons.push('The liquidity read failed — liquidity depth and lock status are unconfirmed.');
      } else if (pairsFound === 0 || liquidityUsd <= 0) {
        checks.push(check('liquidity_locked', 'unknown', 'Liquidity lock',
          `No indexed pools were found for ${meta.symbol} on Robinhood Chain, so liquidity depth and lock status are unconfirmed. That is a coverage gap in the index, not proof the token does not trade.`));
        cautionReasons.push(`No indexed pools were found for ${meta.symbol} — liquidity depth and lock status are unconfirmed.`);
      } else {
        checks.push(check('liquidity_locked', 'unknown', 'Liquidity lock',
          `$${Math.round(liquidityUsd).toLocaleString('en-US')} of liquidity was found across ${pairsFound} pool${pairsFound === 1 ? '' : 's'}, but lock status cannot be confirmed on-chain for a token that is not a Polypad launch.`));
        cautionReasons.push('Liquidity lock status could not be confirmed on-chain for this token.');
      }
    } else {
      checks.push(check('liquidity_locked', 'unknown', 'Liquidity lock',
        'Liquidity lock status cannot be checked on this chain yet.'));
      cautionReasons.push('Liquidity lock status cannot be checked on this chain yet.');
    }

    // --- protections (launch tokens): creator holdings feed the verdict ---
    let protections: { met: number; of: number } | null = null;
    if (launch) {
      try {
        const p = await protectionsFn(cctx, launch);
        const pChecks = Array.isArray(p.checks) ? (p.checks as Check[]) : [];
        protections = { met: typeof p.met === 'number' ? p.met : 0, of: typeof p.of === 'number' ? p.of : 0 };
        const holdings = pChecks.find((c) => c.id === 'creator_holdings');
        const pct = holdings ? /holds (\d+(?:\.\d+)?)%/.exec(holdings.plain)?.[1] : undefined;
        if (pct !== undefined && Number(pct) > CREATOR_HOLDING_CAUTION_PCT) {
          cautionReasons.push(`The creator wallet holds ${pct}% of the supply — a large holder can sell a lot.`);
        }
        checks.push(check('creator_protections', 'info', 'Creator protections',
          `${meta.symbol}: ${protections.met} of ${protections.of} on-chain protection checks are met. ${holdings ? holdings.plain : ''}`.trim()));
      } catch {
        checks.push(check('creator_protections', 'unknown', 'Creator protections',
          'The on-chain protections read failed, so creator holdings, vesting, and bond status are unconfirmed.'));
        cautionReasons.push('The on-chain protections read failed — creator holdings and locks are unconfirmed.');
      }
    }

    // --- (a) simulated buy-sell: buy across aggregators, sell it straight back ---
    const buyLeg = await quoteLeg(cctx, 'ETH', token, amountIn, chain, quoteSwapFn);
    let sellLeg: SimLeg | null = null;
    let roundTripLossBps: number | null = null;
    if (buyLeg && buyLeg.amountOut) {
      sellLeg = await quoteLeg(cctx, token, 'ETH', BigInt(buyLeg.amountOut), chain, quoteSwapFn);
      if (sellLeg && sellLeg.amountOut) {
        const back = BigInt(sellLeg.amountOut);
        roundTripLossBps = back >= amountIn ? 0 : Number(((amountIn - back) * 10_000n) / amountIn);
      }
    }
    if (!buyLeg) {
      checks.push(check('simulated_buy_sell', 'unknown', 'Simulated buy-sell',
        `No route could quote buying ${ethDisplay(amountIn)} ETH of ${meta.symbol} right now. Without a simulated buy, the trade cannot be priced — the buy is blocked until a route quotes it.`));
      blockReasons.push(`No route could quote the buy of ${meta.symbol}.`);
    } else if (!sellLeg || roundTripLossBps === null) {
      checks.push(check('simulated_buy_sell', 'unknown', 'Simulated buy-sell',
        `The buy quotes ${buyLeg.amountOutDisplay ?? '?'} for ${ethDisplay(amountIn)} ETH, but selling that back could not be quoted. Without the sell leg, the round-trip cost is unknown — the buy is blocked until both legs quote.`));
      blockReasons.push(`The sell-back leg of the simulated trade could not be quoted for ${meta.symbol}.`);
    } else {
      const lossPct = (roundTripLossBps / 100).toFixed(2);
      if (roundTripLossBps > ROUND_TRIP_BLOCK_BPS) {
        checks.push(check('simulated_buy_sell', 'not_met', 'Simulated buy-sell',
          `Buying ${ethDisplay(amountIn)} ETH of ${meta.symbol} then selling it straight back loses ${lossPct}% (${buyLeg.amountOutDisplay ?? '?'} in, ${sellLeg.amountOutDisplay ?? '?'} back). That round-trip cost is too high for a fund buy.`));
        blockReasons.push(`Simulated round-trip loss is ${lossPct}% — above the ${ROUND_TRIP_BLOCK_BPS / 100}% limit.`);
      } else if (roundTripLossBps > ROUND_TRIP_CAUTION_BPS) {
        checks.push(check('simulated_buy_sell', 'met', 'Simulated buy-sell',
          `Buying ${ethDisplay(amountIn)} ETH of ${meta.symbol} then selling it straight back loses ${lossPct}% (${buyLeg.amountOutDisplay ?? '?'} in, ${sellLeg.amountOutDisplay ?? '?'} back). Costly, but quotable — the manager decides.`));
        cautionReasons.push(`Simulated round-trip loss is ${lossPct}%.`);
      } else {
        checks.push(check('simulated_buy_sell', 'met', 'Simulated buy-sell',
          `Buying ${ethDisplay(amountIn)} ETH of ${meta.symbol} then selling it straight back loses ${lossPct}% (${buyLeg.amountOutDisplay ?? '?'} in, ${sellLeg.amountOutDisplay ?? '?'} back).`));
      }
    }

    const { verdict, reasons } = decideVerdict(blockReasons, cautionReasons);
    const summary =
      verdict === 'pass'
        ? `${meta.symbol}: safety verdict PASS for a ${ethDisplay(amountIn)} ETH buy${sizedByCaller ? '' : ' (0.01 ETH reference size)'} — allowlisted, liquidity locked, and the simulated round trip costs ${roundTripLossBps === null ? '?' : `${(roundTripLossBps / 100).toFixed(2)}%`}.`
        : verdict === 'caution'
          ? `${meta.symbol}: safety verdict CAUTION for a ${ethDisplay(amountIn)} ETH buy — the buy can proceed, but: ${reasons.join(' ')}`
          : `${meta.symbol}: safety verdict BLOCK for a ${ethDisplay(amountIn)} ETH buy — the fund must not buy now: ${reasons.join(' ')}`;

    return {
      ok: true,
      verdict,
      token: { address: token, symbol: meta.symbol, name: meta.name },
      fund: fundRef,
      chain: chain.slug,
      chainId: chain.id,
      amountInWei: amountIn.toString(),
      amountInDisplay: `${ethDisplay(amountIn)} ETH${sizedByCaller ? '' : ' (reference size — pass amountEth to size the real buy)'}`,
      checks,
      reasons,
      simulated: buyLeg || sellLeg
        ? {
            buy: buyLeg,
            sell: sellLeg,
            roundTripLossBps,
            roundTripLossPct: roundTripLossBps === null ? null : roundTripLossBps / 100,
          }
        : null,
      protections,
      summary,
      disclaimer: `${WORDING.notAudited} A verdict is a live reading at one moment, not a promise about price. Tokens can lose all their value.`,
    };
  });
}
