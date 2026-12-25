/**
 * Generic broker action cards (all-features PR 1).
 *
 * One server-authored "action" card type covers every Polypad
 * write/prepare tool that does not already have a dedicated card
 * (swap quote, pay, escrow, Polyfund mint keep theirs). The catalog
 * below is the single source of truth for each action: plain-language
 * label, typed form fields, server-side validation/sanitization,
 * display rows, warnings, and the safety verdict shown before
 * Approve.
 *
 * Safety shape (same as the dedicated cards):
 * - The form is only a form. Submitting it builds a pending-approval
 *   card server-side (POST /api/cards/action) with the validated tool
 *   + arguments stored on the card. Nothing is prepared or sent.
 * - Approve is an explicit tap (caution actions need the extra
 *   "I understand" tap first). Only then does POST /api/cards/sign
 *   prepare unsigned transactions — reading the tool and arguments
 *   from the stored card only, re-validated here, never from the
 *   client at signing time. The user's wallet signs; Poly never
 *   signs, never holds money, never auto-executes.
 * - `confirmLarge` is never accepted from the client and never stored
 *   on the card. It is added at prepare time only, after the explicit
 *   card approval, for amounts the tool treats as large — and the
 *   card discloses that approving is that confirmation.
 * - Stock-token trades require a non-US attestation checkbox. The
 *   server fails closed without it, at card build and again at
 *   signing. No copy anywhere claims US availability.
 * - Poly fee: $0.00 unless a mapped known-USD trade fee applies
 *   (stock-token trades carry a known USD amount and use the trade
 *   "quote" rate). A fee is never guessed from an ETH or token amount.
 *
 * Field schemas mirror the live Polypad MCP input schemas (95 tools,
 * checked Dec 14, 2026). Server-only arguments (`from`, `ref`,
 * `walletToken`, `returnUrl`, `confirmLarge`) are not form fields and
 * are rejected if a client sends them. Chain fields are not exposed:
 * signing/verification here is Robinhood Chain only, so the tools'
 * Hood default applies.
 */

import { brokerFeeBps, computeBrokerFee } from "./broker-fees.ts";
import type { BrokerCard } from "./broker-cards.ts";

export type ActionFieldKind =
  | "text"
  | "textarea"
  | "token_ref"
  | "address"
  | "url"
  | "image_url"
  | "ticker"
  | "decimal"
  | "eth"
  | "usd"
  | "integer"
  | "percent_bps"
  | "eth_wei"
  | "select"
  | "checkbox"
  | "csv_symbols"
  | "csv_urls"
  | "bytes32"
  | "market_ref";

export interface ActionField {
  /** Tool argument name (or the attestation pseudo-field). */
  name: string;
  label: string;
  kind: ActionFieldKind;
  required?: boolean;
  placeholder?: string;
  help?: string;
  min?: number;
  max?: number;
  maxLength?: number;
  options?: Array<{ value: string; label: string }>;
  /** Form starting value (string form), when a plain default helps. */
  defaultValue?: string;
  /** Non-US attestation: validated, never sent to the tool. */
  attestation?: boolean;
}

/** What the stored card carries: tool + validated args + display rows. */
export interface BrokerActionPayload {
  tool: string;
  label: string;
  args: Record<string, unknown>;
  rows: Array<{ label: string; value: string }>;
  /** Stock-token non-US attestation, recorded at card build. */
  attested_non_us?: boolean;
}

