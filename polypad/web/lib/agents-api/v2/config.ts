/**
 * Polypad agent API v2: constants.
 *
 * Every address here is already recorded in deployments/robinhood-chain.json or docs/DEPLOYMENTS.md,
 * except the Uniswap entries, which come from Uniswap's published Robinhood Chain deployment list.
 * Nothing in this folder reads a private key. The API only returns unsigned transactions.
 */
import { getAddress } from 'viem';

export const API_VERSION = 'v2';
export const CHAIN_ID = 4663;
export const CHAIN_NAME = 'Robinhood Chain';
export const SITE_ORIGIN = 'https://polypad.family';
export const EXPLORER = 'https://robinhoodchain.blockscout.com';
/** Arbitrum One (42161) — Polypad's second chain (Phase 0, Nov 30, 2026). */
export const ARBITRUM_CHAIN_ID = 42161;
export const ARBITRUM_CHAIN_NAME = 'Arbitrum One';
export const ARBITRUM_EXPLORER = 'https://arbiscan.io';
export const NATIVE = '0x0000000000000000000000000000000000000000' as const;

const a = (v: string) => getAddress(v);

export const ADDR = {
  weth: a('0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73'),
  polydashToken: a('0x319525528f42167eF7fC18b77b889958080568e4'),
  /** Launch factories: newest listed at the top. Each launch is bound to the hook of the factory that created it. */
  launchFactories: [
    { id: 'current', factory: a('0xfDfD0A095966c8B56639f7eAa13f4B0188Fc08c2'), hook: a('0x4d3066bBfF889023def912D2fDe36c44357fA0cC') },
    { id: 'earlier', factory: a('0x2C84cFCD8d283EF750E09Fbed735d67F67845dB2'), hook: a('0x04990E6671C98e1B43034E52366Af11396d960CC') },
  ] as const,
  /** Fund factories. All share the same createFund(Params) shape except Phase 1a/2, which are not creatable here. */
  fundFactories: [
    { id: 'phase6', label: 'Tokenized Funds V2 (Phase 6)', factory: a('0xe50Da719947E83f316977d9c425DF95672E7B27e'), creatable: true },
    { id: 'phase3', label: 'Tokenized Funds Phase 3', factory: a('0xb9BA453677A6b2C49290CfD4D0713502Ec6bF82B'), creatable: true },
    { id: 'phase2', label: 'Tokenized Funds Phase 2', factory: a('0xd3c6ae470c25989cC8d2876c1855fB570B98894E'), creatable: false },
    { id: 'phase1a', label: 'Tokenized Funds Phase 1a', factory: a('0x6c0094BA60DaA0467Daf81f4D576d74DD3a08878'), creatable: false },
    { id: 'v3', label: 'Tokenized Funds V3', factory: a('0xB5251BaC3CFE2A057B7703D4477Bf80f10B8154B'), creatable: true },
  ] as const,
  strategyTemplates: a('0xb2a958a9779E02764dE006C8aeEbc36174E2E3Ba'),
  fundAllowlist: a('0x7A42Dc64f77711EA20d163eFB1B9FaCCC2cA2c19'),
  nftFactory: a('0x297c232F2EBCbB4e3Cd0b97167a971fF795EDdDd'),
  nftCurveFactory: a('0x8bdb1d8Db9aeC18bB464F719d5Bd97cFf8F1Ee94'),
  nftMarket: a('0x4Ff1d0E3Aa767C05b2D9983e14dDbC243CB0120A'),
  stakingFactoryV2: a('0x904b8F5d95B593b5F4a6Dbb116b58e1d5CBe93f0'),
  vestingFactory: a('0xbbF618395E6C7ac0E9AC6dBEC26BA8cd160d7022'),
  bondFactory: a('0x876170251e30F99E27119AF0e90648A88D508f97'),
  /** Uniswap deployment on Robinhood Chain (docs.uniswap.org/contracts/v4/deployments). */
  poolManager: a('0x8366a39CC670B4001A1121B8F6A443A643e40951'),
  universalRouter: a('0x8876789976decbfcbbbe364623c63652db8c0904'),
  v4Quoter: a('0x8dc178efb8111bb0973dd9d722ebeff267c98f94'),
  stateView: a('0xf3334192d15450cdd385c8b70e03f9a6bd9e673b'),
  permit2: a('0x000000000022D473030F116dDEE9F6B43aC78BA3'),
  /** Fee wallet. The API never builds a transaction from it and never signs with it. */
  feeWallet: a('0x9a21c75aC263cC43125E70200636f6397f8776d0'),
  /** Longbow lending on Morpho Blue (Robinhood Chain). Verified on-chain Nov 28, 2026. */
  morpho: a('0x9D53d5E3bd5E8d4Cbfa6DB1ca238AEA02E651010'),
  bundler3: a('0x6478e9393d4C5bB4d53ee881d1DE78786A0344a6'),
  usdg: a('0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168'),
  bowToken: a('0x451b42a15100c340ca12f7c66de06fac5ea2d751'),
  bowStaking: a('0xeba502e1177f5fad9432c2deb273569d8381e01a'),
  rebateDistributor: a('0x23e99d72e24dc538c955b9bade710d2ce3a7fca4'),
} as const;

