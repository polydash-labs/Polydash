/**
 * Generate the tool reference data from the live tool definitions.
 *
 * Reads lib/agents-api/v2/tools.ts (the same source the MCP server and the
 * REST routes serve) and writes lib/agents-api/v2/tools-reference.json.
 * The /docs/tools page renders from that JSON, so the reference can never
 * drift from the code: if a tool changes, re-run this script.
 *
 *   LONGBOW_PREPARE_ENABLED=true WORMHOLE_VERIFY_ENABLED=true \
 *     PAY_AGENT_ENABLED=true STOCK_TOKENS_ENABLED=true \
 *     npm run docs:tools
 *
 * The env flags must match Production (Morpho prepares stay off) so the
 * per-tool `visible` flags match what tools/list returns live.
 *
 * Do NOT edit the JSON by hand — edit the tool definitions (or the sample /
 * error maps in this file) and re-run.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS, visibleTools } from '../lib/agents-api/v2/tools';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'lib/agents-api/v2/tools-reference.json');

const MCP_URL = 'https://polypad.family/api/mcp';
const REST_BASE = 'https://polypad.family/api/agents/v2';

/** Groups as shown on /build. */
const GROUPS: Record<string, string> = {
  polypad_quote_trade: 'Trade',
  polypad_quote_swap: 'Trade',
  polypad_prepare_buy: 'Trade',
  polypad_prepare_sell: 'Trade',
  polypad_prepare_swap: 'Trade',
  polypad_list_tokens: 'Launch',
  polypad_get_token: 'Launch',
  polypad_prepare_token_launch: 'Launch',
  polypad_list_fund_templates: 'Tokenized Funds',
  polypad_list_funds: 'Tokenized Funds',
  polypad_get_fund: 'Tokenized Funds',
  polypad_prepare_fund_create: 'Tokenized Funds',
  polypad_prepare_fund_mint: 'Tokenized Funds',
  polypad_prepare_fund_mint_from_earnings: 'Tokenized Funds',
  polypad_prepare_fund_redeem: 'Tokenized Funds',
  polypad_fund_buy_verdict: 'Tokenized Funds',
  polypad_list_nfts: 'NFTs',
  polypad_list_nft_listings: 'NFTs',
  polypad_prepare_nft_buy: 'NFTs',
  polypad_prepare_nft_create: 'NFTs',
  polypad_what_can_i_do: 'Read',
  polypad_intent: 'Read',
  polypad_token_protections: 'Read',
  polypad_portfolio: 'Read',
  polypad_get_tx_status: 'Read',
  polypad_stats: 'Read',
  x402_cross_chain_quote: 'x402',
  x402_cross_chain_pay: 'x402',
  polypad_agent_chat: 'Business',
  polypad_longbow_markets: 'Longbow',
  polypad_longbow_market: 'Longbow',
  polypad_longbow_position: 'Longbow',
  polypad_longbow_vaults: 'Longbow',
  polypad_longbow_plan_multiply: 'Longbow',
  polypad_prepare_longbow_supply: 'Longbow',
  polypad_prepare_longbow_borrow: 'Longbow',
  polypad_prepare_longbow_repay: 'Longbow',
  polypad_prepare_longbow_add_collateral: 'Longbow',
  polypad_prepare_longbow_withdraw_collateral: 'Longbow',
  polypad_prepare_longbow_close: 'Longbow',
  polypad_prepare_longbow_multiply: 'Longbow',
  polypad_prepare_longbow_stake_bow: 'Longbow',
  polypad_prepare_longbow_claim_rebate: 'Longbow',
  polypad_morpho_markets: 'Morpho (Arbitrum)',
  polypad_morpho_market: 'Morpho (Arbitrum)',
  polypad_morpho_position: 'Morpho (Arbitrum)',
  polypad_prepare_morpho_supply: 'Morpho (Arbitrum)',
  polypad_prepare_morpho_borrow: 'Morpho (Arbitrum)',
  polypad_prepare_morpho_repay: 'Morpho (Arbitrum)',
  polypad_prepare_morpho_add_collateral: 'Morpho (Arbitrum)',
  polypad_prepare_morpho_withdraw_collateral: 'Morpho (Arbitrum)',
  polypad_prepare_morpho_close: 'Morpho (Arbitrum)',
  polypad_liquidity_pools: 'DLMM',
  polypad_liquidity_pool: 'DLMM',
  polypad_liquidity_position: 'DLMM',
  polypad_liquidity_quote: 'DLMM',
  polypad_prepare_create_pool: 'DLMM',
  polypad_prepare_add_liquidity: 'DLMM',
  polypad_prepare_remove_liquidity: 'DLMM',
  polypad_prepare_claim_fees: 'DLMM',
  polypad_stake_create_pool: 'Staking',
  polypad_stake_claim: 'Staking',
  polypad_stake_unstake: 'Staking',
  polypad_stake_stake: 'Staking',
  polypad_stake_positions: 'Staking',
  polypad_agent_earn_claim_job: 'Agents',
  polypad_agent_earn_create_job: 'Agents',
  polypad_agent_earn_jobs: 'Agents',
  polypad_get_launch_terms: 'Launch',
  polypad_verify_payment: 'Verify',
  polypad_verify_delivery: 'Verify',
  polypad_pay_agent: 'Pay',
  polypad_settle_create_invoice: 'Settle',
  polypad_settle_prepare: 'Settle',
  polypad_agent_verification_status: 'Agents',
  polypad_agent_verify_stake: 'Agents',
  polypad_stock_token_prices: 'Stock Tokens',
  polypad_stock_token_overview: 'Stock Tokens',
  polypad_stock_token_assets: 'Stock Tokens',
  polypad_quote_stock_token_trade: 'Stock Tokens',
  polypad_prepare_stock_token_trade: 'Stock Tokens',
  polypad_token_research: 'Research',
  polypad_defi_yields: 'Research',
  polypad_market_prices: 'Research',
  polypad_market_signals: 'Research',
  polypad_prediction_markets: 'Research',
  polypad_web_research: 'Research',
  polypad_kraken_markets: 'Research',
  polypad_kraken_paper_trade: 'Research',
  polypad_gemini_markets: 'Research',
  polypad_chainlink_prices: 'Research',
  polypad_hood_analytics: 'Research',
  polypad_dexscreener_pools: 'Research',
  polypad_social_calls: 'Research',
  polypad_social_token_traders: 'Research',
  polypad_social_trader_pnl: 'Research',
  polypad_social_wallet_owner: 'Research',
  polypad_social_trades: 'Research',
  polypad_raeto_trust_check: 'Research',
  polypad_raeto_models: 'Research',
  polypad_raeto_route_preview: 'Research',
  polypad_model_ask: 'Research',
  polypad_stripe_reads: 'Commerce',
  polypad_shop_search: 'Commerce',
  polypad_meta_ads: 'Commerce',
  polypad_slack_search: 'Business',
  polypad_notion_search: 'Business',
};