export interface BrokerActionDef {
  tool: string;
  label: string;
  group: string;
  /** One plain sentence for the form header / picker. */
  blurb: string;
  fields: ActionField[];
  verdict: "pass" | "caution" | "unknown";
  trustReason: string;
  hero: (args: Record<string, unknown>) => string;
  warnings: (args: Record<string, unknown>) => string[];
  /** Known USD value for the mapped trade fee, else null ($0.00). */
  feeAmountUsd?: (args: Record<string, unknown>) => number | null;
  /**
   * True when this action needs the tool's confirmLarge flag. Added
   * only at prepare time, after explicit card approval.
   */
  confirmLarge?: (args: Record<string, unknown>) => boolean;
  /** Cross-field rules. Return a plain error, or null. May tidy args. */
  validateExtra?: (args: Record<string, unknown>) => string | null;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HEX_KEY = /^(0x)?[0-9a-fA-F]{64}$/;
const DECIMAL = /^[0-9]+(\.[0-9]+)?$/;

function s(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function shortAddress(value: string): string {
  return ADDRESS.test(value) ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;
}

const slippageField: ActionField = {
  name: "slippageBps",
  label: "Price-move limit (%)",
  kind: "percent_bps",
  min: 0,
  max: 10,
  defaultValue: "1",
  help: "If the price moves more than this before your trade lands, it stops instead of filling at a worse price.",
};

const LARGE_CONFIRM_WARNING =
  "This is a large amount. Approving this card is your confirmation of the amount — check it carefully before you approve.";

function swapDecimals(token: string): number | null {
  const sym = token.trim().toUpperCase();
  if (["ETH","WETH","POLYDASH","ARB"].includes(sym)) return 18;
  if (["USDG","USDC","USDT0"].includes(sym)) return 6;
  return null;
}
function toBaseUnits(amount: string, decimals: number): string | null {
  if (!DECIMAL.test(amount)) return null;
  const [whole, frac = ""] = amount.split(".");
  if (frac.length > decimals) return null;
  return (BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0")).toString();
}
function fromBaseUnits(base: string, decimals: number): string {
  if (!/^[0-9]+$/.test(base)) return base;
  const v = BigInt(base); const d = 10n ** BigInt(decimals);
  const frac = (v % d).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${v / d}.${frac}` : `${v / d}`;
}

export const BROKER_ACTIONS: BrokerActionDef[] = [
  {
    tool: "polypad_prepare_buy",
    label: "Buy a token",
    group: "Trade",
    blurb: "Buy a launch token with ETH. You check the card, approve, then sign in your wallet.",
    verdict: "unknown",
    trustReason:
      "No safety check runs on this card. New tokens can lose value fast, and lookalike names are a common scam — check the token carefully before you sign.",
    fields: [
      { name: "token", label: "Token (symbol, name, or address)", kind: "token_ref", required: true, placeholder: "POLYDASH or 0x…" },
      { name: "amountEth", label: "ETH to spend", kind: "eth", required: true, placeholder: "0.01" },
      slippageField,
    ],
    hero: (a) => `Buy ${s(a, "token")} with ${s(a, "amountEth")} ETH`,
    warnings: (a) => (Number(s(a, "amountEth")) > 1 ? [LARGE_CONFIRM_WARNING] : []),
    confirmLarge: (a) => Number(s(a, "amountEth")) > 1,
  },
  {
    tool: "polypad_prepare_sell",
    label: "Sell a token",
    group: "Trade",
    blurb: "Sell some or all of a launch token for ETH. You check the card, approve, then sign in your wallet.",
    verdict: "unknown",
    trustReason:
      "No safety check runs on this card. Prices move fast — the ETH you get is set when your trade lands, within your price-move limit.",
    fields: [
      { name: "token", label: "Token (symbol, name, or address)", kind: "token_ref", required: true, placeholder: "POLYDASH or 0x…" },
      {
        name: "percentOfBalance",
        label: "How much of your balance to sell (%)",
        kind: "integer",
        required: true,
        min: 1,
        max: 100,
        placeholder: "50",
        help: "100 sells everything in the wallet that signs.",
      },
      slippageField,
    ],
    hero: (a) => `Sell ${s(a, "percentOfBalance")}% of your ${s(a, "token")}`,
    warnings: () => [],
  },
  {
    tool: "polypad_prepare_swap",
    label: "Swap tokens",
    group: "Trade",
    blurb: "Swap one token for another at the best route. You check the card, approve, then sign in your wallet.",
    verdict: "unknown",
    trustReason: "No safety check runs on this card. Prices move fast — check both tokens carefully, lookalike names are a common scam.",
    fields: [
      { name: "tokenIn", label: "Token you give (ETH, USDG, POLYDASH, or address)", kind: "token_ref", required: true, placeholder: "ETH" },
      { name: "tokenOut", label: "Token you get", kind: "token_ref", required: true, placeholder: "USDG" },
      { name: "amountIn", label: "Amount to swap", kind: "decimal", required: true, placeholder: "0.01", help: "Plain amount, like 0.01 ETH or 100 USDG. For a token address, enter smallest units." },
      { name: "chain", label: "Chain", kind: "select", defaultValue: "hood", options: [{ value: "hood", label: "Robinhood Chain" }, { value: "arbitrum", label: "Arbitrum" }] },
      slippageField,
    ],
    hero: (a) => { const d = swapDecimals(s(a, "tokenIn")); return `Swap ${d == null ? s(a, "amountIn") : fromBaseUnits(s(a, "amountIn"), d)} ${s(a, "tokenIn")} for ${s(a, "tokenOut")}`; },
    warnings: () => [],
    validateExtra: (a) => {
      const d = swapDecimals(s(a, "tokenIn"));
      if (d == null) {
        if (!/^[0-9]+$/.test(s(a, "amountIn"))) return "For a token address, enter the amount in smallest units (a whole number). Nothing was sent.";
        return null;
      }
      const base = toBaseUnits(s(a, "amountIn"), d);
      if (!base || base === "0") return "Check the swap amount. Nothing was sent.";
      a.amountIn = base;
      return null;
    },
  },
  {
    tool: "polypad_prepare_stock_token_trade",
    label: "Trade a stock token",
    group: "Trade",
    blurb: "Buy or sell a Robinhood stock token with USDG. Stock tokens are not available to US persons.",
    verdict: "caution",
    trustReason:
      "Stock tokens are not available to US persons. This card only works with your non-US attestation below, and the trade can still be refused. Prices move — no returns are promised.",
    fields: [
      { name: "symbol", label: "Stock ticker", kind: "ticker", required: true, placeholder: "AAPL" },
      {
        name: "side",
        label: "Buy or sell",
        kind: "select",
        required: true,
        options: [
          { value: "buy", label: "Buy (spend USDG)" },
          { value: "sell", label: "Sell (receive USDG)" },
        ],
        defaultValue: "buy",
      },
      { name: "amountUsd", label: "Amount in US dollars", kind: "usd", required: true, min: 1, max: 25_000, placeholder: "100" },
      slippageField,
      {
        name: "nonUsAttestation",
        label: "I confirm I am not a US person and I am not in the United States",
        kind: "checkbox",
        required: true,
        attestation: true,
        help: "Stock tokens are restricted for US persons. Without this confirmation the card cannot be built or signed.",
      },
    ],
    hero: (a) =>
      `${s(a, "side") === "sell" ? "Sell" : "Buy"} $${Number(s(a, "amountUsd")).toFixed(2)} of ${s(a, "symbol")} stock token`,
    warnings: (a) => [
      "Stock tokens are not available to US persons. Only continue if your attestation is true.",
      ...(Number(s(a, "amountUsd")) > 1000 ? [LARGE_CONFIRM_WARNING] : []),
    ],
    feeAmountUsd: (a) => Number(s(a, "amountUsd")) || null,
    confirmLarge: (a) => Number(s(a, "amountUsd")) > 1000,
  },
  {
    tool: "polypad_prepare_nft_buy",
    label: "Buy or mint an NFT",
    group: "NFTs",
    blurb: "Buy a marketplace listing, or mint from a collection. Fill in one of the two.",
    verdict: "unknown",
    trustReason:
      "No safety check runs on this card. Check the listing or collection carefully — NFT purchases can't be undone.",
    fields: [
      { name: "listingId", label: "Marketplace listing number", kind: "integer", min: 1, placeholder: "12", help: "For buying a listed NFT. Leave blank to mint instead." },
      { name: "collection", label: "Collection address (to mint)", kind: "address", placeholder: "0x…" },
      { name: "collectionName", label: "…or collection name (to mint)", kind: "text", maxLength: 80, placeholder: "Collection name" },
      { name: "quantity", label: "How many to mint", kind: "integer", min: 1, max: 50, defaultValue: "1" },
    ],
    hero: (a) =>
      a.listingId != null
        ? `Buy NFT listing #${s(a, "listingId")}`
        : `Mint ${s(a, "quantity") || "1"} NFT${s(a, "quantity") === "1" ? "" : "s"} from ${s(a, "collectionName") || shortAddress(s(a, "collection"))}`,
    warnings: () => [
      "If this costs more than 1 ETH, approving this card is your confirmation of the amount — check the price when you sign.",
    ],
    // The price is only known at prepare time; card approval is the
    // explicit confirmation, disclosed in the warning above.
    confirmLarge: () => true,
    validateExtra: (a) => {
      const listing = a.listingId != null;
      const mint = Boolean(s(a, "collection") || s(a, "collectionName"));
      if (listing && mint) return "Pick one: a listing number to buy, or a collection to mint from — not both.";
      if (!listing && !mint) return "Add a listing number to buy, or a collection address or name to mint from.";
      if (listing) delete a.quantity;
      return null;
    },
  },
  {
    tool: "polypad_prepare_nft_create",
    label: "Create an NFT collection",
    group: "NFTs",
    blurb: "Create a fixed-price NFT collection. Creating costs gas only; people then mint at your price.",
    verdict: "unknown",
    trustReason:
      "Collection details are public and hard to change after creation. Check the name, artwork, price, and royalty before you sign.",
    fields: [
      { name: "name", label: "Collection name", kind: "text", required: true, maxLength: 64, placeholder: "My collection" },
      { name: "symbol", label: "Symbol", kind: "text", required: true, maxLength: 10, placeholder: "MINE" },
      { name: "imageUri", label: "Artwork link (https:// or ipfs://)", kind: "image_url", required: true, placeholder: "https://…" },
      { name: "description", label: "Description", kind: "textarea", maxLength: 500, placeholder: "What is this collection?" },
      { name: "maxSupply", label: "How many editions", kind: "integer", min: 1, max: 10_000, defaultValue: "25" },
      { name: "mintPriceEth", label: "Mint price per edition (ETH)", kind: "eth", defaultValue: "0.001", help: "Above 0, up to 10 ETH." },
      { name: "royaltyBps", label: "Creator royalty on resales (%)", kind: "percent_bps", min: 0, max: 15, defaultValue: "10" },
      { name: "maxPerWallet", label: "Max mints per wallet", kind: "integer", min: 1, max: 100, defaultValue: "5" },
    ],
    hero: (a) => `Create NFT collection “${s(a, "name")}”`,
    warnings: () => [
      "Polypad may refuse this if collection creation is limited to approved business accounts — if so, nothing is sent and the card will say why.",
    ],
    validateExtra: (a) => {
      if (s(a, "mintPriceEth") && Number(s(a, "mintPriceEth")) > 10)
        return "Mint price can be at most 10 ETH per edition.";
      return null;
    },
  },
  {
    tool: "polypad_prepare_fund_create",
    label: "Create a tokenized fund",
    group: "Tokenized funds",
    blurb: "Start your own tokenized fund from a published Strategy. You manage it; buyers hold shares.",
    verdict: "caution",
    trustReason:
      "Running a tokenized fund is a real responsibility: other people's money, public rules, and no promised returns. Fund contracts are not audited. Check every detail before you sign.",
    fields: [
      { name: "name", label: "Tokenized fund name", kind: "text", required: true, maxLength: 64, placeholder: "My Growth Fund" },
      { name: "symbol", label: "Ticker", kind: "text", required: true, maxLength: 16, placeholder: "MGFUND" },
      {
        name: "templateId",
        label: "Strategy number",
        kind: "integer",
        min: 1,
        placeholder: "1",
        help: "From the published Strategies on Polypad. Or list the assets below and we match a Strategy.",
      },
      {
        name: "assets",
        label: "…or assets it should hold (comma-separated)",
        kind: "csv_symbols",
        placeholder: "POLYDASH, ETH",
      },
      { name: "mintPriceEth", label: "Price per share (ETH)", kind: "eth", placeholder: "0.01" },
      { name: "raiseCapEth", label: "Raise goal (ETH)", kind: "eth", placeholder: "2" },
      { name: "raiseDurationDays", label: "Raise length (days)", kind: "integer", min: 1, max: 30, defaultValue: "7" },
      { name: "entryFeeBps", label: "Manager entry fee (%)", kind: "percent_bps", min: 0, max: 5, defaultValue: "0" },
      { name: "imageUri", label: "Image link (https:// or ipfs://)", kind: "image_url", placeholder: "https://…" },
    ],
    hero: (a) => `Create tokenized fund “${s(a, "name")}” (${s(a, "symbol")})`,
    warnings: () => [
      "After creating, you still need to buy your own first shares (manager skin) before others can join — the signing steps will say what is next.",
      "No returns are promised to anyone. Value can go down.",
    ],
    validateExtra: (a) => {
      if (a.templateId == null && !(Array.isArray(a.assets) && a.assets.length > 0))
        return "Add a Strategy number, or list the assets the tokenized fund should hold so we can match a Strategy.";
      return null;
    },
  },
  {
    tool: "polypad_prepare_fund_mint",
    label: "Buy tokenized fund shares",
    group: "Tokenized funds",
    blurb: "Buy shares of a tokenized fund. You check the card, approve, then sign in your wallet.",
    verdict: "unknown",
    trustReason: "No safety check runs on this card. A tokenized fund can lose value — read its Strategy and holdings before you sign. Never a promise of returns.",
    fields: [
      { name: "fund", label: "Tokenized fund address", kind: "address", required: true, placeholder: "0x…" },
      { name: "quantity", label: "How many shares", kind: "integer", min: 1, max: 10000, defaultValue: "1" },
      { name: "chain", label: "Chain", kind: "select", defaultValue: "hood", options: [{ value: "hood", label: "Robinhood Chain" }, { value: "arbitrum", label: "Arbitrum" }] },
    ],
    hero: (a) => `Buy ${s(a, "quantity") || "1"} tokenized fund share(s)`,
    warnings: () => [],
  },
  {
    tool: "polypad_prepare_fund_mint_from_earnings",
    label: "Invest earnings in a tokenized fund",
    group: "Tokenized funds",
    blurb: "Use USDG earnings in your wallet to buy shares of an open tokenized fund.",
    verdict: "unknown",
    trustReason:
      "This swaps your USDG for ETH, then buys fund shares. This is not a savings account — value can go down and no returns are promised.",
    fields: [
      { name: "fund", label: "Tokenized fund address", kind: "address", required: true, placeholder: "0x…" },
      { name: "quantity", label: "How many shares", kind: "integer", min: 1, max: 10_000, defaultValue: "1" },
      slippageField,
    ],
    hero: (a) => `Buy ${s(a, "quantity") || "1"} tokenized fund share${s(a, "quantity") === "1" ? "" : "s"} with your earnings`,
    warnings: () => [
      "If this costs more than 1 ETH, approving this card is your confirmation of the amount — check the steps when you sign.",
    ],
    confirmLarge: () => true,
  },
  {
    tool: "polypad_prepare_fund_redeem",
    label: "Redeem tokenized fund shares",
    group: "Tokenized funds",
    blurb: "Exit a tokenized fund after its raise closes, or get a refund if the raise failed.",
    verdict: "pass",
    trustReason:
      "You receive your share of what the fund holds (or a refund if the raise failed). The exact amount is set on-chain when you sign.",
    fields: [
      { name: "fund", label: "Tokenized fund address", kind: "address", required: true, placeholder: "0x…" },
      {
        name: "quantity",
        label: "How many shares (blank = all of yours)",
        kind: "integer",
        min: 1,
        max: 10_000,
        placeholder: "All",
      },
    ],
    hero: (a) =>
      a.quantity != null
        ? `Redeem ${s(a, "quantity")} tokenized fund share${s(a, "quantity") === "1" ? "" : "s"}`
        : "Redeem all your tokenized fund shares",
    warnings: () => [],
  },
  {
    tool: "polypad_prepare_token_launch",
    label: "Launch a token",
    group: "Launch",
    blurb: "Launch a new token on Polypad. It goes live when you sign — check every detail first.",
    verdict: "caution",
    trustReason:
      "Launching a token is public and can't be undone. Most new tokens lose value. Never promise returns to buyers.",
    fields: [
      { name: "name", label: "Token name", kind: "text", required: true, maxLength: 64, placeholder: "My Token" },
      { name: "symbol", label: "Ticker", kind: "text", required: true, maxLength: 32, placeholder: "MINE" },
      { name: "creatorFeeBps", label: "Creator fee (%)", kind: "percent_bps", required: true, min: 0, max: 5, defaultValue: "1", help: "Your share of trading fees. 0 is allowed." },
      { name: "description", label: "Description", kind: "textarea", maxLength: 2000, placeholder: "What is this token for?" },
      { name: "imageUri", label: "Logo link (https:// or ipfs://)", kind: "image_url", placeholder: "https://…" },
      { name: "devBuyEth", label: "Buy some at launch (ETH, optional)", kind: "eth_wei", placeholder: "0" },
      {
        name: "agentMark",
        label: "Label it “Agent-launched”",
        kind: "checkbox",
        defaultValue: "true",
      },
      { name: "socialLinks", label: "Social links (comma-separated https://)", kind: "csv_urls", placeholder: "https://x.com/…" },
      { name: "repository", label: "Code repository (https://github.com/…)", kind: "url", placeholder: "https://github.com/owner/repo" },
    ],
    hero: (a) => `Launch token ${s(a, "name")} (${s(a, "symbol")})`,
    warnings: () => [
      "Anyone can buy and sell this token once it launches. The name, ticker, and fee are public.",
    ],
    validateExtra: (a) => {
      if (s(a, "repository") && !s(a, "repository").startsWith("https://github.com/"))
        return "Repository link must start with https://github.com/.";
      return null;
    },
  },
  {
    tool: "x402_cross_chain_pay",
    label: "Pay an x402 link",
    group: "Payments",
    blurb: "Pay a paid API link (x402) from your wallet, bridging from the other chain if needed.",
    verdict: "caution",
    trustReason:
      "You are paying a link that asks for money. Only pay links you trust — check the address carefully. Payments can't be undone.",
    fields: [
      {
        name: "url",
        label: "x402 link to pay (https://…)",
        kind: "url",
        required: true,
        placeholder: "https://api.example.com/paid",
        help: "The link must answer with an x402 payment request. The price is set by the link.",
      },
    ],
    hero: (a) => {
      try {
        return `Pay x402 link at ${new URL(s(a, "url")).host}`;
      } catch {
        return "Pay an x402 link";
      }
    },
    warnings: () => [
      "The price is set by the link, not by Poly. Check the amount in your wallet before you sign — if it looks wrong, don't sign.",
    ],
  },
  {
    tool: "polypad_stake_stake",
    label: "Stake tokens",
    group: "Staking",
    blurb: "Put tokens into a staking pool to earn its rewards. You can unstake at any time.",
    verdict: "unknown",
    trustReason:
      "Rewards depend on the pool's live rate, which moves as people join or leave. Rewards are not promised.",
    fields: [
      { name: "pool", label: "Pool (name or address)", kind: "token_ref", required: true, placeholder: "Polydash Staking or 0x…" },
      { name: "amount", label: "Amount to stake", kind: "decimal", required: true, placeholder: "100.5", help: "In the pool's stake-token units." },
    ],
    hero: (a) => `Stake ${s(a, "amount")} in ${s(a, "pool")}`,
    warnings: () => [],
  },
  {
    tool: "polypad_stake_unstake",
    label: "Unstake tokens",
    group: "Staking",
    blurb: "Take your staked tokens back out of a pool. Pending rewards stay until you claim them.",
    verdict: "pass",
    trustReason: "Withdrawals are immediate. This returns your stake only — claim rewards separately.",
    fields: [
      { name: "pool", label: "Pool (name or address)", kind: "token_ref", required: true, placeholder: "Polydash Staking or 0x…" },
      { name: "amount", label: "Amount to unstake", kind: "decimal", placeholder: "250" },
      { name: "all", label: "Unstake everything in this pool", kind: "checkbox" },
    ],
    hero: (a) =>
      a.all === true ? `Unstake everything from ${s(a, "pool")}` : `Unstake ${s(a, "amount")} from ${s(a, "pool")}`,
    warnings: () => [],
    validateExtra: (a) => {
      if (a.all === true) {
        delete a.amount;
        return null;
      }
      delete a.all;
      if (!s(a, "amount")) return "Add an amount to unstake, or tick “Unstake everything”.";
      return null;
    },
  },
  {
    tool: "polypad_stake_claim",
    label: "Claim staking rewards",
    group: "Staking",
    blurb: "Claim the rewards waiting for your wallet in a staking pool. Your stake stays in the pool.",
    verdict: "pass",
    trustReason:
      "The pool takes its claim fee (1–5%, set by the pool creator) from the rewards. The signing step shows the exact amounts.",
    fields: [
      { name: "pool", label: "Pool (name or address)", kind: "token_ref", required: true, placeholder: "Polydash Staking or 0x…" },
    ],
    hero: (a) => `Claim rewards from ${s(a, "pool")}`,
    warnings: () => [],
  },
  {
    tool: "polypad_stake_create_pool",
    label: "Create a staking pool",
    group: "Staking",
    blurb: "Create a staking pool and fund its rewards. The full reward amount leaves your wallet when you sign.",
    verdict: "unknown",
    trustReason:
      "You fund all the rewards up front. Check both token addresses very carefully — lookalike tokens are a common scam.",
    fields: [
      { name: "name", label: "Pool name", kind: "text", required: true, maxLength: 64, placeholder: "My Staking Pool" },
      { name: "stakeToken", label: "Token people stake (address)", kind: "address", required: true, placeholder: "0x…" },
      { name: "rewardToken", label: "Reward token (address)", kind: "address", required: true, placeholder: "0x…" },
      { name: "rewardAmount", label: "Total rewards you fund", kind: "decimal", required: true, placeholder: "1000000", help: "In reward-token units. Pulled from your wallet when the pool is created." },
      { name: "durationDays", label: "Rewards pay out over (days)", kind: "integer", required: true, min: 1, max: 3650, defaultValue: "90" },
      { name: "claimFeeBps", label: "Claim fee (%)", kind: "percent_bps", min: 1, max: 5, defaultValue: "1", help: "Taken from rewards when people claim. Part goes to the platform." },
      { name: "maxTotalStake", label: "Cap on total staked (optional)", kind: "decimal", placeholder: "No cap" },
      { name: "description", label: "Description", kind: "textarea", maxLength: 280, placeholder: "What is this pool for?" },
    ],
    hero: (a) => `Create staking pool “${s(a, "name")}”`,
    warnings: () => ["The full reward amount is pulled from your wallet in the same transaction that creates the pool."],
  },

  {
    tool: "polypad_prepare_longbow_supply",
    label: "Supply to a Longbow vault",
    group: "Lending (Longbow)",
    blurb: "Deposit USDG (Core or Frontier vault) or WETH (ETH vault) into a Longbow lending vault to earn interest.",
    verdict: "unknown",
    trustReason:
      "Longbow settles on Morpho Blue and its contracts are not published as audited. Vault earnings move with borrower demand — APY is a reading, not a promise.",
    fields: [
      {
        name: "vault",
        label: "Vault",
        kind: "select",
        required: true,
        options: [
          { value: "core", label: "Core (USDG)" },
          { value: "frontier", label: "Frontier (USDG)" },
          { value: "eth", label: "ETH (WETH)" },
        ],
        defaultValue: "core",
      },
      { name: "amountUsdg", label: "USDG to supply (Core/Frontier)", kind: "decimal", placeholder: "100" },
      { name: "amountEth", label: "WETH to supply (ETH vault)", kind: "eth", placeholder: "0.1" },
    ],
    hero: (a) =>
      s(a, "vault") === "eth"
        ? `Supply ${s(a, "amountEth")} WETH to the Longbow ETH vault`
        : `Supply ${s(a, "amountUsdg")} USDG to the Longbow ${s(a, "vault")} vault`,
    warnings: () => [
      "If this is a large amount, approving this card is your confirmation — check the steps when you sign.",
    ],
    confirmLarge: (a) => s(a, "vault") !== "eth" || Number(s(a, "amountEth")) > 1,
    validateExtra: (a) => {
      if (s(a, "vault") === "eth") {
        if (!s(a, "amountEth")) return "Add the WETH amount for the ETH vault.";
        if (s(a, "amountUsdg")) return "The ETH vault takes WETH — clear the USDG amount, or pick Core/Frontier.";
      } else {
        if (!s(a, "amountUsdg")) return "Add the USDG amount for this vault.";
        if (s(a, "amountEth")) return "This vault takes USDG — clear the WETH amount, or pick the ETH vault.";
      }
      return null;
    },
  },
  {
    tool: "polypad_prepare_longbow_borrow",
    label: "Borrow on Longbow",
    group: "Lending (Longbow)",
    blurb: "Borrow USDG against collateral in a Longbow market. You can post new WETH collateral in the same action.",
    verdict: "caution",
    trustReason:
      "Borrowing is risky: if your collateral falls in value, your position can be liquidated and you can lose it. Interest accrues on the debt. Longbow contracts are not published as audited.",
    fields: [
      { name: "market", label: "Market (e.g. ETH, NVDA, SPY)", kind: "market_ref", required: true, placeholder: "ETH" },
      { name: "amountUsdg", label: "USDG to borrow", kind: "decimal", required: true, placeholder: "100" },
      { name: "collateralAmountEth", label: "New WETH collateral to post (optional)", kind: "eth", placeholder: "0.1", help: "WETH-collateral markets only. Leave blank to borrow against collateral already posted." },
    ],
    hero: (a) => `Borrow ${s(a, "amountUsdg")} USDG on Longbow (${s(a, "market")})`,
    warnings: () => [
      "If the price moves against you, your collateral can be liquidated. The signing steps show your health factor and liquidation price — check them before you sign.",
      "Approving this card is your confirmation of the amount.",
    ],
    confirmLarge: () => true,
  },
  {
    tool: "polypad_prepare_longbow_repay",
    label: "Repay a Longbow loan",
    group: "Lending (Longbow)",
    blurb: "Repay USDG debt in a Longbow market, in part or in full.",
    verdict: "pass",
    trustReason: "Repaying reduces your debt and liquidation risk. The signing steps show the debt left after.",
    fields: [
      { name: "market", label: "Market (e.g. ETH, NVDA, SPY)", kind: "market_ref", required: true, placeholder: "ETH" },
      { name: "amountUsdg", label: "USDG to repay", kind: "decimal", placeholder: "100" },
      { name: "all", label: "Repay the whole debt", kind: "checkbox" },
    ],
    hero: (a) =>
      a.all === true
        ? `Repay your whole Longbow debt (${s(a, "market")})`
        : `Repay ${s(a, "amountUsdg")} USDG on Longbow (${s(a, "market")})`,
    warnings: () => ["Approving this card is your confirmation of the amount."],
    confirmLarge: () => true,
    validateExtra: (a) => {
      if (a.all === true) {
        delete a.amountUsdg;
        return null;
      }
      delete a.all;
      if (!s(a, "amountUsdg")) return "Add an amount to repay, or tick “Repay the whole debt”.";
      return null;
    },
  },
  {
    tool: "polypad_prepare_longbow_add_collateral",
    label: "Add Longbow collateral",
    group: "Lending (Longbow)",
    blurb: "Post more collateral in a Longbow market to make your position safer.",
    verdict: "pass",
    trustReason: "More collateral raises your health factor and lowers liquidation risk.",
    fields: [
      { name: "market", label: "Market (e.g. ETH, NVDA, SPY)", kind: "market_ref", required: true, placeholder: "ETH" },
      { name: "amountEth", label: "WETH collateral to post", kind: "eth", required: true, placeholder: "0.1", help: "WETH-collateral markets only." },
    ],
    hero: (a) => `Add ${s(a, "amountEth")} WETH collateral on Longbow (${s(a, "market")})`,
    warnings: (a) => (Number(s(a, "amountEth")) > 1 ? [LARGE_CONFIRM_WARNING] : []),
    confirmLarge: (a) => Number(s(a, "amountEth")) > 1,
  },
  {
    tool: "polypad_prepare_longbow_withdraw_collateral",
    label: "Withdraw Longbow collateral",
    group: "Lending (Longbow)",
    blurb: "Take collateral back out of a Longbow market, in part or in full.",
    verdict: "unknown",
    trustReason:
      "Withdrawing collateral makes any open loan riskier. It is refused if your health factor after would fall below the safety floor.",
    fields: [
      { name: "market", label: "Market (e.g. ETH, NVDA, SPY)", kind: "market_ref", required: true, placeholder: "ETH" },
      { name: "amountEth", label: "WETH collateral to withdraw", kind: "eth", placeholder: "0.1", help: "WETH-collateral markets only." },
      { name: "all", label: "Withdraw all posted collateral", kind: "checkbox" },
    ],
    hero: (a) =>
      a.all === true
        ? `Withdraw all collateral from Longbow (${s(a, "market")})`
        : `Withdraw ${s(a, "amountEth")} WETH collateral from Longbow (${s(a, "market")})`,
    warnings: () => ["Check the health factor in the signing steps before you sign — a thinner position liquidates sooner."],
    validateExtra: (a) => {
      if (a.all === true) {
        delete a.amountEth;
        return null;
      }
      delete a.all;
      if (!s(a, "amountEth")) return "Add an amount to withdraw, or tick “Withdraw all posted collateral”.";
      return null;
    },
  },
  {
    tool: "polypad_prepare_longbow_close",
    label: "Close a Longbow position",
    group: "Lending (Longbow)",
    blurb: "Repay the whole debt and withdraw all posted collateral in one action.",
    verdict: "pass",
    trustReason: "Closing ends the loan: debt repaid in full, collateral back in your wallet. Your wallet must hold enough USDG to repay.",
    fields: [
      { name: "market", label: "Market (e.g. ETH, NVDA, SPY)", kind: "market_ref", required: true, placeholder: "ETH" },
    ],
    hero: (a) => `Close your Longbow position (${s(a, "market")})`,
    warnings: () => [],
  },
  {
    tool: "polypad_prepare_longbow_multiply",
    label: "Longbow multiply (leverage)",
    group: "Lending (Longbow)",
    blurb: "Borrow USDG against WETH, swap it for more WETH, and post that as more collateral — leveraged ETH exposure in one action.",
    verdict: "caution",
    trustReason:
      "Multiply is leverage: gains and losses are magnified, and a price drop can liquidate your collateral. Interest accrues on the borrowed USDG. Longbow contracts are not published as audited.",
    fields: [
      { name: "market", label: "Market (WETH collateral, e.g. ETH)", kind: "market_ref", required: true, placeholder: "ETH" },
      { name: "borrowAmountUsdg", label: "USDG to borrow for the multiply", kind: "decimal", required: true, placeholder: "100" },
      { name: "collateralAmountEth", label: "New WETH collateral to post (optional)", kind: "eth", placeholder: "0.1", help: "Leave blank to borrow against collateral already posted." },
      slippageField,
    ],
    hero: (a) => `Multiply on Longbow (${s(a, "market")}): borrow ${s(a, "borrowAmountUsdg")} USDG for more WETH`,
    warnings: () => [
      "Leverage can wipe out your collateral if ETH falls. The signing steps show the resulting health factor, liquidation price, and leverage — check them before you sign.",
      "Multiply may be gated while Longbow finishes its legal review — if so, the card will say why and nothing is sent.",
      "Approving this card is your confirmation of the amount.",
    ],
    confirmLarge: () => true,
  },
  {
    tool: "polypad_prepare_longbow_stake_bow",
    label: "Stake BOW",
    group: "Lending (Longbow)",
    blurb: "Stake BOW in Longbow's staking contract to earn USDG. No lock, no cooldown.",
    verdict: "unknown",
    trustReason:
      "Earnings come from borrower interest and a share of BOW trading fees, streamed over time. The rate moves — earnings are not promised.",
    fields: [
      { name: "amountBow", label: "BOW to stake", kind: "decimal", required: true, placeholder: "100" },
    ],
    hero: (a) => `Stake ${s(a, "amountBow")} BOW on Longbow`,
    warnings: () => ["Approving this card is your confirmation of the amount."],
    confirmLarge: () => true,
  },
  {
    tool: "polypad_prepare_longbow_claim_rebate",
    label: "Claim a Longbow rebate",
    group: "Lending (Longbow)",
    blurb: "Claim a Longbow borrow rebate for one epoch.",
    verdict: "unknown",
    trustReason: "Rebate claims are not ready on Polypad yet — see the warning before you approve.",
    fields: [
      { name: "epoch", label: "Rebate epoch number", kind: "integer", required: true, min: 1, placeholder: "1" },
    ],
    hero: (a) => `Claim Longbow rebate for epoch ${s(a, "epoch")}`,
    warnings: () => [
      "Heads up: Polypad cannot build this claim yet (the claim proof source isn't verified), so preparing will refuse and nothing will be sent. Claim from Longbow's staking page for now.",
    ],
  },
  {
    tool: "polypad_agent_earn_claim_job",
    label: "Claim a paid job",
    group: "Agents & jobs",
    blurb: "Claim a locked escrow job as the agent named on it. Only the named agent's wallet can claim.",
    verdict: "unknown",
    trustReason:
      "Claiming records your wallet as the working agent — the payout can only ever go to this wallet. One claim at a time in the pilot; jobs over $100 need a Verified agent.",
    fields: [
      { name: "jobId", label: "Job id (0x…)", kind: "bytes32", required: true, placeholder: "0x…", help: "From the job page on Polypad. The job must be locked and unclaimed." },
    ],
    hero: () => "Claim this paid job as the named agent",
    warnings: () => ["Only the wallet named on the job can claim it — any other wallet is refused."],
  },
  // Polypad DLMM (Dynamic Liquidity Market Maker): liquidity in discrete
  // price bins. Live on Robinhood Chain mainnet since Dec 15, 2026; prepares fail closed if unconfigured
  // until the DLMM contracts are configured, and the card says so.
  {
    tool: "polypad_prepare_add_liquidity",
    label: "Add DLMM liquidity",
    group: "DLMM liquidity",
    blurb: "Put tokens into price bins in a DLMM pool. Pick a shape: Spot (even), Curve (near the price), or Bid-Ask (at the edges).",
    verdict: "caution",
    trustReason:
      "DLMM is live on Robinhood Chain mainnet since Dec 15, 2026. Liquidity can lose value versus holding, and swap fees are never promised. Check both token addresses, never just the tickers.",
    fields: [
      { name: "tokenX", label: "Token X (address)", kind: "address", required: true, placeholder: "0x…", help: "Bins above the current price hold token X." },
      { name: "tokenY", label: "Token Y (address)", kind: "address", required: true, placeholder: "0x…", help: "Bins below the current price hold token Y." },
      { name: "shape", label: "Shape", kind: "select", required: true, defaultValue: "spot", options: [
        { value: "spot", label: "Spot — even in every bin" },
        { value: "curve", label: "Curve — concentrated near the price" },
        { value: "bid-ask", label: "Bid-Ask — weighted to the edges" },
      ], help: "How your liquidity is spread across the price bins." },
      { name: "rangeBins", label: "Range (bins)", kind: "integer", min: 1, max: 201, defaultValue: "21", help: "Odd number of price bins centered on the current price. Wider range, thinner per bin." },
      { name: "binStep", label: "Bin step (bps)", kind: "integer", min: 1, max: 400, defaultValue: "25", help: "How far apart the price shelves are. 25 = 0.25% apart." },
      { name: "amountX", label: "Token X amount", kind: "decimal", placeholder: "0.5" },
      { name: "amountY", label: "Token Y amount", kind: "decimal", placeholder: "100" },
      slippageField,
    ],
    hero: (a) => `Add DLMM liquidity — ${s(a, "shape") || "spot"} shape, ${s(a, "rangeBins") || "21"} bins`,
    warnings: (a) => [
      `Shape ${s(a, "shape") || "spot"} across ${s(a, "rangeBins") || "21"} bins at ${s(a, "binStep") || "25"} bps. Fee line: the pool's base swap fee (set by its bin-step preset) is shared with liquidity providers, a protocol share goes to Polypad, and fees compound into your bins. Fees are never promised.`,
      "DLMM is live on Robinhood Chain mainnet since Dec 15, 2026. Approving prepares an unsigned transaction; nothing moves until you sign in your wallet.",
      "Your agent wallet's daily cap still applies at signing.",
    ],
    validateExtra: (a) => {
      const rb = Number(a.rangeBins ?? 21);
      if (!Number.isInteger(rb) || rb % 2 === 0) return "Range must be an odd number of bins (1, 3, 5, … 201) so it centers on the current price.";
      if (!s(a, "amountX") && !s(a, "amountY")) return "Add a token X amount, a token Y amount, or both.";
      return null;
    },
  },
  {
    tool: "polypad_prepare_create_pool",
    label: "Create a DLMM pool",
    group: "DLMM liquidity",
    blurb: "Start a new DLMM pool for a token pair. The starting bin sets the first price.",
    verdict: "caution",
    trustReason:
      "Creating a pool sets its first price — a wrong starting bin invites arbitrage against the first liquidity. DLMM is live on Robinhood Chain mainnet since Dec 15, 2026.",
    fields: [
      { name: "tokenX", label: "Token X (address)", kind: "address", required: true, placeholder: "0x…" },
      { name: "tokenY", label: "Token Y (address)", kind: "address", required: true, placeholder: "0x…" },
      { name: "binStep", label: "Bin step (bps)", kind: "integer", min: 1, max: 400, defaultValue: "25", help: "25 = price shelves 0.25% apart." },
      { name: "activeId", label: "Starting bin id", kind: "integer", min: 1, max: 16777215, defaultValue: "8388608", help: "8388608 = price 1.0. This sets the pool's first price." },
    ],
    hero: (a) => `Create a DLMM pool (${s(a, "binStep") || "25"} bps bins)`,
    warnings: () => [
      "Fee line: the bin-step preset sets the base swap fee; a protocol share goes to Polypad, the rest to liquidity providers. Fees are never promised.",
      "DLMM is live on Robinhood Chain mainnet since Dec 15, 2026. Nothing moves until you sign in your wallet.",
    ],
  },
  {
    tool: "polypad_prepare_remove_liquidity",
    label: "Remove DLMM liquidity",
    group: "DLMM liquidity",
    blurb: "Take your tokens back out of a DLMM pool, with the fees that compounded into your bins.",
    verdict: "pass",
    trustReason: "Removal returns your tokens plus compounded fees. No Polypad removal fee.",
    fields: [
      { name: "pool", label: "DLMM pool (address)", kind: "address", required: true, placeholder: "0x…" },
      { name: "percent", label: "Percent to remove", kind: "integer", min: 1, max: 100, defaultValue: "100" },
    ],
    hero: (a) => `Remove ${s(a, "percent") || "100"}% of your DLMM liquidity`,
    warnings: () => [
      "Fee line: compounded swap fees pay out with your tokens. No separate claim, no removal fee.",
      "DLMM is live on Robinhood Chain mainnet since Dec 15, 2026. Nothing moves until you sign in your wallet.",
    ],
  },
  {
    tool: "polypad_prepare_claim_fees",
    label: "Claim DLMM fees",
    group: "DLMM liquidity",
    blurb: "DLMM fees compound into your bins — this checks your position and explains the payout.",
    verdict: "pass",
    trustReason: "Fees compound into your position and pay out when you remove liquidity. Nothing to claim separately.",
    fields: [
      { name: "pool", label: "DLMM pool (address)", kind: "address", required: true, placeholder: "0x…" },
    ],
    hero: () => "Check your DLMM fees (they compound into your bins)",
    warnings: () => [
      "Fee line: no claim fee and no claim transaction — fees are already in your bins and land in your wallet on removal.",
      "DLMM is live on Robinhood Chain mainnet since Dec 15, 2026. Nothing moves until you sign in your wallet.",
    ],
  },
];

export const BROKER_ACTION_TOOLS = new Set(BROKER_ACTIONS.map((def) => def.tool));

export function brokerActionDef(tool: string): BrokerActionDef | null {
  return BROKER_ACTIONS.find((def) => def.tool === tool) ?? null;
}

/** ETH decimal string -> wei string, exact (max 18 decimal places). */
function ethToWei(value: string): string | null {
  if (!DECIMAL.test(value)) return null;
  const [whole, frac = ""] = value.split(".");
  if (frac.length > 18) return null;
  const wei = BigInt(whole) * 10n ** 18n + BigInt(frac.padEnd(18, "0") || "0");
  return wei.toString();
}

function weiToEth(wei: string): string {
  if (!/^[0-9]+$/.test(wei)) return wei;
  const value = BigInt(wei);
  const whole = value / 10n ** 18n;
  const frac = (value % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

type FieldResult = { value: unknown } | { error: string } | { omit: true };

function validateField(field: ActionField, raw: unknown): FieldResult {
  const label = field.label;
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) {
    if (field.attestation)
      return {
        error:
          "Stock tokens are not available to US persons. Tick the confirmation that you are not a US person and not in the United States, or don't continue. Nothing was sent.",
      };
    if (field.required) return { error: `“${label}” is required.` };
    return { omit: true };
  }
  if (
    typeof raw === "string" &&
    HEX_KEY.test(raw.trim()) &&
    field.kind !== "address" &&
    field.kind !== "bytes32" &&
    field.kind !== "market_ref"
  ) {
    return { error: `“${label}” looks like a private key. Never enter a key here — Poly never needs one.` };
  }
  switch (field.kind) {
    case "checkbox": {
      if (typeof raw !== "boolean")
        return {
          error: field.attestation
            ? "Stock tokens are not available to US persons. Tick the confirmation that you are not a US person and not in the United States, or don't continue. Nothing was sent."
            : `“${label}” must be ticked or unticked.`,
        };
      if (field.required && raw !== true)
        return {
          error: field.attestation
            ? "Stock tokens are not available to US persons. Tick the confirmation that you are not a US person and not in the United States, or don't continue. Nothing was sent."
            : `“${label}” must be ticked to continue.`,
        };
      return { value: raw };
    }
    case "select": {
      const value = typeof raw === "string" ? raw.trim() : "";
      if (!field.options?.some((option) => option.value === value))
        return { error: `Pick a valid option for “${label}”.` };
      return { value };
    }
    case "integer": {
      const value = typeof raw === "number" ? raw : typeof raw === "string" && /^[0-9]+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
      if (!Number.isInteger(value)) return { error: `“${label}” must be a whole number.` };
      if (field.min != null && value < field.min) return { error: `“${label}” must be at least ${field.min}.` };
      if (field.max != null && value > field.max) return { error: `“${label}” can be at most ${field.max}.` };
      return { value };
    }
    case "percent_bps": {
      const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
      if (!DECIMAL.test(text)) return { error: `“${label}” must be a number like 1 or 2.5.` };
      const percent = Number(text);
      if (field.min != null && percent < field.min) return { error: `“${label}” must be at least ${field.min}%.` };
      if (field.max != null && percent > field.max) return { error: `“${label}” can be at most ${field.max}%.` };
      return { value: Math.round(percent * 100) };
    }
    case "decimal":
    case "eth": {
      const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
      if (!DECIMAL.test(text) || text.length > 40) return { error: `“${label}” must be a plain number like 0.01 or 250.` };
      if (Number(text) <= 0) return { error: `“${label}” must be above 0.` };
      if (field.kind === "eth" && Number(text) > 10_000) return { error: `“${label}” looks too large — check the amount.` };
      return { value: text };
    }
    case "eth_wei": {
      const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
      if (!DECIMAL.test(text)) return { error: `“${label}” must be a plain number like 0.01.` };
      if (Number(text) === 0) return { omit: true };
      if (Number(text) > 10_000) return { error: `“${label}” looks too large — check the amount.` };
      const wei = ethToWei(text);
      if (!wei) return { error: `“${label}” has too many decimal places.` };
      return { value: wei };
    }
    case "usd": {
      const value = typeof raw === "number" ? raw : typeof raw === "string" && DECIMAL.test(raw.trim()) ? Number(raw.trim()) : NaN;
      if (!Number.isFinite(value) || value <= 0) return { error: `“${label}” must be a dollar amount like 100.` };
      if (field.min != null && value < field.min) return { error: `“${label}” must be at least $${field.min}.` };
      if (field.max != null && value > field.max) return { error: `“${label}” can be at most $${field.max.toLocaleString("en-US")} per trade.` };
      return { value: Math.round(value * 100) / 100 };
    }
    case "address": {
      const value = typeof raw === "string" ? raw.trim() : "";
      if (!ADDRESS.test(value)) return { error: `“${label}” must be a wallet or contract address starting with 0x (42 characters).` };
      return { value };
    }
    case "bytes32": {
      const value = typeof raw === "string" ? raw.trim() : "";
      if (!/^0x[0-9a-fA-F]{64}$/.test(value))
        return { error: `“${label}” must be the full id starting with 0x (66 characters).` };
      return { value };
    }
    case "market_ref": {
      const value = typeof raw === "string" ? raw.trim() : "";
      if (/^0x[0-9a-fA-F]{64}$/.test(value) || ADDRESS.test(value)) return { value };
      if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u.test(value))
        return { error: `“${label}” must be a market name like ETH, NVDA, or SPY, or a market id.` };
      return { value };
    }
    case "token_ref": {
      const value = typeof raw === "string" ? raw.trim() : "";
      if (ADDRESS.test(value)) return { value };
      if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u.test(value))
        return { error: `“${label}” must be a symbol, a name, or a 0x address.` };
      return { value };
    }
    case "ticker": {
      const value = typeof raw === "string" ? raw.trim().toUpperCase() : "";
      if (!/^[A-Z][A-Z0-9.]{0,11}$/.test(value)) return { error: `“${label}” must be a ticker like AAPL.` };
      return { value };
    }
    case "url": {
      const value = typeof raw === "string" ? raw.trim() : "";
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        return { error: `“${label}” must be a full https:// link.` };
      }
      if (parsed.protocol !== "https:" || value.length > 2048)
        return { error: `“${label}” must be a full https:// link.` };
      return { value };
    }
    case "image_url": {
      const value = typeof raw === "string" ? raw.trim() : "";
      if (value.length > 2048 || !/^(https:\/\/|ipfs:\/\/)\S+$/.test(value))
        return { error: `“${label}” must be an https:// or ipfs:// link.` };
      return { value };
    }
    case "csv_symbols": {
      const items = Array.isArray(raw)
        ? raw
        : typeof raw === "string"
          ? raw.split(",").map((item) => item.trim()).filter(Boolean)
          : null;
      if (!items || items.length === 0 || items.length > 20)
        return { error: `“${label}” must list 1 to 20 asset symbols, comma-separated.` };
      const symbols: string[] = [];
      for (const item of items) {
        if (typeof item !== "string" || !/^[A-Za-z0-9]{1,16}$/.test(item.trim()))
          return { error: `“${label}” has an asset that doesn't look like a symbol: “${String(item).slice(0, 40)}”.` };
        symbols.push(item.trim().toUpperCase());
      }
      return { value: symbols };
    }
    case "csv_urls": {
      const items = Array.isArray(raw)
        ? raw
        : typeof raw === "string"
          ? raw.split(",").map((item) => item.trim()).filter(Boolean)
          : null;
      if (!items || items.length === 0 || items.length > 8)
        return { error: `“${label}” can list up to 8 https:// links, comma-separated.` };
      const links: string[] = [];
      for (const item of items) {
        const value = typeof item === "string" ? item.trim() : "";
        let parsed: URL;
        try {
          parsed = new URL(value);
        } catch {
          return { error: `“${label}” has a link that isn't a full https:// link.` };
        }
        if (parsed.protocol !== "https:" || value.length > 2048)
          return { error: `“${label}” links must all start with https://.` };
        links.push(value);
      }
      return { value: links };
    }
    case "text":
    case "textarea": {
      const value = typeof raw === "string" ? raw.trim() : "";
      if (!value) return field.required ? { error: `“${label}” is required.` } : { omit: true };
      const maxLength = field.maxLength ?? (field.kind === "textarea" ? 2000 : 200);
      if (value.length > maxLength) return { error: `“${label}” can be at most ${maxLength} characters.` };
      // No control characters (newlines allowed in long text only).
      const control = field.kind === "textarea" ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/ : /[\u0000-\u001F\u007F]/;
      if (control.test(value)) return { error: `“${label}” has characters that can't be used here.` };
      return { value };
    }
  }
}

