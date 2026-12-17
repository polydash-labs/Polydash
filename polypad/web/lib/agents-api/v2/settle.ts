/**
 * Polypad Settle — agents pay invoices directly from Robinhood Stock
 * Tokens on Robinhood Chain (4663). Non-custodial, prepare-only: every
 * write returns UNSIGNED transactions the payer signs in their own
 * wallet. Polypad never signs, holds keys, or touches the funds.
 *
 * Two ways to pay a USD invoice from a stock position:
 *  - direct (default): transfer the stock token itself to the payee,
 *    quantity = invoice USD / live Robinhood token bid. One transfer.
 *    The payee receives the stock token, not dollars.
 *  - usdg: sell that quantity for USDG first (existing aggregator
 *    prepare, polypad_prepare_stock_token_trade), then transfer the
 *    invoice amount in USDG. Two signatures; the payee gets dollars.
 * Collateral/yield (Morpho borrow against the stock, Raeto-style) is
 * deliberately NOT in the MVP: it adds liquidation risk to a payment
 * and the Hood Morpho stock markets are thin. Sell-or-send first.
 *
 * RESTRICTION GATE (load-bearing): Robinhood Stock Tokens are not for
 * US persons. Every Settle call requires (a) a non-US geo signal when
 * the edge provides one — US and US territories are refused outright,
 * attestation cannot override geo — and (b) an explicit
 * nonUsPerson: true attestation from the caller. No attestation, no
 * invoice, no prepare. This is a gate, not legal advice; counsel
 * review is still owed before promoting Settle.
 *
 * Invoices are stateless: the invoice code is the invoice (base64url
 * JSON + checksum), so an agent can create one anywhere and any other
 * agent can pay it. The checksum stops typos, not forgery — the payer
 * sees payee + amount in the summary before signing, which is the
 * real check. Caps match stock trades: $25,000 max, confirmLarge
 * above $1,000. Unaudited.
 */
import { createHash, randomBytes } from 'node:crypto';
import { encodeFunctionData, formatUnits, getAddress, isAddress } from 'viem';
import { ApiError, assertNotFeeWallet, bodyGuard, reqAddress, unitsDisplay, type Ctx, type Meta } from './core';
import { finishPrepared, validReturnUrl } from './prepared';
import { erc20Abi } from './abis';
import { prepareStockTokenTrade, resolveStockAsset, rhjPrice } from './stock-tokens';
import { prepareSettleArbitrum } from './settle-arbitrum';
import { resolveChain } from './chains';

export const SETTLE_MAX_USD = 25_000;
export const SETTLE_CONFIRM_USD = 1_000;
const USDG_ADDRESS = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168' as const;

/** US + territories: refused even with attestation. */
export const SETTLE_BLOCKED_COUNTRIES = new Set(['US', 'PR', 'GU', 'VI', 'AS', 'MP', 'UM']);

export type SettleInvoice = {
  v: 1;
  id: string;
  payee: string;
  amountUsd: number;
  memo: string;
  createdAt: string;
  dueAt: string | null;
  /** Chain the invoice is payable on. Absent on pre-Arbitrum invoices = hood. */
  chain?: 'hood' | 'arbitrum';
};

function checksum(payload: string): string {
  return createHash('sha256').update(`polypad-settle:${payload}`).digest('hex').slice(0, 10);
}

export function encodeInvoice(inv: SettleInvoice): string {
  const payload = Buffer.from(JSON.stringify(inv), 'utf8').toString('base64url');
  return `${payload}.${checksum(payload)}`;
}

export function decodeInvoice(code: unknown): SettleInvoice {
  const raw = typeof code === 'string' ? code.trim() : '';
  const dot = raw.lastIndexOf('.');
  if (!raw || dot <= 0) throw new ApiError(400, 'invalid_invoice', 'invoice is required: the invoice code from polypad_settle_create_invoice.', { field: 'invoice' });
  const payload = raw.slice(0, dot);
  if (raw.slice(dot + 1) !== checksum(payload)) {
    throw new ApiError(400, 'invalid_invoice', 'That invoice code does not check out — it was mistyped or changed. Ask the payee for a fresh code.', { field: 'invoice' });
  }
  let inv: SettleInvoice;
  try {
    inv = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as SettleInvoice;
  } catch {
    throw new ApiError(400, 'invalid_invoice', 'That invoice code could not be read.', { field: 'invoice' });
  }
  if (inv.v !== 1 || !isAddress(inv.payee ?? '') || !(inv.amountUsd > 0)) {
    throw new ApiError(400, 'invalid_invoice', 'That invoice code is missing its payee or amount.', { field: 'invoice' });
  }
  return inv;
}

