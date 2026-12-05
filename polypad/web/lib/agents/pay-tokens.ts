/**
 * Pay-token allowlist — the single source of truth for agent pay
 * (tool, /agents/pay page, and the /sign link parser all read this
 * one table, so the page can never offer a token the tool refuses).
 *
 * Client-safe: no imports, no server code — the page and the signing
 * link parser import it directly. The tool (lib/agents-api/v2/pay-agent.ts)
 * imports it too; the per-token-cap enforcement lives there, not here.
 *
 * Hood (4663): USDG + POLYDASH + the fund-allowlist tokens with a live
 * price. Arbitrum (42161): USDG only — the fund tokens are Hood-only
 * (POLYDASH has no bridge and no Arbitrum pool, Jon's call).
 *
 * Two cap shapes:
 *   - Static caps (USDG, POLYDASH): maxPerPayment / confirmLarge in base
 *     units, unchanged from the Dec 2 any-token build. POLYDASH keeps its
 *     1,000,000 / 100,000 caps because they match the pilot's live daily
 *     cap — a $25,000-worth cap would be ~89B POLYDASH and wrong.
 *   - USD caps (the 51 fund tokens): maxPerPaymentUsd 25,000 /
 *     confirmLargeUsd 1,000 — resolved to base units at the token's LIVE
 *     DexScreener price at prepare time. No price, no payment: a token
 *     whose price cannot be read is refused (price_unavailable), never
 *     guessed. The price is read live at prepare time, so the cap tracks
 *     the market; the response carries the price and the USD value.
 *
 * How a token gets in: it must be on the FundAllowlist AND have a live
 * DexScreener price on Robinhood Chain at verification time. The 51 rows
 * below were verified live Dec 4, 2026 (allowlist read from
 * /api/funds/allowlist, prices from the DexScreener token endpoint,
 * decimals + symbols read on-chain). RNJ is NOT in the list: DexScreener
 * returns no price for it, so it has no USD cap to enforce against.
 * Re-verify the list when the allowlist changes — a token removed from
 * the allowlist must be removed here too.
 *
 * Copycat rule (Dec 2, unchanged): a token is accepted by symbol or by
 * contract address ONLY when it matches a row here. An arbitrary address
 * is never accepted, so a lookalike token cannot be smuggled in.
 */

export type PayTokenDef = {
  symbol: string;
  name: string;
  address: `0x${string}`;
  decimals: number;
  /** Static per-payment cap, base units (USDG / POLYDASH only). */
  maxPerPayment?: bigint;
  /** Static confirmLarge threshold, base units (USDG / POLYDASH only). */
  confirmLarge?: bigint;
  /** USD-denominated per-payment cap, resolved live at prepare time. */
  maxPerPaymentUsd?: number;
  /** USD-denominated confirmLarge threshold, resolved live at prepare time. */
  confirmLargeUsd?: number;
};

/** USDG cap per payment (6 decimals) + confirmLarge threshold. */
export const PAY_AGENT_USDG_MAX = 25_000n * 10n ** 6n;
export const PAY_AGENT_USDG_CONFIRM = 1_000n * 10n ** 6n;
export const PAY_AGENT_USDG_DECIMALS = 6;

/** Per-payment cap + confirmLarge threshold, in USD, for a USD-capped token. */
export const PAY_AGENT_USD_MAX_PER_PAYMENT = 25_000;
export const PAY_AGENT_USD_CONFIRM_LARGE = 1_000;