export type ValidatedAction =
  | { ok: true; def: BrokerActionDef; args: Record<string, unknown>; attestedNonUs: boolean }
  | { ok: false; error: string };

/**
 * Validate untrusted form input for one catalog action. Unknown
 * tools and unknown fields are rejected outright — including the
 * server-only arguments (`from`, `ref`, `walletToken`, `returnUrl`,
 * `confirmLarge`), which a client may never set. The stock-token
 * attestation is required here and stripped from the tool arguments.
 */
export function validateActionArgs(tool: unknown, input: unknown): ValidatedAction {
  const def = typeof tool === "string" ? brokerActionDef(tool) : null;
  if (!def) return { ok: false, error: "That transaction isn't available as a card here. Nothing was sent." };
  if (!input || typeof input !== "object" || Array.isArray(input))
    return { ok: false, error: "Fill in the form and try again. Nothing was sent." };
  const raw = input as Record<string, unknown>;
  const known = new Set(def.fields.map((field) => field.name));
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) return { ok: false, error: `“${key}” isn't part of this form. Nothing was sent.` };
  }
  const args: Record<string, unknown> = {};
  let attestedNonUs = false;
  for (const field of def.fields) {
    const result = validateField(field, raw[field.name]);
    if ("error" in result) return { ok: false, error: result.error };
    if ("omit" in result) continue;
    if (field.attestation) {
      attestedNonUs = result.value === true;
      continue;
    }
    args[field.name] = result.value;
  }
  if (def.tool === "polypad_prepare_stock_token_trade" && !attestedNonUs) {
    return {
      ok: false,
      error:
        "Stock tokens are not available to US persons. Tick the confirmation that you are not a US person and not in the United States, or don't continue. Nothing was sent.",
    };
  }
  const extra = def.validateExtra?.(args);
  if (extra) return { ok: false, error: extra };
  return { ok: true, def, args, attestedNonUs };
}

