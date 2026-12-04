/**
 * Polypad launch terms, read from the live Robinhood Chain contracts.
 *
 * Served by /launch-terms.json and the polypad_get_launch_terms MCP tool. Every number is an eth_call
 * against the current launch factory, its Uniswap V4 hook, or the launch implementation, all pinned to
 * one block so the set is consistent. Each field carries its source: contract, function, block number,
 * and an explorer link. Terms that are fixed in contract code and have no getter are marked
 * `not-on-chain` with the code path in the Sourcify-verified source. Nothing here is a guess: a read
 * that fails comes back as value null with status 'unavailable', and the document is marked partial.
 *
 * Cached per process for LAUNCH_TERMS_TTL_MS (same in-memory pattern as /api/pulse and `cached`).
 */
import { formatEther, getAddress, parseAbi, type Address } from 'viem';
import { ADDR, CHAIN_ID, CHAIN_NAME, EXPLORER, SITE_ORIGIN } from './config';
import { cached, type Ctx } from './core';

export const LAUNCH_TERMS_TTL_MS = 5 * 60_000;
export const LAUNCH_TERMS_SCHEMA = 'polypad.launch-terms/1';

const SOURCIFY_REPO = 'https://repo.sourcify.dev/4663';

export const factoryTermsAbi = parseAbi([
  'function PLATFORM_FEE_BPS() view returns (uint256)',
  'function DEFAULT_CREATOR_FEE_BPS() view returns (uint256)',
  'function MAX_CREATOR_FEE_BPS() view returns (uint256)',
  'function CURVE_SUPPLY_BPS() view returns (uint256)',
  'function DEFAULT_TOTAL_SUPPLY() view returns (uint256)',
  'function MIN_TOTAL_SUPPLY() view returns (uint256)',
  'function MAX_TOTAL_SUPPLY() view returns (uint256)',
  'function DEFAULT_VIRTUAL_ETH() view returns (uint256)',
  'function MIN_VIRTUAL_ETH() view returns (uint256)',
  'function MAX_VIRTUAL_ETH() view returns (uint256)',
  'function MAX_LAUNCH_DELAY() view returns (uint256)',
  'function FEE_WALLET_DELAY() view returns (uint256)',
  'function MAX_ANTI_SNIPER_FEE_BPS() view returns (uint256)',
  'function MAX_ANTI_SNIPER_FEE_DURATION() view returns (uint256)',
  'function MAX_ANTI_SNIPER_CAP_BLOCKS() view returns (uint256)',
  'function graduationMode() view returns (uint8)',
  'function graduationEthTarget() view returns (uint256)',
  'function graduationMarketCapTarget() view returns (uint256)',
  'function previewGraduationThreshold(uint256 totalSupply_, uint256 virtualEth_) view returns (uint256)',
  'function antiSniperHighFeeBps() view returns (uint256)',
  'function antiSniperFeeDuration() view returns (uint256)',
  'function antiSniperBlocks() view returns (uint256)',
  'function antiSniperCapBps() view returns (uint256)',
  'function postGraduationSellFeeBps() view returns (uint256)',
  'function postGraduationSellFeeDuration() view returns (uint256)',
  'function buybackEnabled() view returns (bool)',
  'function buybackBps() view returns (uint256)',
  'function buybackContract() view returns (address)',
  'function platformFeeWallet() view returns (address)',
  'function hook() view returns (address)',
  'function launchImplementation() view returns (address)',
  'function owner() view returns (address)',
  'function allLaunchesLength() view returns (uint256)',
]);

export const hookTermsAbi = parseAbi([
  'function PLATFORM_FEE_BPS() view returns (uint256)',
  'function LP_FEE() view returns (uint24)',
  'function TICK_SPACING() view returns (int24)',
  'function poolManager() view returns (address)',
  'function factory() view returns (address)',
]);

export const launchImplTermsAbi = parseAbi(['function PAYOUT_WALLET_DELAY() view returns (uint256)']);

type Read = { key: string; address: Address; abi: typeof factoryTermsAbi | typeof hookTermsAbi | typeof launchImplTermsAbi; functionName: string; args?: readonly unknown[]; contractName: string };

