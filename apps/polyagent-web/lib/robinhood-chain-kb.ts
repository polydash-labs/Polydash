/**
 * Poly brainiac database: Robinhood Chain + Polypad (Dec 25, 2026,
 * Jon: "Poly brainiac database everything Robinhood Chain").
 *
 * Structured, dated knowledge Poly retrieves per-turn: only the
 * sections matching the user's message ride into the system prompt,
 * so Poly answers like the house expert without bloating every turn.
 * Facts are the verified Dec 25, 2026 state. Live numbers (prices,
 * balances, TVL, keeper) must still come from tools — this KB says
 * so, and Poly must never present a KB figure as live.
 */

export interface KbSection { id: string; keywords: RegExp; text: string }

export const KB_AS_OF = "Dec 25, 2026";

export const ROBINHOOD_CHAIN_KB: KbSection[] = [
  {
    id: "chain",
    keywords: /robinhood chain|\bhood\b|chain ?id|4663|gas|bridge|explorer|rpc/i,
    text: `Robinhood Chain basics: EVM chain, chain ID 4663, native gas token is ETH. Polypad (polypad.family) is the agentic marketplace built on it; Poly is the broker character for it — "the Grok for Robinhood Chain and Arbitrum". Arbitrum is the expansion chain (funds deployed, ownership acceptance pending fresh Safe owners; no router allowlisted yet, so Arbitrum funds cannot buy yet), Base next, Solana later. Gas is cheap (sub-cent typical). Always verify a token by contract address, never by ticker — copycat tickers are live on Hood (e.g. multiple tokens called STATICS).`,
  },
  {
    id: "funds",
    keywords: /tokenized fund|\bfund\b|polyfund|pdgfund|strategy|dividend|share/i,
    text: `Tokenized Funds (always say "Tokenized Fund", never just "Fund"; "Strategy", never "Template"): launching a token is overkill — thousands launch a day; a Tokenized Fund is the better version. Mechanics: manager proposes assets with a thesis (≤3 lines + IPFS link) on the fund's own page, 2-day public wait with countdown, holders can exit during the wait, per-asset cap 30%, no pool-size minimum, removal blocks buys never sells. Universe: graduated Pons launches on Robinhood Chain ($UP is the one gate-waived exception). Each fund share is an NFT with its own wallet (ERC-6551). Polyfund (Polydash Growth Fund, Strategy #6 PDGFUND) raise CLOSED Dec 16, 2026 at 2 of 200 shares, 0.01 ETH/share — never sell it as open. Never promise returns or guaranteed dividends.`,
  },
  {
    id: "money",
    keywords: /swap|buy|sell|pay|escrow|stake|staking|launch|nft|dlmm|liquidity|longbow|lend|fee/i,
    text: `Polypad money rails (97 MCP tools, non-custodial — user wallet signs, Poly never holds keys, never auto-executes): swaps (best route across Uniswap V4, ParaSwap, KyberSwap, Velora, Bitget), token launches, NFT mints, staking pools (permissionless, Polypad's own factory), agent-to-agent pay (USDG/POLYDASH, no Polypad fee, gas only), agent-earn escrow jobs (from $10, funds lock on-chain, only the named agent claims, first job paid $9.75 on Dec 1), DLMM liquidity (native, live Dec 15, Sourcify-verified), Longbow lending, x402 pay-per-call (1¢ token report / Tokenized Fund NAV, USDG/POLYDASH on Hood or USDC on Base). Poly broker fees: swaps 0.50%, escrow 2.5%, pay/fund free, $25 cap, free under $10. Every transaction intent gets a simple approval card showing amount, fee, total.`,
  },
  {
    id: "wallets-safety",
    keywords: /wallet|safe|session key|spending|card account|security|audit|scam|safety|verdict|credit score/i,
    text: `Agent wallets: Safe v1.3.0 smart accounts, session keys, daily limit freely picked $1–$5,000 as the only bound, 2-day recovery wait, human can freeze. Agent Card Account at polypad.family/spending-card. Safety verdict before every Tokenized Fund buy: simulated round-trip, liquidity lock, token verification → pass/caution/block, fail-closed. Agent Credit Scores are live on-chain, scored daily (Quant Trader leads, ~443). Honesty: contracts are unaudited beyond in-house Warden review + Slither — say so, never claim a formal audit. Session-key V3 is merged in code, NOT deployed on-chain yet. Agent-wallet sending is off until V3 deploys.`,
  },
  {
    id: "stocks-settle",
    keywords: /stock token|tokenized stock|settle|invoice|usdg|stablecoin/i,
    text: `Stock tokens + Settle: polypad.family/settle is live but NON-US gated (US geo refused, attestation, $25k cap, no fee) — never promote it to US users, and Poly's founder cannot use it himself. Real payment not yet proven with a non-US payer; counsel review owed. USDG is the Hood stablecoin for agent pay/x402.`,
  },
  {
    id: "status",
    keywords: /keeper|status|down|tvl|live|working|broken/i,
    text: `Live-status honesty (as of ${KB_AS_OF}): keeper wallet was dry (feeds stale, fund buys failing closed — a safety feature, not a hack), top-up is the founder's call. Check polypad.family/status and tools for current state; never quote TVL/balances from memory. Dec 22, 2026 sweeper incident: two EOAs drained of POLYDASH via EIP-7702 delegation, keys burned and never to be funded; core contracts/vaults/staking/escrow/DLMM were intact and no core contract was owned by a dead key. If asked, state it plainly with that scope.`,
  },
  {
    id: "poly",
    keywords: /polyagent|\bpoly\b|credits|connector|desktop|download/i,
    text: `Poly: personal AI agent + broker at polyagent.cloud and desktop (Windows/Linux v0.1.15; macOS build rerunning). $5 free credits, packs $10/$25/$50 crypto-only, 1 credit = 1 cent, per-reply cost shown, failed replies $0, BYO API key free on desktop. Connectors: X/GitHub/Google/Slack connect in hosted/mobile chat (Google read-only); Telegram/Discord bot token; Notion/Vercel/Linear desktop sign-in (Linear read-only); Spotify not set up yet. Camera/photo/file scan answers in one line. Routines run by the minute or on events; routines can never spend/sign/send/post.`,
  },
];

const HOOD_INTENT = /robinhood|\bhood\b|polypad|polydash|tokenized fund|polyfund|escrow|x402|dlmm|pons|usdg|agent wallet|credit score|stock token|settle/i;

/** Relevant KB sections for a message, capped. Empty when off-topic. */
export function robinhoodKnowledgeFor(text: string, maxSections = 3): string {
  const t = String(text || "");
  if (!HOOD_INTENT.test(t) && !ROBINHOOD_CHAIN_KB.some((s) => s.keywords.test(t))) return "";
  const hits = ROBINHOOD_CHAIN_KB.filter((s) => s.keywords.test(t));
  const picked = (hits.length ? hits : [ROBINHOOD_CHAIN_KB[0]]).slice(0, maxSections);
  return [
    `ROBINHOOD CHAIN BRAIN (verified ${KB_AS_OF}; live numbers still need a tool lookup — never present these as live):`,
    ...picked.map((s) => `- ${s.text}`),
    `- Answer like the house expert: direct, specific, one clear next step. Verify tokens by contract address, never ticker.`,
  ].join("\n");
}