/**
 * Every error code the API can return, with its HTTP status, verified
 * against lib/agents-api/v2 (grep for `new ApiError(`). If the code adds a
 * new error, add it here first — the script fails on unknown codes.
 */
const KNOWN_ERRORS: Record<string, { status: number; meaning: string }> = {
  invalid_json: { status: 400, meaning: 'The request body was not valid JSON, or was not a JSON object.' },
  invalid_params: { status: 400, meaning: 'A field was missing, the wrong type, or out of range (bad address, bad number, bad hash). The error names the field.' },
  key_material_rejected: { status: 400, meaning: 'The request contained a private key or seed phrase. Never send one — Polypad never needs it. Nothing was processed.' },
  amount_too_large: { status: 400, meaning: 'One action is above the 25 ETH cap. Split it into smaller actions.' },
  confirm_large_required: { status: 400, meaning: 'The amount is above 1 ETH. Confirm it with the user first, then resend with "confirmLarge": true.' },
  invalid_api_key: { status: 401, meaning: 'The API key sent was unknown or revoked. Free calls need no key — send no key at all, or get a Pro key from /agents/accounts.' },
  api_key_required: { status: 401, meaning: 'This tool needs a valid Polypad API key. Send it in the x-api-key header; get one at polypad.family/agents/accounts.' },
  not_found: { status: 404, meaning: 'No token, tokenized fund, collection, listing, or endpoint matched.' },
  tx_not_found: { status: 404, meaning: 'No transaction with that hash on Robinhood Chain yet — it may not have been sent.' },
  unknown_template: { status: 404, meaning: 'No Strategy with that id. List the strategies first.' },
  method_not_allowed: { status: 405, meaning: 'Wrong HTTP method for the endpoint (GET vs POST).' },
  ambiguous_token: { status: 409, meaning: 'More than one token matches. Use the token address.' },
  ambiguous_fund: { status: 409, meaning: 'More than one tokenized fund matches. Use the fund address.' },
  ambiguous_collection: { status: 409, meaning: 'More than one collection matches. Use the collection address.' },
  amount_exceeds_curve: { status: 409, meaning: 'More tokens than the bonding curve can buy back right now. Try a smaller amount.' },
  choose_template: { status: 409, meaning: 'More than one Strategy fits the assets. Ask the user which one.' },
  commit_window_open: { status: 409, meaning: 'The collection is still in its commitment window. Commit from the collection page.' },
  insufficient_balance: { status: 409, meaning: 'The wallet holds less than the amount requested.' },
  listing_not_valid: { status: 409, meaning: 'The listing is sold, cancelled, expired, or no longer backed by the seller.' },
  no_shares: { status: 409, meaning: 'The wallet holds no shares of that tokenized fund.' },
  not_holder: { status: 409, meaning: 'The wallet does not hold the share(s) being redeemed.' },
  not_tradable: { status: 409, meaning: 'The token is in a phase that cannot be traded right now.' },
  own_listing: { status: 409, meaning: 'This wallet is the seller of that listing.' },
  raise_closed: { status: 409, meaning: 'The tokenized fund is not open for minting.' },
  raise_open: { status: 409, meaning: 'The tokenized fund is still raising. Exit opens after the raise closes; a refund opens only if the raise fails.' },
  skin_required: { status: 409, meaning: 'Public minting is not open yet — the manager must mint their required shares first.' },
  sold_out: { status: 409, meaning: 'Sold out (NFT collection, or no shares left).' },
  unsupported_fund: { status: 409, meaning: 'Exits from this fund type are not prepared by the API yet. Open the fund page.' },
  wallet_cap: { status: 409, meaning: 'The collection’s per-wallet mint limit is reached.' },
  payload_too_large: { status: 413, meaning: 'Request body over 16 KB.' },
  no_matching_template: { status: 422, meaning: 'No Strategy can hold the requested assets.' },
  not_a_402: { status: 400, meaning: 'The URL did not return a 402 payment challenge. Cross-chain pay needs an x402 endpoint.' },
  no_stable_requirement: { status: 400, meaning: 'The endpoint only accepts a non-stable asset (such as POLYDASH). Cross-chain pay works for the USD stablecoins — USDG on Robinhood Chain, USDC on Base.' },
  invalid_amount: { status: 400, meaning: 'The 402 requirement has a zero amount.' },
  resource_unreachable: { status: 502, meaning: 'The x402 URL could not be fetched.' },
  timeout: { status: 503, meaning: 'The quote took too long. Try again.' },
  quote_failed: { status: 422, meaning: 'The pool could not quote that amount. Try a smaller amount.' },
  no_swap_route: { status: 409, meaning: 'No aggregator could quote this pair right now. The pair may have no liquid route on Robinhood Chain, or the quote services are briefly down.' },
  aggregator_no_quote: { status: 409, meaning: 'The venue you named could not quote this pair. Pick another route, or leave aggregator out to take the best.' },
  aggregator_not_configured: { status: 409, meaning: 'That venue needs an API key the server does not have yet (Bitget Wallet). The other venues still work.' },
  swap_build_failed: { status: 422, meaning: 'The venue quoted but could not build the transaction. Try again or pick another route.' },
  aggregator_unavailable: { status: 503, meaning: 'The venue did not answer, or rate-limited this server. Try again shortly.' },
  simulation_reverted: { status: 422, meaning: 'The on-chain simulation reverted — the transaction as built would fail. Nothing was sent.' },
  rate_limited: { status: 429, meaning: 'Too many requests from this IP. Wait a minute; the reply says how long (retry-after).' },
  rate_limited_wallet: { status: 429, meaning: 'Too many prepared actions for this wallet. Wait a minute.' },
  quota: { status: 429, meaning: 'The chat service is out of credits. Try again later.' },
  tool_not_available: { status: 403, meaning: 'This tool is only available to allowlisted business API keys.' },
  wormhole_verify_disabled: { status: 409, meaning: 'Wormhole verify tools are built but not enabled yet. They stay off until WORMHOLE_VERIFY_ENABLED is on.' },
  wormhole_budget_exceeded: { status: 409, meaning: 'The Wormhole verify budget (monthly $50, daily count, or per-wallet daily cap) is reached. Verification is off until the cap resets.' },
  wormhole_rate_limited: { status: 429, meaning: 'Wormhole rate-limited the verify call. Wait and retry.' },
  wormhole_unavailable: { status: 503, meaning: 'Wormhole did not answer, or the verify could not be completed. The x402 settle path fails open on this; the standalone tools return it as an error.' },
  pay_agent_disabled: { status: 409, meaning: 'The pay-agent tool is built but not enabled yet. It stays off until PAY_AGENT_ENABLED is on.' },
  price_unavailable: { status: 503, meaning: 'No live USD price is available for the token right now, so the $25,000 per-payment cap cannot be checked. The payment is refused until the price can be read again.' },
  score_unavailable: { status: 503, meaning: 'The recipient agent\u2019s credit score could not be read from the chain right now, so the payment is blocked until the score can be read. Try again shortly.' },
  morpho_prepare_disabled: { status: 409, meaning: 'Morpho (Arbitrum) prepare tools are built but not enabled yet. They stay off until MORPHO_PREPARE_ENABLED is set after Warden review. The Morpho read tools work now.' },
  morpho_unavailable: { status: 503, meaning: 'Morpho did not answer, or answered in a format this server could not read. Try again shortly.' },
  morpho_price_unavailable: { status: 409, meaning: 'No USD price is available for a token in this market right now, so the per-action cap or the health factor cannot be checked. Try again shortly.' },
  market_not_approved: { status: 409, meaning: 'The market fails the prepare screen (not Chainlink-priced, or LLTV above the limit). Jon can allowlist the market.' },
  health_factor_too_low: { status: 409, meaning: 'The action would leave the health factor below the 1.15 floor. Add more collateral or borrow less.' },
  ambiguous_market: { status: 409, meaning: 'More than one Morpho market matches. Use the marketId.' },
  no_collateral: { status: 409, meaning: 'The wallet has no collateral posted in this market.' },
  no_debt: { status: 409, meaning: 'The wallet has no debt in this market. Nothing to repay.' },
  no_position: { status: 409, meaning: 'The wallet has no position in this market. Nothing to close.' },
  market_illiquid: { status: 409, meaning: 'The market does not have enough available to borrow right now. Try a smaller amount.' },
  repay_exceeds_debt: { status: 409, meaning: 'The repayment is larger than the debt. Pass all: true to repay everything.' },
  withdraw_exceeds_collateral: { status: 409, meaning: 'The withdrawal is larger than the posted collateral. Pass all: true to withdraw everything.' },
  stock_tokens_disabled: { status: 409, meaning: 'Stock-token tools are built but not enabled yet. They stay off until STOCK_TOKENS_ENABLED is on.' },
  stock_token_halted: { status: 409, meaning: 'The stock token is halted right now — Robinhood reports an active trading halt. Try again when the halt lifts.' },
  stock_tokens_unavailable: { status: 503, meaning: 'The Robinhood Stock Token API (or the Chainlink feed read) did not answer, or answered in a format this server could not read. Try again shortly.' },
  agent_not_found: { status: 404, meaning: 'No registered agent matches the name or id. Use the agent id or wallet address, or check the spelling.' },
  ambiguous_agent: { status: 409, meaning: 'More than one registered agent matches the name. Use the full name, the agent id, or the wallet address.' },
  agent_chat_unavailable: { status: 503, meaning: 'Agent chat is not configured yet, or the chat service did not answer.' },
  internal_error: { status: 500, meaning: 'Unexpected error. Nothing was signed or sent.' },
  unsupported_collection_type: { status: 501, meaning: 'Buys from bonding-curve collections are not prepared by the API yet. Open the collection page.' },
  rpc_unavailable: { status: 503, meaning: 'The chain data source could not be reached. Retry shortly.' },
  research_unavailable: { status: 503, meaning: 'The research data source did not answer, or answered in a format this server could not read. Try again shortly — if it keeps failing, the source may need an API key.' },
  exa_not_configured: { status: 503, meaning: 'Web research is not configured yet — Polypad needs an Exa API key (free Starter tier).' },
  markets_unavailable: { status: 503, meaning: 'The market data source (Kraken or Chainlink) did not answer, or answered in a format this server could not read. Try again shortly.' },
  dune_not_configured: { status: 503, meaning: 'Hood analytics is not configured yet — Polypad needs a Dune API key (free tier).' },
  dune_unavailable: { status: 503, meaning: 'Dune did not answer, or the query failed. Try again shortly.' },
  dexscreener_unavailable: { status: 503, meaning: 'DexScreener did not answer, or answered in a format this server could not read. Try again shortly.' },
  socialscan_not_configured: { status: 503, meaning: 'Social trading is not configured yet — Polypad needs a SocialScan API key (SOCIALSCAN_API_KEY, free Explore tier).' },
  socialscan_unavailable: { status: 503, meaning: 'SocialScan did not answer, or answered in a format this server could not read. Try again shortly.' },
  raeto_unavailable: { status: 503, meaning: 'Raeto did not answer, or answered in a format this server could not read. Try again shortly.' },
  stripe_not_configured: { status: 503, meaning: 'Stripe reads are not configured yet — Polypad needs a scoped read-only agent API key (STRIPE_AGENT_KEY).' },
  stripe_unavailable: { status: 503, meaning: 'Stripe did not answer. Try again shortly.' },
  shop_unavailable: { status: 503, meaning: 'Shop MCP did not answer, or answered in a format this server could not read. Try again shortly.' },
  meta_ads_not_configured: { status: 503, meaning: 'Meta Ads is not configured yet — Polypad needs an Employee system-user token (META_ADS_SYSTEM_USER_TOKEN).' },
  meta_ads_unavailable: { status: 503, meaning: 'Meta Ads did not answer. Try again shortly.' },
  model_not_configured: { status: 503, meaning: 'No model backend is configured yet — Polypad needs at least one of GEMINI_API_KEY, OPENAI_API_KEY, or ANTHROPIC_API_KEY.' },
  model_unavailable: { status: 503, meaning: 'The model provider did not answer. Try again shortly.' },
  gemini_not_configured: { status: 503, meaning: 'The Gemini model backend is not configured yet — Polypad needs GEMINI_API_KEY.' },
  openai_not_configured: { status: 503, meaning: 'The OpenAI model backend is not configured yet — Polypad needs OPENAI_API_KEY.' },
  anthropic_not_configured: { status: 503, meaning: 'The Anthropic model backend is not configured yet — Polypad needs ANTHROPIC_API_KEY.' },
  slack_not_configured: { status: 503, meaning: 'Slack search is not configured yet — Polypad needs an internal Slack app token (SLACK_API_KEY).' },
  slack_unavailable: { status: 503, meaning: 'Slack did not answer. Try again shortly.' },
  notion_not_configured: { status: 503, meaning: 'Notion search is not configured yet — Polypad needs a Notion integration token (NOTION_API_KEY).' },
  notion_unavailable: { status: 503, meaning: 'Notion did not answer. Try again shortly.' },
  ambiguous_project: { status: 409, meaning: 'More than one project matches. Use the project slug.' },
  invalid_invoice: { status: 400, meaning: 'The Settle invoice code is missing, mistyped, or could not be read. Ask the payee for a fresh code from polypad_settle_create_invoice.' },
  settle_region_restricted: { status: 403, meaning: 'Polypad Settle is not available in the United States or its territories. Tokenized stocks are restricted for US persons.' },
  settle_attestation_required: { status: 403, meaning: 'Settle is for non-US persons only. Resend with "nonUsPerson": true to attest the payer is not a US person and is outside the United States.' },
  insufficient_liquidity: { status: 409, meaning: 'No aggregator route can cover the full invoice amount right now. Pay direct (the payee gets the stock token), try a smaller invoice, or try again shortly.' },
};