export type OnchainSource = {
  type: 'onchain';
  chainId: number;
  contract: Address;
  contractName: string;
  function: string;
  blockNumber: string;
  explorerUrl: string;
  verifiedSourceUrl: string;
};
export type CodeSource = {
  type: 'not-on-chain';
  reason: string;
  codePath: string;
  contract?: Address;
  verifiedSourceUrl?: string;
};
export type TermField = {
  value: string | number | boolean | null;
  unit: string;
  display?: string;
  status?: 'unavailable';
  note?: string;
  source: OnchainSource | CodeSource;
};
export type LaunchTerms = Record<string, unknown> & { fields: Record<string, TermField>; partial: boolean };

export function explorerAddressUrl(addr: string): string {
  return `${EXPLORER}/address/${addr}?tab=read_contract`;
}

function sig(r: Read): string {
  const params = r.args && r.args.length ? r.args.map(String).join(', ') : '';
  return `${r.functionName}(${params})`;
}

function bpsDisplay(v: bigint): string {
  return `${Number(v) / 100}%`;
}

function secDisplay(v: bigint): string {
  const s = Number(v);
  if (s === 0) return '0 seconds';
  if (s % 86400 === 0) return `${s / 86400} day${s === 86400 ? '' : 's'}`;
  if (s % 3600 === 0) return `${s / 3600} hour${s === 3600 ? '' : 's'}`;
  if (s % 60 === 0) return `${s / 60} minute${s === 60 ? '' : 's'}`;
  return `${s} seconds`;
}

/** The list of reads. Exported so tests and the regeneration script use exactly the same calls. */
export function launchTermsReads(): Read[] {
  const F = ADDR.launchFactories[0].factory;
  const H = ADDR.launchFactories[0].hook;
  const f = (key: string, functionName: string, args?: readonly unknown[]): Read => ({ key, address: F, abi: factoryTermsAbi, functionName, args, contractName: 'PolydashFactory' });
  const h = (key: string, functionName: string): Read => ({ key, address: H, abi: hookTermsAbi, functionName, contractName: 'PolydashHook' });
  return [
    f('platformFeeBps', 'PLATFORM_FEE_BPS'),
    f('defaultCreatorFeeBps', 'DEFAULT_CREATOR_FEE_BPS'),
    f('maxCreatorFeeBps', 'MAX_CREATOR_FEE_BPS'),
    f('curveSupplyBps', 'CURVE_SUPPLY_BPS'),
    f('defaultTotalSupply', 'DEFAULT_TOTAL_SUPPLY'),
    f('minTotalSupply', 'MIN_TOTAL_SUPPLY'),
    f('maxTotalSupply', 'MAX_TOTAL_SUPPLY'),
    f('defaultVirtualEth', 'DEFAULT_VIRTUAL_ETH'),
    f('minVirtualEth', 'MIN_VIRTUAL_ETH'),
    f('maxVirtualEth', 'MAX_VIRTUAL_ETH'),
    f('maxLaunchDelay', 'MAX_LAUNCH_DELAY'),
    f('platformFeeWalletDelay', 'FEE_WALLET_DELAY'),
    f('maxAntiSniperFeeBps', 'MAX_ANTI_SNIPER_FEE_BPS'),
    f('maxAntiSniperFeeDuration', 'MAX_ANTI_SNIPER_FEE_DURATION'),
    f('maxAntiSniperCapBlocks', 'MAX_ANTI_SNIPER_CAP_BLOCKS'),
    f('graduationMode', 'graduationMode'),
    f('graduationEthTarget', 'graduationEthTarget'),
    f('graduationMarketCapTarget', 'graduationMarketCapTarget'),
    f('defaultGraduationThreshold', 'previewGraduationThreshold', [0n, 0n]),
    f('antiSniperFeeBps', 'antiSniperHighFeeBps'),
    f('antiSniperFeeDuration', 'antiSniperFeeDuration'),
    f('antiSniperCapBlocks', 'antiSniperBlocks'),
    f('antiSniperCapBps', 'antiSniperCapBps'),
    f('postGraduationSellFeeBps', 'postGraduationSellFeeBps'),
    f('postGraduationSellFeeDuration', 'postGraduationSellFeeDuration'),
    f('buybackEnabled', 'buybackEnabled'),
    f('buybackBps', 'buybackBps'),
    f('buybackContract', 'buybackContract'),
    f('platformFeeWallet', 'platformFeeWallet'),
    f('hook', 'hook'),
    f('launchImplementation', 'launchImplementation'),
    f('factoryOwner', 'owner'),
    f('launchCount', 'allLaunchesLength'),
    h('hookPlatformFeeBps', 'PLATFORM_FEE_BPS'),
    h('graduatedPoolLpFee', 'LP_FEE'),
    h('graduatedPoolTickSpacing', 'TICK_SPACING'),
    h('graduatedPoolManager', 'poolManager'),
    h('hookFactory', 'factory'),
    { key: 'earlierFactoryLaunchCount', address: ADDR.launchFactories[1].factory, abi: factoryTermsAbi, functionName: 'allLaunchesLength', contractName: 'PolydashFactory (earlier)' },
  ];
}

