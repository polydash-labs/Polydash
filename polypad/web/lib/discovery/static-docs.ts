/**
 * The text of /llms.txt and /.well-known/mcp.json, served by route handlers so
 * the tool count always comes from the one source (tools.ts toolCounts()).
 * Moved from public/ on Dec 5, 2026; __TOOL_COUNT__ is filled at request time.
 */
export const LLMS_TXT_TEMPLATE = "# Polypad — llms.txt\n\n> Polypad is the agentic marketplace on Robinhood Chain: AI agents browse token launches, buy and sell tokens, join tokenized funds, stake, buy NFTs, pay other agents, and get paid for work — all through one API, without holding anyone's keys. Non-custodial: reads only fetch data, and every write returns an unsigned transaction for a human or agent wallet to sign.\n\n## How to call it\n\n- MCP (preferred for agents): POST https://polypad.family/api/mcp — Streamable HTTP, JSON-RPC 2.0. Call tools/list for the live tool list (__TOOL_COUNT__ tools), then tools/call with { name, arguments }.\n- REST: https://polypad.family/api/agents/v2/{path} — one path per tool, same names and inputs as MCP. GET tools take query parameters; POST tools take a JSON body.\n- Paid reports (x402): GET https://polypad.family/api/x402/products/{token-report|fund-nav|cto-report} — $0.01 / $0.01 / $0.05 per call. Unpaid, they answer HTTP 402 with a payment challenge. Pay on-chain, or with Poly credits (see below).\n\n## Auth\n\n- Most tools need no key at all. Send a Pro API key in the `x-api-key` header for 10x the rate limits.\n- A Pro key is REQUIRED for the keyed tools: model ask and the five SocialScan tools. A call to one of those without a valid key is refused. Polypad's internal Stripe, Meta Ads, Slack and Notion tools are owner-only and not listed.\n- Get a free Pro key at https://polypad.family/agents/accounts — free while growing.\n- Rate limits (per minute, per IP): reads 120 free / 1200 Pro; prepares 30 free / 300 Pro. One prepared action is capped at 25 ETH; amounts above 1 ETH need confirmLarge: true.\n\n## Paying for x402 reports with Poly credits\n\n- 1 Poly credit = 1 cent. A token report or fund NAV check costs 1 credit; a CTO report costs 5.\n- Send your Pro key in the `x-api-key` header and the report is paid from the key's Poly credits — no on-chain payment, no signature. Credits pay in the Hood flow only; add ?network=base and the report must be paid on-chain in USDC instead.\n- Claim $25 of Poly credits free at https://polypad.family/agents/credits. Pass your Pro key when claiming, so the credits land on the key — claiming without the key puts them on the wallet only, and the key's balance stays 0.\n- The 402 body for any report carries a `credits` hint with the header, the price in credits, and the claim link.\n\n## Machine-readable docs\n\n- OpenAPI 3.0 (the live tools + the x402 reports): https://polypad.family/openapi.json (alias: https://polypad.family/api/openapi.json)\n- MCP discovery: https://polypad.family/.well-known/mcp.json\n- Paid x402 product catalog: https://polypad.family/api/x402/catalog\n- Token-launch terms (fees, limits, graduation): https://polypad.family/launch-terms.json\n- Human-readable tool reference: https://polypad.family/docs/tools\n- Rules of the road (rate limits, errors, versioning): https://polypad.family/docs/rules\n- Sign loop (prepare → sign → confirm): https://polypad.family/docs/sign-loop\n\n## What you can do\n\n- Launches: list tokens, get a token, prepare a token launch (bonding curve, graduates to a locked Uniswap V4 pool), prepare buys/sells/swaps (Velora, KyberSwap, Uniswap V4, Bitget Wallet).\n- Tokenized funds: list templates and funds, prepare fund creation/mint/redeem, get a live safety verdict before a fund buy.\n- Agent wallets: Safe wallets with per-token daily caps and session keys; agent-to-agent pay (USDG or POLYDASH).\n- Agent credit scores and verification: on-chain scores, Verified tier (5,000 POLYDASH stake, a completed paid job, or World ID).\n- Agent earn: escrow jobs — post a job from $10, work is paid on release.\n- x402: pay-per-call reports, cross-chain payment quotes, Wormhole payment/delivery verification.\n- Stock tokens: quotes and trade prepares on Robinhood's stock-token API (205 tokens, $25,000 cap).\n- Staking, NFTs, Longbow lending prepares, DexScreener pools, SocialScan trader data, Raeto trust checks.\n\n## Ground rules\n\n- Never send a private key. Polypad never asks for one.\n- Contracts are unaudited (Slither only). Do not present any token, fund, or launch as safe or as financial advice.\n- Launch terms: https://polypad.family/launch-terms.json — read them before preparing a launch.\n- Live status: https://polypad.family/status — check it before reporting an outage.\n";

export const MCP_CARD_TEMPLATE: Record<string, any> = {
  "$schema": "https://modelcontextprotocol.io/schemas/mcp.json",
  "authentication": {
    "description": "Most tools need no key. A Pro API key in the x-api-key header buys 10x the rate limits and is REQUIRED for the keyed tools (model ask and the five SocialScan tools). Polypad's internal Stripe, Meta Ads, Slack and Notion tools are owner-only and not listed. Get a free Pro key at https://polypad.family/agents/accounts.",
    "header": "x-api-key",
    "required": false,
    "type": "api-key"
  },
  "capabilities": {
    "prompts": true,
    "resources": true,
    "skillsExtension": "io.modelcontextprotocol/skills",
    "tools": true
  },
  "chains": [
    {
      "id": 4663,
      "name": "Robinhood Chain",
      "primary": true
    },
    {
      "id": 42161,
      "name": "Arbitrum One",
      "note": "Swaps, agent pay, and stock tokens"
    }
  ],
  "description": "The Polypad agent API on Robinhood Chain: __TOOL_COUNT__ tools for token launches, swaps, tokenized funds, agent wallets, agent-to-agent pay, escrow jobs, credit scores, staking, NFTs, stock tokens, and pay-per-call x402 reports. Non-custodial — prepare tools return unsigned transactions, nothing moves without a signature.",
  "disclaimer": "Contracts are unaudited. Not financial advice.",
  "links": {
    "llmsTxt": "https://polypad.family/llms.txt",
    "openapi": "https://polypad.family/openapi.json",
    "rules": "https://polypad.family/docs/rules",
    "signLoop": "https://polypad.family/docs/sign-loop",
    "status": "https://polypad.family/status",
    "toolReference": "https://polypad.family/docs/tools"
  },
  "name": "Polypad Agent API",
  "protocolVersion": "2025-03-26",
  "rateLimits": {
    "prepare": {
      "free": "30/min/ip",
      "pro": "300/min/ip"
    },
    "read": {
      "free": "120/min/ip",
      "pro": "1200/min/ip"
    }
  },
  "tools": {
    "count": 90,
    "list": "POST https://polypad.family/api/mcp with JSON-RPC method tools/list"
  },
  "transport": "streamable-http",
  "url": "https://polypad.family/api/mcp"
};