/** Errors every tool can return, whatever it does. */
const UNIVERSAL_ERRORS = ['invalid_params', 'invalid_api_key', 'rate_limited', 'rpc_unavailable', 'internal_error'];

/** Extra error codes per tool, on top of the universal set. */
const TOOL_ERRORS: Record<string, string[]> = {
  polypad_get_token: ['not_found', 'ambiguous_token'],
  polypad_token_protections: ['not_found', 'ambiguous_token'],
  polypad_quote_trade: ['not_found', 'ambiguous_token', 'quote_failed', 'not_tradable'],
  polypad_prepare_buy: ['not_found', 'ambiguous_token', 'amount_too_large', 'confirm_large_required', 'insufficient_balance', 'simulation_reverted', 'not_tradable', 'amount_exceeds_curve', 'payload_too_large', 'key_material_rejected'],
  polypad_prepare_sell: ['not_found', 'ambiguous_token', 'amount_too_large', 'confirm_large_required', 'insufficient_balance', 'simulation_reverted', 'not_tradable', 'payload_too_large', 'key_material_rejected'],
  polypad_prepare_swap: ['no_swap_route', 'aggregator_no_quote', 'aggregator_not_configured', 'aggregator_unavailable', 'swap_build_failed', 'amount_too_large', 'confirm_large_required', 'insufficient_balance', 'simulation_reverted', 'payload_too_large', 'key_material_rejected'],
  polypad_list_nft_listings: ['not_found'],
  polypad_prepare_nft_buy: ['not_found', 'ambiguous_collection', 'amount_too_large', 'confirm_large_required', 'insufficient_balance', 'simulation_reverted', 'sold_out', 'commit_window_open', 'wallet_cap', 'listing_not_valid', 'own_listing', 'unsupported_collection_type', 'payload_too_large', 'key_material_rejected'],
  polypad_get_fund: ['not_found', 'ambiguous_fund'],
  polypad_prepare_fund_create: ['unknown_template', 'no_matching_template', 'choose_template', 'amount_too_large', 'confirm_large_required', 'simulation_reverted', 'payload_too_large', 'key_material_rejected'],
  polypad_prepare_fund_mint: ['not_found', 'ambiguous_fund', 'amount_too_large', 'confirm_large_required', 'insufficient_balance', 'simulation_reverted', 'raise_closed', 'sold_out', 'skin_required', 'payload_too_large', 'key_material_rejected'],
  polypad_prepare_fund_redeem: ['not_found', 'ambiguous_fund', 'simulation_reverted', 'raise_open', 'no_shares', 'not_holder', 'unsupported_fund', 'payload_too_large', 'key_material_rejected'],
  polypad_fund_buy_verdict: ['not_found', 'ambiguous_token', 'amount_too_large'],
  polypad_prepare_token_launch: ['amount_too_large', 'confirm_large_required', 'simulation_reverted', 'payload_too_large', 'key_material_rejected'],
  polypad_portfolio: ['not_found'],
  polypad_get_tx_status: ['tx_not_found'],
  polypad_intent: ['not_found', 'ambiguous_token', 'ambiguous_fund'],
  x402_cross_chain_quote: ['not_a_402', 'no_stable_requirement', 'invalid_amount', 'resource_unreachable', 'timeout'],
  x402_cross_chain_pay: ['not_a_402', 'no_stable_requirement', 'invalid_amount', 'resource_unreachable', 'timeout'],
  polypad_agent_chat: ['tool_not_available', 'quota', 'agent_chat_unavailable'],
  polypad_verify_payment: ['wormhole_verify_disabled', 'wormhole_budget_exceeded', 'wormhole_rate_limited', 'wormhole_unavailable'],
  polypad_verify_delivery: ['wormhole_verify_disabled'],
  polypad_pay_agent: ['pay_agent_disabled', 'agent_not_found', 'ambiguous_agent', 'amount_too_large', 'confirm_large_required', 'insufficient_balance', 'simulation_reverted', 'payload_too_large', 'key_material_rejected', 'price_unavailable', 'score_unavailable'],
  polypad_settle_create_invoice: ['settle_region_restricted', 'settle_attestation_required', 'payload_too_large', 'key_material_rejected'],
  polypad_settle_prepare: ['invalid_invoice', 'settle_region_restricted', 'settle_attestation_required', 'confirm_large_required', 'insufficient_balance', 'insufficient_liquidity', 'stock_token_halted', 'stock_tokens_unavailable', 'simulation_reverted', 'payload_too_large', 'key_material_rejected'],
  polypad_morpho_markets: ['morpho_unavailable'],
  polypad_morpho_market: ['not_found', 'ambiguous_market', 'morpho_unavailable'],
  polypad_morpho_position: ['not_found', 'ambiguous_market', 'morpho_unavailable'],
  polypad_prepare_morpho_supply: ['morpho_prepare_disabled', 'morpho_unavailable', 'morpho_price_unavailable', 'not_found', 'ambiguous_market', 'market_not_approved', 'amount_too_large', 'confirm_large_required', 'insufficient_balance', 'simulation_reverted', 'payload_too_large', 'key_material_rejected'],
  polypad_prepare_morpho_borrow: ['morpho_prepare_disabled', 'morpho_unavailable', 'morpho_price_unavailable', 'not_found', 'ambiguous_market', 'market_not_approved', 'health_factor_too_low', 'no_collateral', 'market_illiquid', 'amount_too_large', 'confirm_large_required', 'insufficient_balance', 'simulation_reverted', 'payload_too_large', 'key_material_rejected'],
  polypad_prepare_morpho_repay: ['morpho_prepare_disabled', 'morpho_unavailable', 'morpho_price_unavailable', 'not_found', 'ambiguous_market', 'market_not_approved', 'no_debt', 'repay_exceeds_debt', 'amount_too_large', 'confirm_large_required', 'insufficient_balance', 'simulation_reverted', 'payload_too_large', 'key_material_rejected'],
  polypad_prepare_morpho_add_collateral: ['morpho_prepare_disabled', 'morpho_unavailable', 'morpho_price_unavailable', 'not_found', 'ambiguous_market', 'market_not_approved', 'amount_too_large', 'confirm_large_required', 'insufficient_balance', 'simulation_reverted', 'payload_too_large', 'key_material_rejected'],
  polypad_prepare_morpho_withdraw_collateral: ['morpho_prepare_disabled', 'morpho_unavailable', 'morpho_price_unavailable', 'not_found', 'ambiguous_market', 'market_not_approved', 'health_factor_too_low', 'no_collateral', 'withdraw_exceeds_collateral', 'simulation_reverted', 'payload_too_large', 'key_material_rejected'],
  polypad_prepare_morpho_close: ['morpho_prepare_disabled', 'morpho_unavailable', 'morpho_price_unavailable', 'not_found', 'ambiguous_market', 'market_not_approved', 'no_position', 'insufficient_balance', 'simulation_reverted', 'payload_too_large', 'key_material_rejected'],
  polypad_stock_token_prices: ['stock_tokens_disabled', 'stock_tokens_unavailable'],
  polypad_stock_token_overview: ['stock_tokens_disabled', 'stock_tokens_unavailable'],
  polypad_stock_token_assets: ['stock_tokens_disabled', 'stock_tokens_unavailable'],
  polypad_quote_stock_token_trade: ['stock_tokens_disabled', 'stock_tokens_unavailable', 'stock_token_halted'],
  polypad_prepare_stock_token_trade: ['stock_tokens_disabled', 'stock_tokens_unavailable', 'stock_token_halted', 'confirm_large_required', 'no_swap_route', 'swap_build_failed', 'insufficient_balance', 'simulation_reverted', 'payload_too_large', 'key_material_rejected'],
  polypad_token_research: ['research_unavailable', 'not_found', 'ambiguous_project'],
  polypad_defi_yields: ['research_unavailable'],
  polypad_market_prices: ['research_unavailable'],
  polypad_market_signals: ['research_unavailable', 'not_found'],
  polypad_prediction_markets: ['research_unavailable', 'not_found'],
  polypad_web_research: ['research_unavailable', 'exa_not_configured'],
  polypad_kraken_markets: ['markets_unavailable'],
  polypad_kraken_paper_trade: ['markets_unavailable'],
  polypad_gemini_markets: ['markets_unavailable'],
  polypad_chainlink_prices: ['markets_unavailable'],
  polypad_hood_analytics: ['dune_not_configured', 'dune_unavailable'],
  polypad_dexscreener_pools: ['dexscreener_unavailable'],
  polypad_social_calls: ['api_key_required', 'socialscan_not_configured', 'socialscan_unavailable'],
  polypad_social_token_traders: ['api_key_required', 'socialscan_not_configured', 'socialscan_unavailable'],
  polypad_social_trader_pnl: ['api_key_required', 'socialscan_not_configured', 'socialscan_unavailable'],
  polypad_social_wallet_owner: ['api_key_required', 'socialscan_not_configured', 'socialscan_unavailable'],
  polypad_social_trades: ['api_key_required', 'socialscan_not_configured', 'socialscan_unavailable'],
  polypad_raeto_trust_check: ['raeto_unavailable'],
  polypad_raeto_models: ['raeto_unavailable'],
  polypad_raeto_route_preview: ['raeto_unavailable'],
  polypad_stripe_reads: ['api_key_required', 'stripe_not_configured', 'stripe_unavailable'],
  polypad_shop_search: ['shop_unavailable'],
  polypad_meta_ads: ['api_key_required', 'meta_ads_not_configured', 'meta_ads_unavailable'],
  polypad_model_ask: ['api_key_required', 'model_not_configured', 'model_unavailable', 'gemini_not_configured', 'openai_not_configured', 'anthropic_not_configured'],
  polypad_slack_search: ['api_key_required', 'slack_not_configured', 'slack_unavailable'],
  polypad_notion_search: ['api_key_required', 'notion_not_configured', 'notion_unavailable'],
};