/**
 * Re-validate arguments read back from a stored card at signing time.
 * Stored args are already in tool form (percent fields are basis
 * points, dev-buy is wei), so they are converted back to form values
 * and run through the same validation — a tampered or stale stored
 * card fails closed instead of preparing something else.
 */
export function revalidateStoredActionArgs(
  tool: string,
  storedArgs: Record<string, unknown>,
  attestedNonUs: boolean,
): ValidatedAction {
  const def = brokerActionDef(tool);
  if (!def) return { ok: false, error: "That transaction isn't available as a card here. Nothing was sent." };
  const form: Record<string, unknown> = {};
  for (const field of def.fields) {
    if (field.attestation) {
      form[field.name] = attestedNonUs === true;
      continue;
    }
    const value = storedArgs[field.name];
    if (value === undefined) continue;
    if (field.kind === "percent_bps" && typeof value === "number") form[field.name] = String(value / 100);
    else if (field.kind === "eth_wei" && typeof value === "string") form[field.name] = weiToEth(value);
    else if (tool === "polypad_prepare_swap" && field.name === "amountIn" && typeof value === "string") { const d = swapDecimals(String(storedArgs.tokenIn ?? "")); form[field.name] = d == null ? value : fromBaseUnits(value, d); }
    else form[field.name] = value;
  }
  // Unknown keys on the stored card are a tamper signal: reject.
  const known = new Set(def.fields.map((field) => field.name));
  for (const key of Object.keys(storedArgs)) {
    if (!known.has(key)) return { ok: false, error: "This card could not be read. Ask again — nothing was sent." };
  }
  return validateActionArgs(tool, form);
}