/** The non-US gate. Geo (when known) beats attestation; attestation is always required. */
export function assertSettleAllowed(meta: Meta, input: Record<string, unknown>): void {
  const country = (meta.country ?? '').toUpperCase();
  if (country && SETTLE_BLOCKED_COUNTRIES.has(country)) {
    throw new ApiError(403, 'settle_region_restricted', 'Polypad Settle is not available in the United States or its territories. Tokenized stocks are restricted for US persons.');
  }
  if (input.nonUsPerson !== true) {
    throw new ApiError(403, 'settle_attestation_required', 'Settle is for non-US persons only. Resend with "nonUsPerson": true to attest the payer is not a US person and is outside the United States.', { field: 'nonUsPerson' });
  }
}

function reqAmountUsd(input: Record<string, unknown>): number {
  const n = typeof input.amountUsd === 'number' ? input.amountUsd : Number(input.amountUsd);
  if (!Number.isFinite(n) || n < 1 || n > SETTLE_MAX_USD) {
    throw new ApiError(400, 'invalid_params', `amountUsd is required: the invoice amount in USD, 1 to ${SETTLE_MAX_USD}.`, { field: 'amountUsd' });
  }
  return Math.round(n * 100) / 100;
}

/** polypad_settle_create_invoice — mint a stateless invoice code + pay link. */
export async function createSettleInvoice(_ctx: Ctx, rawInput: Record<string, unknown>, meta: Meta): Promise<Record<string, unknown>> {
  const input = bodyGuard(rawInput);
  assertSettleAllowed(meta, input);
  const payee = reqAddress(input, 'payee');
  const amountUsd = reqAmountUsd(input);
  const memo = typeof input.memo === 'string' ? input.memo.trim().slice(0, 140) : '';
  const dueDays = typeof input.dueDays === 'number' && input.dueDays > 0 && input.dueDays <= 90 ? Math.floor(input.dueDays) : null;
  const chain = resolveChain(input).slug;
  const now = new Date();
  const inv: SettleInvoice = {
    v: 1,
    id: `inv_${randomBytes(6).toString('hex')}`,
    payee: getAddress(payee),
    amountUsd,
    memo,
    createdAt: now.toISOString(),
    dueAt: dueDays ? new Date(now.getTime() + dueDays * 86_400_000).toISOString() : null,
    chain,
  };
  const code = encodeInvoice(inv);
  return {
    ok: true,
    invoice: inv,
    invoiceCode: code,
    payUrl: `https://polypad.family/settle?invoice=${encodeURIComponent(code)}`,
    note: `Send the payUrl (or the invoiceCode) to the paying agent. It pays from a tokenized stock on ${chain === 'arbitrum' ? 'Arbitrum One (Reality rTokens / Backed xStocks)' : 'Robinhood Chain (Robinhood Stock Tokens)'} with polypad_settle_prepare. Non-US persons only. Unaudited; Polypad never holds the funds.`,
  };
}

/**
 * polypad_settle_prepare — UNSIGNED transaction(s) paying an invoice
 * from a stock token. direct: one stock-token transfer to the payee.
 * usdg: sell prepare (returned alongside) + USDG transfer.
 */