/** Example values for the fields the tools take. Public addresses only. */
const SWARM_TOKEN = '0x3Da9244DDE38284017fD15e45d1Fdf66D3617B4B';
const POLYFUND = '0x7c1d31629ac68aebe83f230edbc7eacfc26285ef';
const RUGS_LAYERS = '0x359Ec209361bEdC9a09a5e622605481CACb1AD06';
const EXAMPLE_WALLET = '0x1111111111111111111111111111111111111111';
const POLYFUND_CREATE_TX = '0x2a4c03794a3195f7a56120f488978d7d6f3a15e8ced3c964d8d55438f65704be';
const SWARM_IMAGE = 'ipfs://bafybeihk6cgm5ndcrmy6cucrqz44xzqxa3sz3vkqmasj6ubfnpai7rwrkm';

const SAMPLES: Record<string, unknown> = {
  token: SWARM_TOKEN,
  from: EXAMPLE_WALLET,
  address: EXAMPLE_WALLET,
  manager: EXAMPLE_WALLET,
  fund: POLYFUND,
  hash: POLYFUND_CREATE_TX,
  collection: RUGS_LAYERS,
  text: 'What tokens launched today?',
  name: 'Example Token',
  symbol: 'EXMPL',
  description: 'An example token launched through the API.',
  amountEth: '0.01',
  amountWei: '10000000000000000',
  amount: '1000000000000000000',
  mintPriceEth: '0.01',
  mintPriceWei: '10000000000000000',
  raiseCapEth: '2',
  raiseCapWei: '2000000000000000000',
  maxPriceEth: '0.01',
  maxPriceWei: '10000000000000000',
  devBuyEth: '0.001',
  launchDelay: '0',
  q: 'SWARM',
  asset: 'POLYDASH',
  imageUri: SWARM_IMAGE,
  repository: 'https://github.com/polydash-labs/Polydash',
  socialLinks: ['https://x.com/Polydash_'],
  assets: ['POLYDASH'],
  ids: ['1'],
  agentId: '20741',
  limit: 12,
  quantity: 1,
  listingId: 1,
  templateId: 6,
  creatorFeeBps: 100,
  entryFeeBps: 0,
  raiseDurationDays: 7,
  minSkinBps: 0,
  slippageBps: 100,
  percentOfBalance: 50,
  agentMark: true,
  ref: 'grok',
  recipient: 'Quant Trader',
  payee: EXAMPLE_WALLET,
  invoice: 'example-invoice-code',
  nonUsPerson: true,
  amountUsd: '10',
  side: 'buy',
  what: 'assets',
  note: 'Thanks for the report',
  url: 'https://polypad.family/api/x402/products/token-report?address=0x319525528f42167eF7fC18b77b889958080568e4',
  systemPrompt: 'You are a helpful youth baseball sports agent.',
  messages: [{ role: 'user', content: 'What should I work on to get recruited?' }],
  temperature: 0.7,
  maxTokens: 600,
  pair: 'BTC',
  feed: 'ETH',
  sql: "SELECT token_bought_symbol AS symbol, SUM(amount_usd) AS volume_usd FROM dex.trades WHERE blockchain = 'robinhood' AND block_time >= NOW() - INTERVAL '24' HOUR GROUP BY 1 ORDER BY 2 DESC LIMIT 10",
  executionId: '00000000-0000-0000-0000-000000000000',
  email: 'investor@example.com',
  status: 'open',
  shop: 'example.myshopify.com',
  productId: 'gid://shopify/Product/123456789',
  cartId: 'gid://shopify/Cart/abcdef',
  adAccountId: '123456789012345',
  objective: 'OUTCOME_TRAFFIC',
  campaignId: '123456789012345',
  adsetId: '123456789012345',
  creativeId: '123456789012345',
  targetingJson: '{"geo_locations":{"countries":["US"]}}',
  prompt: 'Summarize the Polyfund in one sentence.',
  model: 'gemini-3.8-flash',
  channel: 'C0123456789',
  pageId: '12345678-1234-1234-1234-123456789012',
  interval: 60,
  entryPriceUsd: 60000,
};