export const PAY_TOKENS: Record<number, PayTokenDef[]> = {
  [4663]: [
    { symbol: 'USDG', name: 'USDG', address: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', decimals: 6, maxPerPayment: PAY_AGENT_USDG_MAX, confirmLarge: PAY_AGENT_USDG_CONFIRM },
    { symbol: 'POLYDASH', name: 'Polydash', address: '0x319525528f42167eF7fC18b77b889958080568e4', decimals: 18, maxPerPayment: 1_000_000n * 10n ** 18n, confirmLarge: 100_000n * 10n ** 18n },
  { symbol: 'PONS', name: 'Pons', address: '0x39dBED3a2bd333467115dE45665cC57F813C4571', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.08083 (30 Hood pairs, 24h vol $8723244) — verified Dec 4, 2026
  { symbol: 'CASHCAT', name: 'Cash Cat', address: '0x020bfC650A365f8BB26819deAAbF3E21291018b4', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.04586 (30 Hood pairs, 24h vol $5343954) — verified Dec 4, 2026
  { symbol: 'WALLET', name: 'Robinhood Wallet', address: '0x0339f5459FC690aC85F1782e15782A151b4A9E1b', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.009063 (16 Hood pairs, 24h vol $135196) — verified Dec 4, 2026
  { symbol: 'PIPEDOG', name: 'pipedog', address: '0x5Cb6F181081301b44905F3ae15419112ecaBd8A6', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.00007337 (6 Hood pairs, 24h vol $39935) — verified Dec 4, 2026
  { symbol: 'TIBBIR', name: 'Ribbita', address: '0x4db7374E966097be94C6680d49156D580F097Bbf', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.1022 (5 Hood pairs, 24h vol $608943) — verified Dec 4, 2026
  { symbol: 'TORCH', name: 'Torch', address: '0x000050E18ffa3F8F7aD170Eb9CeF160eb3Ed1111', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.001846 (10 Hood pairs, 24h vol $91685) — verified Dec 4, 2026
  { symbol: 'FOBO', name: 'FOBO', address: '0x000DE658153f47f23e92973C8EB1e89762703676', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.001403 (10 Hood pairs, 24h vol $19317) — verified Dec 4, 2026
  { symbol: 'ORBIO', name: 'Orbio.so', address: '0xAa07A0e9209e16aC99708C3EC70159c6eF3128A3', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.01071 (30 Hood pairs, 24h vol $434934) — verified Dec 4, 2026
  { symbol: 'HMM', name: 'Thinking Cat', address: '0x7FE995a80075dF3Dc8Ae11A9b82c7FE4202CD87f', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.002891 (25 Hood pairs, 24h vol $498573) — verified Dec 4, 2026
  { symbol: 'DELTA', name: 'Delta', address: '0xe8ffd7e24187F72afB08d75B1bb13088A989a791', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.001998 (23 Hood pairs, 24h vol $155687) — verified Dec 4, 2026
  { symbol: 'BOW', name: 'Longbow', address: '0x451b42A15100C340CA12F7c66DE06fac5EA2D751', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.002398 (14 Hood pairs, 24h vol $121628) — verified Dec 4, 2026
  { symbol: 'HOOKR', name: 'Hookr.fun', address: '0x18E674231A58c239Dc7DaeDcffE15Ec3A24cff5c', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.005175 (30 Hood pairs, 24h vol $444903) — verified Dec 4, 2026
  { symbol: 'FRONG', name: 'frong', address: '0x6245e67affA44a23077f0Ea7f981a8DC743a0c47', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.001431 (23 Hood pairs, 24h vol $122846) — verified Dec 4, 2026
  { symbol: 'AI', name: 'Artificial Inu', address: '0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.01389 (30 Hood pairs, 24h vol $1222849) — verified Dec 4, 2026
  { symbol: 'Index', name: 'The Index', address: '0x56910D4409F3a0C78C64DD8D0545FF0705389870', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.003791 (23 Hood pairs, 24h vol $112581) — verified Dec 4, 2026
  { symbol: 'ROBINCAT', name: 'ROBINCAT', address: '0xded852De9fe9bA9b6f27f39e8e81CF851A5C79cc', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.0006267 (12 Hood pairs, 24h vol $18446) — verified Dec 4, 2026
  { symbol: 'UP', name: 'up', address: '0x57C0E45cB534413D1C20A4240955d6bB250BB4F1', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.08055 (18 Hood pairs, 24h vol $105729) — verified Dec 4, 2026
  { symbol: 'OAK', name: 'Oak', address: '0x6511c233790Ec10f7d673c64DC82C3F941D57828', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.0003077 (9 Hood pairs, 24h vol $50283) — verified Dec 4, 2026
  { symbol: 'HEY', name: 'Hey Research Lab', address: '0xB33eb16782776b4D738c0Fd643577cb0284Db610', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.0003382 (13 Hood pairs, 24h vol $56722) — verified Dec 4, 2026
  { symbol: 'GIGATENEV', name: 'Giga Tenev', address: '0xC9675fe679C7d4e1b94416F66D61c96127eb964a', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.0002845 (8 Hood pairs, 24h vol $29111) — verified Dec 4, 2026
  { symbol: 'VIRTUAL', name: 'Virtuals Protocol', address: '0xc6911796042b15d7Fa4F6CDe69e245DdCd3d9c31', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.266 (30 Hood pairs, 24h vol $613440) — verified Dec 4, 2026
  { symbol: 'TENDIES', name: 'TENDIES', address: '0x45242320DBB855EeA8Fd36804C6487E10E97FCF9', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.001892 (21 Hood pairs, 24h vol $86120) — verified Dec 4, 2026
  { symbol: 'CHUMP', name: 'Chump Coin', address: '0x0E0d2C89a5a019FE1cF762e5e33187631DACC21B', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.0003006 (6 Hood pairs, 24h vol $60078) — verified Dec 4, 2026
  { symbol: 'JUGGERNAUT', name: 'The Juggernaut', address: '0xD7321801CAae694090694Ff55A9323139F043B88', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.001851 (21 Hood pairs, 24h vol $142559) — verified Dec 4, 2026
  { symbol: 'MOW', name: 'MowCat', address: '0x0B7C6c138dc75622f4200d157B13FB93e6BD94FA', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.2644 (3 Hood pairs, 24h vol $5855172) — verified Dec 4, 2026
  { symbol: 'STONKBROKER', name: 'StonkBroker', address: '0xe934e36A439C94017B64a3FecE66AF12099aBF50', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.002111 (30 Hood pairs, 24h vol $229030) — verified Dec 4, 2026
  { symbol: 'BUN', name: 'Bundle Cat', address: '0x07EBB29a38Fbcb41563817e5E19f2ceC619C90D2', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.008437 (16 Hood pairs, 24h vol $134064) — verified Dec 4, 2026
  { symbol: 'WTH', name: 'what the hook?', address: '0xb8Fa8010833463Aac5595b55B9045479239EfF79', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $6.46 (9 Hood pairs, 24h vol $78802) — verified Dec 4, 2026
  { symbol: 'GAGE', name: 'GAGE', address: '0x7163aE1B5AeA2f09EBc609C52b4dcAc0a7a4bC2d', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.0004215 (6 Hood pairs, 24h vol $73569) — verified Dec 4, 2026
  { symbol: 'FOREVER', name: 'Forever', address: '0xaCC8De336F5D2366FA7334383D8FaB73499F582A', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.0006952 (11 Hood pairs, 24h vol $100214) — verified Dec 4, 2026
  { symbol: 'ZZZ', name: 'ZZZ', address: '0x7dbf38976f6D3b9c529e7D9484A71898B409eE6a', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.003258 (21 Hood pairs, 24h vol $85269) — verified Dec 4, 2026
  { symbol: 'FABLES', name: 'Fables', address: '0xb63d07CEf74bE747231d601bb2FAa6B252c68106', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.009967 (13 Hood pairs, 24h vol $73452) — verified Dec 4, 2026
  { symbol: 'GLDSTN', name: 'Goldstein', address: '0xfCE34D21A92069100E3226638140706cF03a266E', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.005857 (7 Hood pairs, 24h vol $270147) — verified Dec 4, 2026
  { symbol: 'VRAX', name: 'Commander Vrax', address: '0x94641b97010608C3827fB058074889f19868FF33', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.001473 (18 Hood pairs, 24h vol $179099) — verified Dec 4, 2026
  { symbol: 'NET', name: 'NetNet', address: '0xCA9c78Dd337A67F6e0077F65F5E9218719d30eDf', decimals: 9, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $134.51 (23 Hood pairs, 24h vol $548966) — verified Dec 4, 2026
  { symbol: 'PRIORS', name: 'Priors Agents', address: '0xeDBf91223639800BCd5756815CAf908Df3b890bE', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.001712 (8 Hood pairs, 24h vol $139651) — verified Dec 4, 2026
  { symbol: 'PIZZA', name: 'Pizza', address: '0xd086f891229cD123aAdfCAe7C4b40150A80fd9D7', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.0002562 (4 Hood pairs, 24h vol $14165) — verified Dec 4, 2026
  { symbol: 'SLOP', name: 'Slop Cash', address: '0xfeb4E36FA4a2A494FF25ae4a63491e4c584A67AE', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.01009 (1 Hood pairs, 24h vol $4608) — verified Dec 4, 2026
  { symbol: 'STATICS', name: 'Statics', address: '0x2d8d6F4A93AcD7a916A5a654ec8b690bA3B3EAdd', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.001354 (5 Hood pairs, 24h vol $248818) — verified Dec 4, 2026
  { symbol: 'RYFT', name: 'RYFT', address: '0xb0007D59fE4050A1636c2fa19038973d16481337', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.01538 (4 Hood pairs, 24h vol $23264) — verified Dec 4, 2026
  { symbol: 'LOBIN', name: 'LOBIN', address: '0x75d874378AE31b33Ab9e7a40B4dCA96134221111', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.0001172 (1 Hood pairs, 24h vol $3676) — verified Dec 4, 2026
  { symbol: 'PANGEA', name: 'Pangea', address: '0x30de7AE4c9578D110a97367EDe9F7765Cdce06ea', decimals: 9, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.00004789 (15 Hood pairs, 24h vol $57426) — verified Dec 4, 2026
  { symbol: 'RAETO', name: 'Raeto', address: '0x72bE1277E198D0C476869253Cb4E62807e14533c', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.0006582 (7 Hood pairs, 24h vol $76237) — verified Dec 4, 2026
  { symbol: 'HARMONIC', name: 'Harmonic Agent', address: '0xdEe52F2ab639b6942B0d0F0565400b93b7a0fbe5', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.0005306 (3 Hood pairs, 24h vol $19843) — verified Dec 4, 2026
  { symbol: 'TEXEL', name: 'Texel', address: '0x0DdCAb9ae04bDA0c87eCC1640636FA11e8e613E8', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.0001996 (11 Hood pairs, 24h vol $85853) — verified Dec 4, 2026
  { symbol: 'CHOP', name: 'Chop', address: '0x100765a16f42636Bd84EE1e86Bc5107b84bCdBA3', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.000002952 (9 Hood pairs, 24h vol $30707) — verified Dec 4, 2026
  { symbol: 'UPOCH', name: 'Upochtech', address: '0xDAfaa1ed0b9f5746a0CfA2BE80371Cf06A986977', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.0001182 (2 Hood pairs, 24h vol $19172) — verified Dec 4, 2026
  { symbol: 'QHOOKS', name: 'QHOOKS', address: '0x20429Af7cA3b0cE4d99EDBAA0693f26C5df05195', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.0002398 (2 Hood pairs, 24h vol $22877) — verified Dec 4, 2026
  { symbol: 'MORPH', name: 'alphamorph', address: '0x6dbE95076584f869dD09A44131E9A3C13F34D7D6', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.0002443 (5 Hood pairs, 24h vol $23034) — verified Dec 4, 2026
  { symbol: 'HADES', name: 'Hades', address: '0x923D915DdF0FE60C04AdDac68E13F0d5af03164F', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.00008431 (2 Hood pairs, 24h vol $3818) — verified Dec 4, 2026
  { symbol: 'NOMAD', name: 'Nomad', address: '0x14c0a77E792F6C9818888630e95C50Cf3B48C979', decimals: 18, maxPerPaymentUsd: 25_000, confirmLargeUsd: 1_000 }, // live price $0.00002681 (2 Hood pairs, 24h vol $8980) — verified Dec 4, 2026
  ],
  [42161]: [
    { symbol: 'USDG', name: 'USDG', address: '0x004B506865409877C9fA29bfb1ebA929984B9bbC', decimals: 6, maxPerPayment: PAY_AGENT_USDG_MAX, confirmLarge: PAY_AGENT_USDG_CONFIRM },
  ],
};

/** All payable symbols on a chain, for the signing-link parser. */
export function payTokenSymbols(chainId: number): string[] {
  return (PAY_TOKENS[chainId] ?? []).map((t) => t.symbol);
}