export async function prepareSettle(ctx: Ctx, rawInput: Record<string, unknown>, meta: Meta): Promise<Record<string, unknown>> {
  const input = bodyGuard(rawInput);
  assertSettleAllowed(meta, input);
  const from = reqAddress(input, 'from');
  assertNotFeeWallet(from);
  const inv = decodeInvoice(input.invoice);
  if (getAddress(inv.payee) === getAddress(from)) {
    throw new ApiError(400, 'invalid_params', 'The payer and the payee are the same wallet — nothing to settle.', { field: 'from' });
  }
  if (inv.amountUsd > SETTLE_CONFIRM_USD && input.confirmLarge !== true) {
    throw new ApiError(400, 'confirm_large_required', `This invoice is above $${SETTLE_CONFIRM_USD}. Ask the user to confirm the amount, then resend with "confirmLarge": true.`, { field: 'confirmLarge' });
  }
  const chain = resolveChain(input.chain !== undefined ? input : { chain: inv.chain ?? 'hood' }).slug;
  if (inv.chain && inv.chain !== chain) {
    throw new ApiError(400, 'invalid_params', `This invoice was created for ${inv.chain === 'arbitrum' ? 'Arbitrum One' : 'Robinhood Chain'} — pay it there, or ask the payee for a fresh invoice on the other chain.`, { field: 'chain' });
  }
  if (chain === 'arbitrum') {
    const arbMode = input.mode === 'stablecoin' || input.mode === 'usdc' || input.mode === 'usdg' ? 'stablecoin' : 'direct';
    return prepareSettleArbitrum(ctx, input, meta, inv, from, arbMode);
  }
  const mode = input.mode === 'usdg' || input.mode === 'stablecoin' || input.mode === 'usdc' ? 'usdg' : 'direct';
  const asset = await resolveStockAsset(ctx, input.symbol);
  const price = await rhjPrice(ctx, asset.symbol);
  if (price.isTradingHalt) {
    throw new ApiError(409, 'stock_token_halted', `${asset.symbol} is halted right now — Robinhood reports an active trading halt. Try again when the halt lifts.`);
  }
  const bid = price.tokenBid;
  if (bid === null || bid <= 0) {
    throw new ApiError(503, 'stock_tokens_unavailable', `Robinhood Stock Token API returned no bid price for ${asset.symbol}. Try again shortly.`);
  }
  // Token quantity for the invoice at the live bid, rounded UP so the
  // payee is never short by rounding.
  const cents = BigInt(Math.round(inv.amountUsd * 100));
  const priceScaled = BigInt(Math.round(bid * 1e6)) * 10n ** 12n; // bid in 18dp
  const tokenBase = (cents * 10n ** 36n + 100n * priceScaled - 1n) / (100n * priceScaled);
  if (tokenBase <= 0n) throw new ApiError(400, 'invalid_params', 'Invoice amount is too small at this price.', { field: 'invoice' });

  const balance = (await ctx.client.readContract({
    address: asset.address, abi: erc20Abi, functionName: 'balanceOf', args: [from],
  })) as bigint;
  if (balance < tokenBase) {
    throw new ApiError(400, 'insufficient_balance', `Wallet holds ${unitsDisplay(balance, 18)} ${asset.symbol}; settling this invoice needs about ${unitsDisplay(tokenBase, 18)} ${asset.symbol} (about $${inv.amountUsd} at the live $${bid} bid).`, { field: 'from' });
  }

  const warnings = [
    'Non-US persons only. Stock Tokens are restricted for US persons.',
    'Unaudited. Check the payee address and amount before signing — a signed transfer cannot be undone.',
    mode === 'direct'
      ? `The payee receives ${asset.symbol} stock tokens, not dollars. The quantity is set at the live bid when this was prepared; the value moves with the stock.`
      : 'Two signatures: sell the stock for USDG first, then pay the USDG. If the sell returns less than the invoice, top up before paying.',
  ];
  const summaryLines = [
    `Settle invoice ${inv.id}: $${inv.amountUsd} to ${inv.payee}${inv.memo ? ` — ${inv.memo}` : ''}.`,
    `From your ${asset.symbol} position at the live $${bid} bid: about ${unitsDisplay(tokenBase, 18)} ${asset.symbol}.`,
  ];

  if (mode === 'usdg') {
    const sell = await prepareStockTokenTrade(ctx, { from, symbol: asset.symbol, side: 'sell', amountUsd: inv.amountUsd, confirmLarge: true }, meta);
    const usdgBase = cents * 10_000n; // USDG 6dp
    const out = await finishPrepared(ctx, {
      action: 'settle',
      signParams: { inv: String(input.invoice), sym: asset.symbol, mode },
      from,
      steps: [{
        kind: 'transfer',
        description: `Pay $${inv.amountUsd} USDG to ${inv.payee} for invoice ${inv.id}`,
        to: USDG_ADDRESS,
        data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [getAddress(inv.payee), usdgBase] }),
        value: 0n,
        simulate: false, // USDG arrives from the sell step first
      }],
      summary: { headline: `Settle $${inv.amountUsd} invoice in USDG`, lines: summaryLines, risks: warnings },
      allowTargets: [USDG_ADDRESS],
      returnUrl: validReturnUrl(input.returnUrl),
      meta,
      extra: { settle: { invoice: inv, mode, symbol: asset.symbol, priceUsd: bid, tokenAmount: tokenBase.toString(), sellPrepare: sell } },
    });
    return out;
  }

  return finishPrepared(ctx, {
    action: 'settle',
    signParams: { inv: String(input.invoice), sym: asset.symbol, mode },
    from,
    steps: [{
      kind: 'transfer',
      description: `Pay ${formatUnits(tokenBase, 18)} ${asset.symbol} to ${inv.payee} for invoice ${inv.id} (about $${inv.amountUsd})`,
      to: asset.address,
      data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [getAddress(inv.payee), tokenBase] }),
      value: 0n,
      simulate: true,
    }],
    summary: { headline: `Settle $${inv.amountUsd} invoice from ${asset.symbol}`, lines: summaryLines, risks: warnings },
    allowTargets: [asset.address],
    returnUrl: validReturnUrl(input.returnUrl),
    meta,
    extra: { settle: { invoice: inv, mode, symbol: asset.symbol, tokenAddress: asset.address, priceUsd: bid, tokenAmount: tokenBase.toString() } },
  });
}