function sampleFor(field: string, schema: Record<string, unknown>, toolName?: string): unknown {
  if (toolName?.startsWith('polypad_settle_') && field === 'symbol') return 'NVDA';
  if (toolName === 'polypad_settle_create_invoice' && field === 'amountUsd') return 10;
  if (field in SAMPLES) return SAMPLES[field];
  const s = schema as { enum?: unknown[]; minimum?: number; type?: string };
  if (Array.isArray(s.enum) && s.enum.length > 0) return s.enum[0];
  if (s.type === 'integer') return s.minimum ?? 1;
  if (s.type === 'boolean') return true;
  if (s.type === 'array') return [];
  return 'example';
}

function main() {
  // Which tools tools/list returns right now — flag-gated tools are hidden
  // while their flag is off. Written per tool so the /docs/tools page (and
  // /build's tool list) can show exactly what a client can call today.
  const visibleNames = new Set(visibleTools().map((t) => t.name));
  const tools = TOOLS.map((t) => {
    if (!t.description) throw new Error(`Tool ${t.name} has no description`);
    const group = GROUPS[t.name];
    if (!group) throw new Error(`Tool ${t.name} has no group in GROUPS — add one`);

    const props = (t.inputSchema.properties ?? {}) as Record<string, Record<string, unknown>>;
    const required = new Set(t.inputSchema.required ?? []);
    const exampleArgs: Record<string, unknown> = {};
    for (const field of Object.keys(props)) {
      if (required.has(field)) exampleArgs[field] = sampleFor(field, props[field], t.name);
    }

    const errorCodes = [...new Set([...UNIVERSAL_ERRORS, ...(TOOL_ERRORS[t.name] ?? [])])];
    for (const code of errorCodes) {
      if (!(code in KNOWN_ERRORS)) throw new Error(`Tool ${t.name} lists unknown error code "${code}" — add it to KNOWN_ERRORS`);
    }

    const mcpCall = {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: t.name, arguments: exampleArgs },
    };
    const exampleMcp = `curl -X POST "${MCP_URL}" -H "content-type: application/json" -d '${JSON.stringify(mcpCall)}'`;
    let exampleCurl: string;
    if (t.method === 'GET') {
      const qs = Object.entries(exampleArgs)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join('&');
      exampleCurl = `curl "${REST_BASE}/${t.path}${qs ? `?${qs}` : ''}"`;
    } else {
      exampleCurl = `curl -X POST "${REST_BASE}/${t.path}" -H "content-type: application/json" -d '${JSON.stringify(exampleArgs)}'`;
    }

    return {
      name: t.name,
      title: t.title,
      description: t.description,
      group,
      /** True when tools/list returns this tool right now (false for flag-gated tools while their flag is off). */
      visible: visibleNames.has(t.name),
      kind: t.kind,
      /** True when the tool requires a valid Polypad API key (Pro tier); false for the public tools. */
      requiresApiKey: !!t.requiresApiKey,
      method: t.method,
      path: t.path,
      inputs: Object.entries(props).map(([field, schema]) => ({
        field,
        type: typeof schema.type === 'string' ? schema.type : 'value',
        required: required.has(field),
        description: typeof schema.description === 'string' ? schema.description : '',
        ...(Array.isArray((schema as { enum?: unknown[] }).enum) ? { enum: (schema as { enum: unknown[] }).enum } : {}),
      })),
      exampleArgs,
      exampleCurl,
      exampleMcp,
      errors: errorCodes.map((code) => ({ code, status: KNOWN_ERRORS[code].status, meaning: KNOWN_ERRORS[code].meaning })),
    };
  });

  const out = {
    _generated: {
      by: 'scripts/generate-tool-reference.ts',
      source: 'lib/agents-api/v2/tools.ts',
      note: 'Do not edit by hand. Edit the tool definitions (or the sample/error maps in the script) and re-run: npx tsx scripts/generate-tool-reference.ts',
      toolCount: tools.length,
      /** Tools tools/list returns right now (flag-gated tools hidden while off). Same number the site's "N MCP tools" stats show. */
      visibleToolCount: visibleNames.size,
    },
    /** Full error-code table, sorted by HTTP status then code. */
    errors: Object.entries(KNOWN_ERRORS)
      .map(([code, e]) => ({ code, status: e.status, meaning: e.meaning }))
      .sort((a, b) => a.status - b.status || a.code.localeCompare(b.code)),
    tools,
  };
  writeFileSync(OUT, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`Wrote ${OUT} (${tools.length} tools)`);
}

main();