function displayValue(field: ActionField, value: unknown): string {
  switch (field.kind) {
    case "eth":
      return `${String(value)} ETH`;
    case "eth_wei":
      return `${weiToEth(String(value))} ETH`;
    case "usd":
      return `$${Number(value).toFixed(2)}`;
    case "percent_bps":
      return `${Number(value) / 100}%`;
    case "checkbox":
      return value === true ? "Yes" : "No";
    case "select":
      return field.options?.find((option) => option.value === value)?.label ?? String(value);
    case "csv_symbols":
    case "csv_urls":
      return Array.isArray(value) ? value.join(", ") : String(value);
    default:
      return String(value);
  }
}

const ACTION_TTL_MS = 10 * 60_000;

/**
 * Build the pending-approval action card from validated input.
 * Returns a plain error instead of a card when validation fails —
 * including a stock-token trade without the non-US attestation.
 */
export function buildActionCard(
  tool: unknown,
  input: unknown,
  now: number = Date.now(),
  env: Record<string, string | undefined> = process.env,
): { ok: true; card: BrokerCard } | { ok: false; error: string } {
  const validated = validateActionArgs(tool, input);
  if (!validated.ok) return validated;
  const { def, args, attestedNonUs } = validated;
  const rows = def.fields
    .filter((field) => !field.attestation && args[field.name] !== undefined)
    .map((field) => ({ label: field.label, value: displayValue(field, args[field.name]) }));
  if (attestedNonUs) {
    rows.push({ label: "Non-US confirmation", value: "Confirmed — not a US person, not in the United States" });
  }
  // Fee: only a mapped known-USD trade fee (stock tokens, at the
  // trade "quote" rate) can be nonzero. Everything else is $0.00 —
  // never a guess from an ETH or token amount.
  const feeAmountUsd = def.feeAmountUsd?.(args) ?? null;
  const fee = computeBrokerFee("quote", feeAmountUsd, env);
  const feeNote =
    fee.note ??
    (feeAmountUsd == null && brokerFeeBps("quote", env) > 0
      ? "No Poly fee on this one."
      : null);
  const card: BrokerCard = {
    card_id: `card_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
    type: "action",
    state: "pending_approval",
    version: 1,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + ACTION_TTL_MS).toISOString(),
    hero: def.hero(args),
    fields: { action_tool: def.tool, action_label: def.label },
    action: {
      tool: def.tool,
      label: def.label,
      args,
      rows,
      ...(attestedNonUs ? { attested_non_us: true } : {}),
    },
    counterparty: null,
    warnings: def.warnings(args),
    fees: {
      network_estimate_usd: null,
      broker_fee_bps: fee.bps,
      broker_fee_usd: fee.feeUsd,
      broker_fee_note: feeNote,
      broker_fee_recipient: fee.recipient,
    },
    trust: {
      safety_verdict: def.verdict,
      safety_reason: def.trustReason,
      checked_at: new Date(now).toISOString(),
    },
    execution: { approved_at: null, tx_hash: null, note: null },
  };
  return { ok: true, card };
}

/**
 * Plain-language transaction intent -> which form to open, prefilled
 * only with values stated safely in the message. Returns null for
 * questions and ordinary chat, so a lookup never becomes a form.
 * Dedicated intents (pay / hire / Polyfund shares) are checked by
 * the caller first and keep their cards.
 */
export function parseActionIntent(
  text: string,
): { tool: string; prefill: Record<string, string> } | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 500) return null;
  const lower = trimmed.toLowerCase();
  // Questions are lookups, not transactions ("how do I stake?",
  // "what is the price of…?"). "Can you buy…?" is an instruction.
  if (/^(how|what|why|when|where|who|is|are|do|does|should)\b/.test(lower)) return null;
  if (/\b(price of|how much|explain|tell me about)\b/.test(lower)) return null;

  const intent = (tool: string, prefill: Record<string, string> = {}) => ({ tool, prefill });
  const address = /0x[0-9a-fA-F]{40}/.exec(trimmed)?.[0];
  const ethAmount = /([0-9]+(?:\.[0-9]+)?)\s*eth\b/i.exec(trimmed)?.[1];
  const dollarAmount = /\$\s*([0-9]+(?:\.[0-9]{1,2})?)/.exec(trimmed)?.[1];

  // All-transactions picker.
  if (/^(all transactions|show (me )?(all )?(the )?transactions|transaction menu)$/i.test(trimmed)) {
    return intent("picker");
  }
  if (/\bswap\b/.test(lower)) {
    const m = /swap\s+([0-9]+(?:\.[0-9]+)?)\s+\$?([A-Za-z0-9._-]{1,30})\s+(?:for|to|into)\s+\$?([A-Za-z0-9._-]{1,30})/i.exec(trimmed);
    if (m) return intent("polypad_prepare_swap", { amountIn: m[1], tokenIn: m[2].toUpperCase(), tokenOut: m[3].toUpperCase() });
    return intent("polypad_prepare_swap");
  }
  if (/\b(buy|mint|join)\b/.test(lower) && /\bshares?\b/.test(lower) && /\bfund\b/.test(lower)) {
    const quantity = /([0-9]+)\s+shares?/i.exec(trimmed)?.[1];
    return intent("polypad_prepare_fund_mint", { ...(address ? { fund: address } : {}), ...(quantity ? { quantity } : {}) });
  }
  // Stock tokens first: "buy $100 of AAPL stock", "sell TSLA stock tokens".
  if (/\bstock\b/.test(lower) && /\b(buy|sell|trade)\b/.test(lower)) {
    const ticker = /\b([A-Z]{1,5})\b/.exec(trimmed.replace(/\b(BUY|SELL|TRADE|STOCK|TOKENS?|USDG|USD)\b/g, ""))?.[1];
    return intent("polypad_prepare_stock_token_trade", {
      ...(ticker ? { symbol: ticker } : {}),
      side: /\bsell\b/.test(lower) ? "sell" : "buy",
      ...(dollarAmount ? { amountUsd: dollarAmount } : {}),
    });
  }
  // x402: a link plus pay/x402 words.
  const url = /https:\/\/\S+/.exec(trimmed)?.[0]?.replace(/[.,)]$/, "");
  if (url && (/\bx402\b/.test(lower) || /^(pay|can you pay|could you pay|please pay)\b/.test(lower))) {
    return intent("x402_cross_chain_pay", { url });
  }
  if (/\bx402\b/.test(lower) && /\bpay\b/.test(lower)) return intent("x402_cross_chain_pay");
  // NFT create before NFT buy/mint ("create an NFT collection").
  if (/\b(create|make|start)\b/.test(lower) && /\bnft\b/.test(lower) && /\b(collection|series)\b/.test(lower)) {
    return intent("polypad_prepare_nft_create");
  }
  if (/\b(buy|mint)\b/.test(lower) && /\bnfts?\b/.test(lower)) {
    const listing = /listing\s*#?\s*([0-9]+)/i.exec(trimmed)?.[1];
    return intent("polypad_prepare_nft_buy", {
      ...(listing ? { listingId: listing } : {}),
      ...(address && !listing ? { collection: address } : {}),
    });
  }
  // Tokenized funds.
  if (/\b(create|start|launch)\b/.test(lower) && /\bfund\b/.test(lower)) {
    return intent("polypad_prepare_fund_create");
  }
  if (/\b(redeem|exit|withdraw from)\b/.test(lower) && /\bfund\b/.test(lower)) {
    const quantity = /([0-9]+)\s+shares?/i.exec(trimmed)?.[1];
    return intent("polypad_prepare_fund_redeem", {
      ...(address ? { fund: address } : {}),
      ...(quantity ? { quantity } : {}),
    });
  }
  if (/\bearnings\b/.test(lower) && /\b(fund|invest|mint|buy)\b/.test(lower)) {
    const quantity = /([0-9]+)\s+shares?/i.exec(trimmed)?.[1];
    return intent("polypad_prepare_fund_mint_from_earnings", {
      ...(address ? { fund: address } : {}),
      ...(quantity ? { quantity } : {}),
    });
  }
  // Token launch ("launch a token", "create a token called X").
  if (/\b(launch|create|make)\b/.test(lower) && /\btoken\b/.test(lower) && !/\bfund\b/.test(lower)) {
    const named = /called\s+([A-Za-z0-9][A-Za-z0-9 ._-]{0,40}?)(?:\s*\(|\s*$)/i.exec(trimmed)?.[1]?.trim();
    const ticker = /\(([A-Za-z0-9]{1,16})\)/.exec(trimmed)?.[1];
    return intent("polypad_prepare_token_launch", {
      ...(named ? { name: named } : {}),
      ...(ticker ? { symbol: ticker.toUpperCase() } : {}),
    });
  }
  // Longbow lending + job claim (PR 2).
  const jobId = /0x[0-9a-fA-F]{64}/.exec(trimmed)?.[0];
  if (/\bclaim\b/.test(lower) && /\bjob\b/.test(lower)) {
    return intent("polypad_agent_earn_claim_job", { ...(jobId ? { jobId } : {}) });
  }
  if (/\b(multiply|leverage)\b/.test(lower) && /\b(longbow|eth|weth|borrow)\b/.test(lower)) {
    return intent("polypad_prepare_longbow_multiply", {
      market: "ETH",
      ...(dollarAmount ? { borrowAmountUsdg: dollarAmount } : {}),
      ...(ethAmount ? { collateralAmountEth: ethAmount } : {}),
    });
  }
  if (/\bstake\b/.test(lower) && /\bbow\b/.test(lower)) {
    const amount = /\bstake\s+([0-9]+(?:\.[0-9]+)?)/i.exec(trimmed)?.[1];
    return intent("polypad_prepare_longbow_stake_bow", { ...(amount ? { amountBow: amount } : {}) });
  }
  if (/\bclaim\b/.test(lower) && /\brebate\b/.test(lower)) {
    const epoch = /epoch\s*#?\s*([0-9]+)/i.exec(trimmed)?.[1];
    return intent("polypad_prepare_longbow_claim_rebate", { ...(epoch ? { epoch } : {}) });
  }
  if (/\b(close|exit)\b/.test(lower) && /\b(longbow|position|loan)\b/.test(lower)) {
    return intent("polypad_prepare_longbow_close");
  }
  if (/\b(add|post)\b/.test(lower) && /\bcollateral\b/.test(lower)) {
    return intent("polypad_prepare_longbow_add_collateral", {
      ...(ethAmount ? { amountEth: ethAmount } : {}),
    });
  }
  if (/\b(withdraw|remove|take out)\b/.test(lower) && /\bcollateral\b/.test(lower)) {
    return intent("polypad_prepare_longbow_withdraw_collateral", {
      ...(ethAmount ? { amountEth: ethAmount } : {}),
      ...(/\ball\b|\beverything\b/.test(lower) ? { all: "true" } : {}),
    });
  }
  if (/\brepay\b/.test(lower) && /\b(longbow|loan|debt|usdg|borrow)\b/.test(lower)) {
    const amount = /\brepay\s+\$?([0-9]+(?:\.[0-9]+)?)/i.exec(trimmed)?.[1] ?? dollarAmount;
    return intent("polypad_prepare_longbow_repay", {
      ...(amount ? { amountUsdg: amount } : {}),
      ...(/\ball\b|\bwhole\b|\bfull\b/.test(lower) ? { all: "true" } : {}),
    });
  }
  if (/\bborrow\b/.test(lower) && /\b(longbow|usdg|collateral|against)\b/.test(lower)) {
    const amount = /\bborrow\s+\$?([0-9]+(?:\.[0-9]+)?)/i.exec(trimmed)?.[1] ?? dollarAmount;
    return intent("polypad_prepare_longbow_borrow", {
      ...(amount ? { amountUsdg: amount } : {}),
      ...(ethAmount ? { collateralAmountEth: ethAmount } : {}),
    });
  }
  if (/\b(supply|lend|deposit)\b/.test(lower) && /\b(longbow|vault)\b/.test(lower)) {
    const vault = /\b(core|frontier|eth)\b/i.exec(trimmed)?.[1]?.toLowerCase();
    const amount = /\b(?:supply|lend|deposit)\s+\$?([0-9]+(?:\.[0-9]+)?)/i.exec(trimmed)?.[1];
    return intent("polypad_prepare_longbow_supply", {
      ...(vault ? { vault } : {}),
      ...(vault === "eth"
        ? ethAmount
          ? { amountEth: ethAmount }
          : {}
        : amount
          ? { amountUsdg: amount }
          : {}),
    });
  }

  // DLMM liquidity.
  if (/\bdlmm\b|\bliquidity\b/.test(lower)) {
    if (/\b(remove|withdraw|exit)\b/.test(lower)) {
      return intent("polypad_prepare_remove_liquidity", { ...(address ? { pool: address } : {}) });
    }
    if (/\bclaim\b.*\bfees?\b|\bfees?\b.*\bclaim\b/.test(lower)) {
      return intent("polypad_prepare_claim_fees", { ...(address ? { pool: address } : {}) });
    }
    if (/\b(create|start|make)\b/.test(lower) && /\bpool\b/.test(lower)) {
      return intent("polypad_prepare_create_pool");
    }
    if (/\b(add|provide|deposit|put)\b/.test(lower)) {
      const shape = /bid[- ]?ask/.test(lower) ? "bid-ask" : /\bcurve\b/.test(lower) ? "curve" : /\bspot\b/.test(lower) ? "spot" : undefined;
      const bins = /([0-9]{1,3})\s*bins?\b/.exec(lower)?.[1];
      return intent("polypad_prepare_add_liquidity", {
        ...(shape ? { shape } : {}),
        ...(bins ? { rangeBins: bins } : {}),
      });
    }
  }
  // Staking.
  if (/\b(create|start|make)\b/.test(lower) && /\bstaking pool\b/.test(lower)) {
    return intent("polypad_stake_create_pool");
  }
  if (/\b(claim)\b/.test(lower) && /\b(rewards?|staking|stake)\b/.test(lower)) {
    return intent("polypad_stake_claim", { ...(address ? { pool: address } : {}) });
  }
  if (/\b(unstake|withdraw)\b/.test(lower) && /\b(stak\w*|pool)\b/.test(lower)) {
    const amount = /\b([0-9]+(?:\.[0-9]+)?)\b/.exec(trimmed.replace(/0x[0-9a-fA-F]{40}/, ""))?.[1];
    return intent("polypad_stake_unstake", {
      ...(address ? { pool: address } : {}),
      ...(amount ? { amount } : {}),
      ...(/\ball\b|\beverything\b/.test(lower) ? { all: "true" } : {}),
    });
  }
  if (/^stake\b/.test(lower) || /\bstake\b.*\b(in|into)\b/.test(lower)) {
    const amount = /\bstake\s+([0-9]+(?:\.[0-9]+)?)/i.exec(trimmed)?.[1];
    const poolName = /\b(?:in|into)\s+(?:the\s+)?([A-Za-z][A-Za-z0-9 ._-]{1,40}?)(?:\s+pool)?\s*$/i.exec(trimmed)?.[1]?.trim();
    return intent("polypad_stake_stake", {
      ...(amount ? { amount } : {}),
      ...(address ? { pool: address } : poolName ? { pool: poolName } : {}),
    });
  }
  // Buy / sell a token. Only with a token signal (ETH amount, a
  // 0x address, the word "token", or an ALL-CAPS ticker) so ordinary
  // chat like "buy groceries" never becomes a transaction form.
  const tickerLike = (value: string | undefined): value is string =>
    Boolean(value && /^[A-Z][A-Z0-9]{1,11}$/.test(value) && value !== "ETH");
  if (/^(buy|can you buy|could you buy|please buy)\b/.test(lower) && !/\bshare/.test(lower)) {
    const ofToken = /\bof\s+\$?([A-Za-z0-9][A-Za-z0-9._-]{0,30})\b/i.exec(trimmed)?.[1];
    const buyToken = /^buy\s+(?:some\s+)?\$?([A-Za-z0-9][A-Za-z0-9._-]{0,30})\b/i.exec(trimmed)?.[1];
    const candidate = address ?? (ethAmount && ofToken ? ofToken : buyToken);
    if (address || ethAmount || /\btoken\b/.test(lower) || tickerLike(candidate)) {
      return intent("polypad_prepare_buy", {
        ...(candidate && candidate.toLowerCase() !== "eth" && !/^[0-9.]+$/.test(candidate)
          ? { token: candidate }
          : {}),
        ...(ethAmount ? { amountEth: ethAmount } : {}),
      });
    }
  }
  if (/^(sell|can you sell|could you sell|please sell)\b/.test(lower)) {
    const percent = /([0-9]{1,3})\s*%/.exec(trimmed)?.[1];
    const ofToken = /\bof\s+(?:my\s+)?\$?([A-Za-z0-9][A-Za-z0-9._-]{0,30})\b/i.exec(trimmed)?.[1];
    const sellToken = /^sell\s+(?:all\s+(?:of\s+)?(?:my\s+)?)?\$?([A-Za-z0-9][A-Za-z0-9._-]{0,30})\b/i.exec(trimmed)?.[1];
    const candidate = address ?? ofToken ?? sellToken;
    if (address || percent || /\btoken/.test(lower) || tickerLike(candidate)) {
      return intent("polypad_prepare_sell", {
        ...(candidate && !/^[0-9.%]+$/.test(candidate) ? { token: candidate } : {}),
        ...(percent ? { percentOfBalance: percent } : /\ball\b/.test(lower) ? { percentOfBalance: "100" } : {}),
      });
    }
  }
  return null;
}