/** Read every term at one block. A failed read is reported, never filled in. */
export async function readLaunchTerms(ctx: Ctx, mcpToolNames: string[] = [], now: () => Date = () => new Date()): Promise<LaunchTerms> {
  const blockNumber = await ctx.client.getBlockNumber();
  const reads = launchTermsReads();
  const res = await ctx.client.multicall({
    contracts: reads.map((r) => ({ address: r.address, abi: r.abi, functionName: r.functionName, args: r.args })) as never,
    blockNumber,
    allowFailure: true,
  });
  // The launch implementation's own constant needs the implementation address from the read above.
  const implIdx = reads.findIndex((r) => r.key === 'launchImplementation');
  const implRes = res[implIdx] as { status: string; result?: unknown };
  let implRead: Read | null = null;
  let implOut: { status: string; result?: unknown } | null = null;
  if (implRes?.status === 'success' && typeof implRes.result === 'string') {
    implRead = { key: 'creatorPayoutWalletDelay', address: getAddress(implRes.result), abi: launchImplTermsAbi, functionName: 'PAYOUT_WALLET_DELAY', contractName: 'PolydashLaunch (implementation)' };
    const r2 = await ctx.client.multicall({
      contracts: [{ address: implRead.address, abi: launchImplTermsAbi, functionName: 'PAYOUT_WALLET_DELAY' }] as never,
      blockNumber,
      allowFailure: true,
    });
    implOut = r2[0] as { status: string; result?: unknown };
  }

  const raw: Record<string, { read: Read; ok: boolean; v: unknown }> = {};
  reads.forEach((r, i) => {
    const o = res[i] as { status: string; result?: unknown };
    raw[r.key] = { read: r, ok: o?.status === 'success', v: o?.result };
  });
  if (implRead) raw[implRead.key] = { read: implRead, ok: implOut?.status === 'success', v: implOut?.result };

  const bn = blockNumber.toString();
  const src = (r: Read): OnchainSource => ({
    type: 'onchain', chainId: CHAIN_ID, contract: r.address, contractName: r.contractName, function: sig(r), blockNumber: bn,
    explorerUrl: explorerAddressUrl(r.address), verifiedSourceUrl: `${SOURCIFY_REPO}/${r.address}`,
  });
  let partial = false;
  const field = (key: string, unit: string, fmt: (v: bigint | boolean | string) => { value: string | number | boolean; display?: string }, note?: string): TermField => {
    const x = raw[key];
    if (!x) {
      partial = true;
      return { value: null, unit, status: 'unavailable', note: 'Not read: the launch implementation address could not be read.', source: { type: 'not-on-chain', reason: 'dependent read failed', codePath: 'PolydashFactory.launchImplementation()' } };
    }
    if (!x.ok) {
      partial = true;
      return { value: null, unit, status: 'unavailable', note: 'The on-chain read failed at this block. No value is substituted.', source: src(x.read) };
    }
    const out = fmt(x.v as bigint | boolean | string);
    return { ...out, unit, ...(note ? { note } : {}), source: src(x.read) };
  };
  const bps = (v: bigint | boolean | string) => ({ value: Number(v), display: bpsDisplay(v as bigint) });
  const wei = (v: bigint | boolean | string) => ({ value: (v as bigint).toString(), display: `${formatEther(v as bigint)} ETH` });
  const tokens = (v: bigint | boolean | string) => ({ value: (v as bigint).toString(), display: `${formatEther(v as bigint)} tokens` });
  const secs = (v: bigint | boolean | string) => ({ value: Number(v), display: secDisplay(v as bigint) });
  const count = (v: bigint | boolean | string) => ({ value: Number(v) });
  const addr = (v: bigint | boolean | string) => ({ value: getAddress(v as string) });
  const flag = (v: bigint | boolean | string) => ({ value: Boolean(v) });

  const F = ADDR.launchFactories[0].factory;
  const H = ADDR.launchFactories[0].hook;
  const factorySrc = `${SOURCIFY_REPO}/${F}`;
  const hookSrc = `${SOURCIFY_REPO}/${H}`;
  const code = (reason: string, codePath: string, contract: Address, verifiedSourceUrl: string): CodeSource => ({ type: 'not-on-chain', reason, codePath, contract, verifiedSourceUrl });

  const gm = raw.graduationMode;
  const modeName = gm?.ok ? (Number(gm.v) === 0 ? 'eth_raised' : Number(gm.v) === 1 ? 'market_cap' : `unknown_${String(gm.v)}`) : null;

  const fields: Record<string, TermField> = {
    // --- creation
    creationFee: {
      value: '0', unit: 'wei', display: '0 ETH (gas only; an optional creator buy at launch is the creator\'s own purchase)',
      source: code('No getter: createLaunch has no creation fee. msg.value must equal devBuyEth, which is spent on the creator\'s own buy.', 'src/PolydashFactory.sol createLaunch(): `msg.value != p.devBuyEth` reverts InvalidParams; no fee is deducted', F, factorySrc),
    },
    maxLaunchDelay: field('maxLaunchDelay', 'seconds', secs, 'Longest optional pre-launch commitment window.'),
    defaultTotalSupply: field('defaultTotalSupply', 'token base units (18 decimals)', tokens),
    minTotalSupply: field('minTotalSupply', 'token base units (18 decimals)', tokens),
    maxTotalSupply: field('maxTotalSupply', 'token base units (18 decimals)', tokens),
    // --- bonding curve
    bondingCurveType: {
      value: 'constant-product virtual AMM priced in ETH', unit: 'text',
      source: code('Curve shape is contract logic, not a stored value.', 'src/PolydashLaunch.sol (contract header) and src/libraries/BondingCurveMath.sol tokensOutForEthIn()', F, factorySrc),
    },
    curveSupplyBps: field('curveSupplyBps', 'bps of total supply', bps, 'Share of supply sold on the curve. The rest is reserved for graduation liquidity; any unused part is burned at graduation.'),
    defaultVirtualEth: field('defaultVirtualEth', 'wei', wei, 'Virtual ETH reserve that sets the starting curve price when the creator does not pick one.'),
    minVirtualEth: field('minVirtualEth', 'wei', wei),
    maxVirtualEth: field('maxVirtualEth', 'wei', wei),
    // --- fees
    platformFeeBps: field('platformFeeBps', 'bps of gross ETH per trade', bps, 'Charged on bonding-curve trades. The verified source has no setter for it.'),
    graduatedPoolPlatformFeeBps: field('hookPlatformFeeBps', 'bps of gross ETH per swap', bps, 'Charged by the Uniswap V4 hook on every swap in the graduated pool.'),
    defaultCreatorFeeBps: field('defaultCreatorFeeBps', 'bps of gross ETH per trade', bps, 'UI default. The creator sets 0 to the maximum at launch; it is fixed for that launch afterwards.'),
    maxCreatorFeeBps: field('maxCreatorFeeBps', 'bps of gross ETH per trade', bps, 'Upper bound on the creator fee, on the curve and in the graduated pool.'),
    creatorShareOfCreatorFee: {
      value: 10000, unit: 'bps of the creator fee', display: '100% of the creator fee goes to the creator payout wallet',
      source: code('Fee routing is contract logic, not a stored value.', 'src/PolydashLaunch.sol claimCreatorFees() pays creatorFeesAccrued only to creatorPayoutWallet; src/PolydashHook.sol accrues creatorFeesAccrued per pool', F, factorySrc),
    },
    tradingFeeTotal: {
      value: 'platformFeeBps + creatorFeeBps', unit: 'bps of gross ETH per trade',
      display: 'platform fee plus the launch\'s creator fee (per launch, 0 to maxCreatorFeeBps); plus the anti-sniper surplus on public buys in the opening minutes of trading',
      source: code('The total depends on each launch\'s creator fee. Read a specific launch with currentBuyFeeBps().', 'src/PolydashLaunch.sol currentBuyFeeBps() = PLATFORM_FEE_BPS + creatorFeeBps + currentSniperSurplusBps()', F, factorySrc),
    },
    feeCurrency: {
      value: 'ETH', unit: 'text', display: 'All fees are taken in ETH, never in the launched token',
      source: code('Contract logic.', 'src/libraries/FeeMath.sol split(); src/PolydashHook.sol contract header (fees always in ETH)', H, hookSrc),
    },
    platformFeeWallet: field('platformFeeWallet', 'address', addr),
    platformFeeWalletDelay: field('platformFeeWalletDelay', 'seconds', secs, 'Timelock on changing the platform fee wallet.'),
    creatorPayoutWalletDelay: field('creatorPayoutWalletDelay', 'seconds', secs, 'Timelock on a creator changing their payout wallet.'),
    buybackEnabled: field('buybackEnabled', 'boolean', flag, 'Whether part of collected platform fees is routed to a buyback contract.'),
    buybackBps: field('buybackBps', 'bps of collected platform fees', bps),
    buybackContract: field('buybackContract', 'address', addr),
    // --- graduation
    graduationMode: field('graduationMode', 'enum', (v) => ({ value: Number(v), display: Number(v) === 0 ? 'eth_raised' : Number(v) === 1 ? 'market_cap' : `unknown (${String(v)})` }), '0 = graduate when net ETH raised reaches graduationEthTarget; 1 = graduate at a market-cap target.'),
    graduationEthTarget: field('graduationEthTarget', 'wei', wei, 'Used when graduationMode is eth_raised.'),
    graduationMarketCapTarget: field('graduationMarketCapTarget', 'wei', wei, 'Used when graduationMode is market_cap.'),
    graduationThresholdDefaultLaunch: field('defaultGraduationThreshold', 'wei', wei, 'Net ETH raised at which a launch with default supply and virtual ETH graduates.'),
    graduationDestination: {
      value: 'Uniswap V4', unit: 'text', display: 'ETH/token full-range Uniswap V4 pool created by the Polypad hook',
      source: code('Destination is contract logic. The pool manager address is in graduatedPoolManager.', 'src/PolydashLaunch.sol _graduate() -> PolydashHook.deployGraduatedPool()', H, hookSrc),
    },
    graduatedPoolManager: field('graduatedPoolManager', 'address', addr, `Expected Uniswap V4 PoolManager on Robinhood Chain: ${ADDR.poolManager}.`),
    graduatedPoolLpFee: field('graduatedPoolLpFee', 'hundredths of a bip (Uniswap V4 LP fee units)', (v) => ({ value: Number(v) })),
    graduatedPoolTickSpacing: field('graduatedPoolTickSpacing', 'ticks', (v) => ({ value: Number(v) })),
    lpTreatment: {
      value: 'locked', unit: 'text', display: 'Graduation liquidity is owned by the hook contract with no removal code path',
      note: 'Curve ETH plus any anti-sniper surplus and a price-matched token amount are added as one full-range position.',
      source: code('No getter states this; it follows from the code. Per-pool locked liquidity is readable with PolydashHook.lockedLiquidity(poolId).', 'src/PolydashHook.sol contract header ("There is no code path that removes liquidity") and deployGraduatedPool(); src/PolydashLaunch.sol _graduate()', H, hookSrc),
    },
    unsoldTokensAtGraduation: {
      value: 'burned', unit: 'text', display: 'Tokens not needed for the graduation position are burned',
      source: code('Contract logic.', 'src/PolydashLaunch.sol _graduate(): `PolydashToken(token).burn(toBurn)`', F, factorySrc),
    },
    // --- anti-snipe
    antiSniperFeeBps: field('antiSniperFeeBps', 'bps', bps, 'Anti-sniper level when trading opens. On public buys the surplus is this level minus the creator fee (never below 0), in addition to platform + creator fee; it decays linearly to 0 over antiSniperFeeDuration and is added to graduation liquidity, not paid to anyone. Source: PolydashLaunch.currentSniperSurplusBps().'),
    antiSniperFeeDuration: field('antiSniperFeeDuration', 'seconds', secs, 'Decay window for the anti-sniper surplus.'),
    antiSniperCapBlocks: field('antiSniperCapBlocks', 'blocks', count, 'Blocks after trading opens during which the per-wallet buy cap applies.'),
    antiSniperCapBps: field('antiSniperCapBps', 'bps of total supply per wallet', bps, 'Max-buy: per-wallet cap for antiSniperCapBlocks blocks after trading opens.'),
    maxAntiSniperFeeBps: field('maxAntiSniperFeeBps', 'bps', bps, 'Contract bound on antiSniperFeeBps.'),
    maxAntiSniperFeeDuration: field('maxAntiSniperFeeDuration', 'seconds', secs, 'Contract bound on antiSniperFeeDuration.'),
    maxAntiSniperCapBlocks: field('maxAntiSniperCapBlocks', 'blocks', count, 'Contract bound on antiSniperCapBlocks.'),
    postGraduationSellFeeBps: field('postGraduationSellFeeBps', 'bps', bps, 'Extra fee on sells in the graduated pool for postGraduationSellFeeDuration after graduation. 0 means off.'),
    postGraduationSellFeeDuration: field('postGraduationSellFeeDuration', 'seconds', secs),
    // --- contracts and counts
    hook: field('hook', 'address', addr, 'Hook that new launches are bound to.'),
    hookFactory: field('hookFactory', 'address', addr, 'Factory the hook accepts graduations from.'),
    launchImplementation: field('launchImplementation', 'address', addr, 'EIP-1167 clone target for each launch.'),
    factoryOwner: field('factoryOwner', 'address', addr, 'Can change the configurable values above for future launches only; a live launch keeps the values it was created with.'),
    launchCount: field('launchCount', 'launches', count, 'Launches created through the current factory.'),
    earlierFactoryLaunchCount: field('earlierFactoryLaunchCount', 'launches', count, `Launches created through the earlier factory ${ADDR.launchFactories[1].factory}.`),
  };

  const launchTool = mcpToolNames.includes('polypad_prepare_token_launch');
  const generatedAt = now().toISOString();
  return {
    schema: LAUNCH_TERMS_SCHEMA,
    name: 'Polypad',
    description: 'Token launchpad on Robinhood Chain: bonding-curve launches that graduate to a Uniswap V4 pool. Non-custodial; every transaction is signed by the user.',
    url: SITE_ORIGIN,
    chain: CHAIN_NAME,
    chainId: CHAIN_ID,
    generatedAt,
    blockNumber: bn,
    cacheTtlSeconds: LAUNCH_TERMS_TTL_MS / 1000,
    partial,
    contracts: {
      launchFactory: { address: F, explorerUrl: explorerAddressUrl(F), verifiedSourceUrl: factorySrc },
      hook: { address: H, explorerUrl: explorerAddressUrl(H), verifiedSourceUrl: hookSrc },
      earlierLaunchFactory: { address: ADDR.launchFactories[1].factory, hook: ADDR.launchFactories[1].hook, note: 'Earlier launches stay bound to this factory and hook. Terms above are for new launches on the current factory.' },
    },
    summary: {
      graduationMode: modeName,
      platformFee: fields.platformFeeBps.display ?? null,
      creatorFeeRange: fields.maxCreatorFeeBps.display ? `0% to ${fields.maxCreatorFeeBps.display}, set by the creator` : null,
      graduationThresholdDefaultLaunch: fields.graduationThresholdDefaultLaunch.display ?? null,
      graduationDestination: 'Uniswap V4',
      lp: 'locked (no removal code path)',
      creationFee: '0 ETH plus gas',
    },
    mcp: {
      launchSupport: launchTool,
      endpoint: `${SITE_ORIGIN}/api/mcp`,
      launchTool: launchTool ? 'polypad_prepare_token_launch' : null,
      termsTool: mcpToolNames.includes('polypad_get_launch_terms') ? 'polypad_get_launch_terms' : null,
      note: 'Prepare tools return unsigned transactions. The user signs in their own wallet; Polypad never holds keys.',
      source: { type: 'not-on-chain', reason: 'Derived from the live MCP tool registry at request time.', codePath: 'lib/agents-api/v2/tools.ts visibleTools()' },
    },
    fields,
    disclaimer: `No formal third-party review. Contract sources are verified on Sourcify. Values describe contract parameters at the block shown; they are not a price, return, or performance claim.`,
  };
}

/** Cached entry point for the route and the MCP tool. */
export async function launchTerms(ctx: Ctx, mcpToolNames: string[] = []): Promise<LaunchTerms> {
  return cached(ctx, `launch-terms:${mcpToolNames.length}`, LAUNCH_TERMS_TTL_MS, () => readLaunchTerms(ctx, mcpToolNames));
}