export const POOL_TICK_SPACING = 200;
export const POOL_LP_FEE = 0;

/** Launch phases as the contract enum reports them. */
export const PHASE_NAME: Record<number, string> = {
  0: 'uninitialized',
  1: 'commit_window',
  2: 'processing_commitments',
  3: 'trading',
  4: 'graduated',
};
export const FUND_STATUS: Record<number, string> = { 0: 'raising', 1: 'raise_closed', 2: 'investing', 3: 'failed' };

export const LIMITS = {
  defaultSlippageBps: 100,
  maxSlippageBps: 1000,
  /** Above this a buy or mint needs confirmLarge: true. */
  confirmLargeWei: 10n ** 18n,
  /** Hard cap for one prepared action. */
  maxActionWei: 25n * 10n ** 18n,
  minCommitWei: 10n ** 14n,
  maxBodyBytes: 16_384,
  /** Requests per window per client IP. */
  rate: {
    read: { limit: 120, windowMs: 60_000 },
    prepare: { limit: 30, windowMs: 60_000 },
    perWalletPrepare: { limit: 12, windowMs: 60_000 },
    intent: { limit: 40, windowMs: 60_000 },
  },
  /**
   * Pro (keyed) limits: 10x the free limits — decided by Jon Nov 18, 2026 ("Pro free while
   * growing"). A Pro key buys more calls per minute, never bigger transactions: the 25 ETH
   * per-action cap and the 1 ETH confirmLarge rule do not change. Note: the keys design doc
   * proposed keeping per-wallet prepares at 12/min for Pro; the approved 10x numbers make it
   * 120/min, and the approved numbers win.
   */
  ratePro: {
    read: { limit: 1200, windowMs: 60_000 },
    prepare: { limit: 300, windowMs: 60_000 },
    perWalletPrepare: { limit: 120, windowMs: 60_000 },
    intent: { limit: 400, windowMs: 60_000 },
  },
  listMax: 50,
  deadlineSeconds: 20 * 60,
} as const;

export const DEFAULT_REF = 'grok';
export const ATTRIBUTION_CODES = ['polypad', 'grok'] as const;

export const WORDING = {
  notAudited: 'Not audited.',
  scan: 'Scans are not audits.',
} as const;

export function rpcUrl(): string {
  return process.env.POLYPAD_RPC_URL?.trim() || process.env.NEXT_PUBLIC_RPC_URL?.trim() || 'https://rpc.mainnet.chain.robinhood.com';
}

/**
 * Arbitrum RPC. Public endpoints verified live Nov 30, 2026 (arb1.arbitrum.io,
 * arbitrum-one.publicnode.com, arbitrum.drpc.org). Override with ARBITRUM_RPC_URL
 * (server) or NEXT_PUBLIC_ARBITRUM_RPC_URL (client build). arb1 is the default:
 * publicnode gates older receipt lookups behind a token, which breaks
 * tx-status reads.
 */
export function arbitrumRpcUrl(): string {
  return (
    process.env.ARBITRUM_RPC_URL?.trim() ||
    process.env.NEXT_PUBLIC_ARBITRUM_RPC_URL?.trim() ||
    'https://arb1.arbitrum.io/rpc'
  );
}

export function arbitrumExplorerUrl(): string {
  return process.env.NEXT_PUBLIC_ARBITRUM_EXPLORER_URL?.trim() || ARBITRUM_EXPLORER;
}

/**
 * Arbitrum fund deployment (Phase 4, Nov 30, 2026) — NOT YET DEPLOYED.
 * The fund factory, templates registry, and allowlist have no Arbitrum
 * addresses until the Phase 4 deploy package runs (see
 * arbitrum-phase4-funds-build-2026-11-30.md). Every fund handler treats
 * nulls as "not deployed": reads return an honest empty state and prepares
 * refuse — never a transaction to an address that does not exist. When the
 * deploy lands, fill these three addresses in and the chain-aware fund
 * tools, the /sign page fund links, and the fund pages light up on
 * Arbitrum with no other code change.
 */
export const ARBITRUM_FUND_DEPLOY = {
  fundFactoryPhase6: null as `0x${string}` | null,
  strategyTemplates: null as `0x${string}` | null,
  fundAllowlist: null as `0x${string}` | null,
} as const;

/** Lower bound for future Arbitrum fund log scans (block at verification, Nov 30, 2026). */
export const ARBITRUM_FIRST_BLOCK = 529_015_389n;

/**
 * Arbitrum agent-wallet deployment (Phase 6) — DEPLOYED LIVE Nov 30, 2026
 * (~21:25 PST, Jon broadcast from his computer; 6 txs, ~0.00015 ETH).
 * The v2 factory, session-key module, 4337 module, and paymaster are live
 * on Arbitrum One (42161), verified on-chain by Atlas Nov 30: factory
 * config (singleton, module, 4337, identity, USDG, paymaster) all correct,
 * paymaster points at the new factory, active=false, caps 0.0005/0.002 ETH,
 * paymaster owner transferred to 0x9a21c75aC263cC43125E70200636f6397f8776d0
 * (same as Hood's paymaster owner). The paymaster deploys UNFUNDED and
 * INACTIVE (same rule as Hood) — funding it needs Jon's explicit go-ahead.
 * Note: Jon's build used solc 0.8.38 (Hood used 0.8.30), so the ModuleV2
 * runtime differs from Hood's (same source, newer compiler) — see
 * arbitrum-phase6-agent-wallets-build-2026-11-30.md. The Safe v1.3.0
 * singleton, proxy factory, EntryPoint v0.7, and ERC-8004 Identity registry
 * already exist on Arbitrum and live in CHAIN_ADDRESSES[42161] below.
 */
export const ARBITRUM_AGENT_WALLET_DEPLOY = {
  factoryV2: '0x50658989D62971F121B24626384BDFcbEAa72C3a' as `0x${string}`,
  moduleV2: '0x92F77eD424Fa6f3b6300E5B949780CC72589B06a' as `0x${string}`,
  agent4337Module: '0x6b3d7D96e2ECF30bCe0fE7139c81bAb3bDaaE2D3' as `0x${string}`,
  paymaster: '0xA99A794f5dC091e49e6B243971d1CDaa7ae5B935' as `0x${string}`,
} as const;

/** Lower bound for future Arbitrum agent-wallet log scans (block at verification, Nov 30, 2026). */
export const ARBITRUM_AGENT_WALLET_FIRST_BLOCK = 529_026_517n;

/**
 * Per-chain address maps. Hood lives in ADDR above (unchanged); Arbitrum
 * entries are the verified addresses from the Nov 30 expansion plan —
 * Uniswap V4 deployment list, Circle (USDC), Paxos (USDG), Arbitrum docs
 * (WETH, ARB, USDT0), Morpho docs (Blue). Nothing here is a Polypad
 * deployment: funds, staking, and agent wallets are Hood-only until their
 * own phases redeploy them.
 */
export const CHAIN_ADDRESSES = {
  [ARBITRUM_CHAIN_ID]: {
    weth: a('0x82aF49447D8a07e3bd95BD0d56f35241523fBab1'),
    usdc: a('0xaf88d065e77c8cC2239327C5EDb3A432268e5831'),
    usdt0: a('0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9'),
    usdg: a('0x004B506865409877C9fA29bfb1ebA929984B9bbC'),
    arb: a('0x912CE59144191C1204E64559FE8253a0e49E6548'),
    /** Uniswap V4 on Arbitrum One (docs.uniswap.org/contracts/v4/deployments). */
    poolManager: a('0x360e68faccca8ca495c1b759fd9eee466db9fb32'),
    stateView: a('0x76fd297e2d437cd7f76d50f01afe6160f86e9990'),
    v4Quoter: a('0x3972c00f7ed4885e145823eb7c655375d275a1c5'),
    positionManager: a('0xd88f38f930b7952f2db2432cb002e7abbf3dd869'),
    universalRouter: a('0xa51afafe0263b40edaef0df8781ea9aa03e381a3'),
    permit2: a('0x000000000022D473030F116dDEE9F6B43aC78BA3'),
    /** Morpho Blue on Arbitrum (docs.morpho.org). No Longbow on Arbitrum — Longbow is Hood-only. */
    morpho: a('0x6c247b1F6182318877311737BaC0844bAa518F5e'),
    /**
     * Morpho Bundler3 on Arbitrum — VERIFIED Nov 30, 2026: identical
     * bytecode to the Hood Bundler3 (1,547 bytes, same code hash), same
     * empty-multicall revert, Arbiscan labels it "Morpho: Bundler3".
     * Recorded for the future multiply design + Warden review; no Phase 5
     * prepare uses it (direct Morpho calls need no bundler).
     */
    bundler3: a('0x1FA4431bC113D308beE1d46B0e98Cb805FB48C13'),
    /**
     * Morpho BlueBundlesV1 on Arbitrum — from docs.morpho.org addresses
     * page (arbiscan link); 18,095 bytes of code, verified live Nov 30,
     * 2026. The successor to Bundler3 for Blue flows. Not used by any
     * Phase 5 prepare; recorded for the Warden package.
     */
    blueBundlesV1: a('0x30a388A64b99192702a83D2CA9B95D79702afbf2'),
    /** Safe v1.3.0 singleton + proxy factory + ERC-4337 EntryPoint v0.7 (verified on-chain Nov 30). */
    safeSingleton: a('0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552'),
    safeProxyFactory: a('0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67'),
    entryPoint: a('0x0000000071727De22E5E9d8BAf0edAc6f37da032'),
  },
} as const;

export function siteOrigin(): string {
  const raw = process.env.POLYPAD_SITE_ORIGIN?.trim();
  return raw && /^https:\/\/[a-z0-9.-]+$/i.test(raw) ? raw : SITE_ORIGIN;
}

/** Lower bound for log scans: before any Polypad contract existed on Robinhood Chain. */
export const CHAIN_FIRST_BLOCK = 85_000_000n;
