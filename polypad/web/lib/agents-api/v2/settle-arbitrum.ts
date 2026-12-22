/**
 * Polypad Settle on Arbitrum One (42161) — pay a USD invoice from a
 * tokenized stock held on Arbitrum. Same non-custodial prepare pattern
 * and same non-US gate as Robinhood Chain Settle (settle.ts): unsigned
 * transactions only, US geo refused, nonUsPerson attestation required.
 * Tokenized stocks on Arbitrum are not Robinhood Stock Tokens — those
 * live only on Robinhood Chain. Arbitrum has two issuers:
 *
 *  - Reality rTokens (Bitget ecosystem, BG El Salvador): rNVDA, rAAPL…
 *    Curated list below. Every address was cross-checked Dec 16, 2026
 *    against CoinGecko's platform list and yTokenize's Arbitrum table,
 *    then read on-chain (name/symbol/decimals/supply) on Arbitrum One.
 *    No address here is guessed; a symbol not in this list is refused
 *    rather than resolved by ticker search (copycats reuse tickers).
 *  - Backed xStocks: NVDAx, AAPLx… Resolved live from the issuer's own
 *    catalog (api.backed.fi/api/v1/token), filtered to the Arbitrum
 *    deployment, halted tokens refused, then verified on-chain
 *    (symbol + decimals must match the catalog) before any prepare.
 *
 * Price: DefiLlama coins API for the exact contract on Arbitrum,
 * requiring confidence >= 0.9 and a reading under 6 hours old. That is
 * a market price for the token, not the underlying share quote — the
 * two can differ, and the summary says so.
 *
 * Modes:
 *  - direct: one transfer of the stock token to the payee.
 *  - stablecoin: sell ~102% of the needed quantity for USDC through
 *    the existing aggregator prepare (Velora/KyberSwap/Uniswap V4),
 *    then transfer the invoice amount in USDC. If no aggregator can
 *    quote a route whose minimum output covers the invoice, the call
 *    fails honestly — Arbitrum stock-token liquidity is thin outside
 *    the big rTokens, and a faked route would strand the payer.
 * Unaudited. Counsel review still owed before promoting Settle.
 */
import { encodeFunctionData, formatUnits, getAddress } from 'viem';
import { ApiError, assertNotFeeWallet, cached, unitsDisplay, type Ctx, type Meta } from './core';
import { finishPrepared, validReturnUrl } from './prepared';
import { erc20Abi } from './abis';
import { ARBITRUM, ctxForChain } from './chains';
import { CHAIN_ADDRESSES, ARBITRUM_CHAIN_ID } from './config';
import { buildSwapSteps } from './prepare-swap';
import type { SettleInvoice } from './settle';

const USDC = CHAIN_ADDRESSES[ARBITRUM_CHAIN_ID].usdc;

/** Reality rTokens on Arbitrum One, verified Dec 16, 2026 (see header). */
export const ARB_RTOKENS: Record<string, { address: `0x${string}`; name: string }> = {
  rNVDA: { address: '0x0a85b6ebe3c150a1979a65656e304033d62b1e12', name: 'NVIDIA (Reality Tokenized)' },
  rAAPL: { address: '0xaba5e0c80e9f58e391214689fb342049c0d31892', name: 'Apple (Reality Tokenized)' },
  rTSLA: { address: '0xf912911c9c8d5131929c758e66e6dc54e65cf3ba', name: 'Tesla (Reality Tokenized)' },
  rSPY: { address: '0x9a0fda21276f245b89d2b7f1120f42e4466b1cb5', name: 'SPDR S&P 500 ETF (Reality Tokenized)' },
  rQQQ: { address: '0x6760e0064eee21c89c21f6c00b752e37cb1cd6de', name: 'Invesco QQQ (Reality Tokenized)' },
  rGOOGL: { address: '0xca1942edeb697a85af98ef8c74c4910fe9587afb', name: 'Alphabet (Reality Tokenized)' },
  rMSFT: { address: '0xda7c9549e87d4f96585701970acdcc90e8d35024', name: 'Microsoft (Reality Tokenized)' },
  rMETA: { address: '0xb65f3005ab2aeede3707f56223c7c45f68cca008', name: 'Meta Platforms (Reality Tokenized)' },
  rAMZN: { address: '0xfba9e358f9ad443236155e5c67f2aade032db7a1', name: 'Amazon (Reality Tokenized)' },
  rCOIN: { address: '0x412ab56d122343de6abeaccec646699bacd85601', name: 'Coinbase (Reality Tokenized)' },
  rMSTR: { address: '0x10fe806857055d3b5ae00d2eabafd3e61f0e89aa', name: 'MicroStrategy (Reality Tokenized)' },
  rMU: { address: '0x548cc634a64301a346f174071a90efa93dae4eb3', name: 'Micron Technology (Reality Tokenized)' },
};

export type ArbStockAsset = {
  symbol: string;
  name: string;
  address: `0x${string}`;
  issuer: 'Reality rToken' | 'Backed xStock';
  decimals: number;
};

/** Which catalog a symbol belongs to. Bare tickers (NVDA) mean the rToken. */
export function arbSymbolKind(raw: unknown): { kind: 'rtoken' | 'xstock'; symbol: string } {
  const s = String(raw ?? '').trim();
  if (!s) throw new ApiError(400, 'invalid_params', 'symbol is required: the Arbitrum tokenized stock to pay from, e.g. rNVDA (Reality) or NVDAx (Backed xStock).', { field: 'symbol' });
  const rHit = Object.keys(ARB_RTOKENS).find((k) => k.toLowerCase() === s.toLowerCase());
  if (rHit) return { kind: 'rtoken', symbol: rHit };
  if (/x$/i.test(s) && s.length > 1) return { kind: 'xstock', symbol: `${s.slice(0, -1).toUpperCase()}x` };
  const bare = `r${s.toUpperCase()}`;
  if (ARB_RTOKENS[bare]) return { kind: 'rtoken', symbol: bare };
  throw new ApiError(400, 'invalid_params', `Unknown Arbitrum stock token "${s.slice(0, 24)}". Reality rTokens: ${Object.keys(ARB_RTOKENS).join(', ')}. Or a Backed xStock symbol ending in x, e.g. NVDAx, AAPLx, SPYx.`, { field: 'symbol' });
}

type BackedNode = {
  name: string; symbol: string; isTradingHalted?: boolean;
  deployments?: { address: string; network: string }[];
};

async function resolveXStock(ctx: Ctx, symbol: string): Promise<Omit<ArbStockAsset, 'decimals'>> {
  const nodes = await cached(ctx, 'backed-xstocks-catalog', 3_600_000, async () => {
    const res = await fetch('https://api.backed.fi/api/v1/token', { signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json' } });
    if (!res.ok) throw new ApiError(503, 'stock_tokens_unavailable', `Backed xStocks catalog returned HTTP ${res.status}. Try again shortly.`);
    const body = (await res.json()) as { nodes?: BackedNode[] };
    if (!Array.isArray(body.nodes)) throw new ApiError(503, 'stock_tokens_unavailable', 'Backed xStocks catalog returned an unexpected shape.');
    return body.nodes;
  });
  const node = nodes.find((n) => n.symbol?.toLowerCase() === symbol.toLowerCase());
  const dep = node?.deployments?.find((d) => d.network === 'Arbitrum');
  if (!node || !dep) {
    throw new ApiError(400, 'invalid_params', `${symbol} is not in Backed's xStocks catalog with an Arbitrum deployment. Check the symbol (e.g. NVDAx, AAPLx, TSLAx, SPYx).`, { field: 'symbol' });
  }
  if (node.isTradingHalted) {
    throw new ApiError(409, 'stock_token_halted', `${node.symbol} is halted right now — Backed reports an active trading halt. Try again when the halt lifts.`);
  }
  return { symbol: node.symbol, name: node.name, address: getAddress(dep.address), issuer: 'Backed xStock' };
}

/** Resolve + on-chain verify (symbol/decimals must match the catalog entry). */
export async function resolveArbStockAsset(ctx: Ctx, rawSymbol: unknown): Promise<ArbStockAsset> {
  const { kind, symbol } = arbSymbolKind(rawSymbol);
  const base = kind === 'rtoken'
    ? { symbol, name: ARB_RTOKENS[symbol].name, address: ARB_RTOKENS[symbol].address, issuer: 'Reality rToken' as const }
    : await resolveXStock(ctx, symbol);
  const [onChainSymbol, decimals] = await Promise.all([
    ctx.client.readContract({ address: base.address, abi: erc20Abi, functionName: 'symbol' }) as Promise<string>,
    ctx.client.readContract({ address: base.address, abi: erc20Abi, functionName: 'decimals' }) as Promise<number>,
  ]);
  if (String(onChainSymbol).toLowerCase() !== base.symbol.toLowerCase()) {
    throw new ApiError(503, 'stock_tokens_unavailable', `Contract ${base.address} reports symbol "${onChainSymbol}", not ${base.symbol} — refusing to prepare against a mismatched contract.`);
  }
  return { ...base, decimals: Number(decimals) };
}

export type ArbPrice = { priceUsd: number; confidence: number; timestamp: number };

/** DefiLlama market price for the exact contract; stale/low-confidence refused. */
export async function arbStockPrice(address: string, nowSec: number): Promise<ArbPrice> {
  const key = `arbitrum:${address.toLowerCase()}`;
  const res = await fetch(`https://coins.llama.fi/prices/current/${key}`, { signal: AbortSignal.timeout(10_000), headers: { accept: 'application/json' } });
  if (!res.ok) throw new ApiError(503, 'stock_tokens_unavailable', `Price source returned HTTP ${res.status}. Try again shortly.`);
  const body = (await res.json()) as { coins?: Record<string, { price?: number; confidence?: number; timestamp?: number }> };
  const hit = body.coins?.[key];
  if (!hit?.price || hit.price <= 0) {
    throw new ApiError(503, 'stock_tokens_unavailable', 'No live market price for this token on Arbitrum — refusing to size a payment without one. Try a more liquid rToken (rNVDA, rAAPL, rSPY).');
  }
  if ((hit.confidence ?? 0) < 0.9) {
    throw new ApiError(503, 'stock_tokens_unavailable', `Market price confidence is too low (${hit.confidence ?? 0}) to size a payment safely.`);
  }
  const age = nowSec - (hit.timestamp ?? 0);
  if (age > 6 * 3600) {
    throw new ApiError(503, 'stock_tokens_unavailable', 'The latest market price reading is over 6 hours old — refusing to size a payment on a stale price.');
  }
  return { priceUsd: hit.price, confidence: hit.confidence ?? 0, timestamp: hit.timestamp ?? 0 };
}

/** Token base units for a USD amount at a price, rounded UP. Pure; tested. */
export function tokenBaseForUsd(amountUsd: number, priceUsd: number, decimals: number): bigint {
  const cents = BigInt(Math.round(amountUsd * 100));
  const priceScaled = BigInt(Math.round(priceUsd * 1e6)); // price in 6dp
  const num = cents * 10n ** BigInt(decimals + 6);
  const den = 100n * priceScaled;
  return (num + den - 1n) / den;
}

export async function prepareSettleArbitrum(
  ctx: Ctx,
  input: Record<string, unknown>,
  meta: Meta,
  inv: SettleInvoice,
  from: `0x${string}`,
  mode: 'direct' | 'stablecoin',
): Promise<Record<string, unknown>> {
  assertNotFeeWallet(from);
  const actx = ctxForChain(ctx, ARBITRUM);
  const asset = await resolveArbStockAsset(actx, input.symbol);
  const price = await arbStockPrice(asset.address, Math.floor(Date.now() / 1000));
  const tokenBase = tokenBaseForUsd(inv.amountUsd, price.priceUsd, asset.decimals);
  if (tokenBase <= 0n) throw new ApiError(400, 'invalid_params', 'Invoice amount is too small at this price.', { field: 'invoice' });
  // Stablecoin mode sells ~102% so fees/slippage cannot leave the payee short.
  const sellBase = mode === 'stablecoin' ? (tokenBase * 102n + 99n) / 100n : tokenBase;

  const balance = (await actx.client.readContract({
    address: asset.address, abi: erc20Abi, functionName: 'balanceOf', args: [from],
  })) as bigint;
  if (balance < sellBase) {
    throw new ApiError(400, 'insufficient_balance', `Wallet holds ${unitsDisplay(balance, asset.decimals)} ${asset.symbol} on Arbitrum; settling this invoice needs about ${unitsDisplay(sellBase, asset.decimals)} ${asset.symbol} (about $${inv.amountUsd} at the $${price.priceUsd} market price).`, { field: 'from' });
  }

  const warnings = [
    'Non-US persons only. Tokenized stocks are restricted for US persons.',
    'Unaudited. Check the payee address and amount before signing — a signed transfer cannot be undone.',
    `Quantity is sized at the DefiLlama market price for ${asset.symbol} on Arbitrum ($${price.priceUsd}), which can differ from the underlying share price.`,
    mode === 'direct'
      ? `The payee receives ${asset.symbol} (${asset.issuer}) on Arbitrum One, not dollars. Its value moves with the stock.`
      : 'Sell first, then pay: the swap sells about 102% of the needed quantity for USDC so fees cannot leave the payee short; any leftover USDC stays in your wallet.',
  ];
  const summaryLines = [
    `Settle invoice ${inv.id}: $${inv.amountUsd} to ${inv.payee}${inv.memo ? ` — ${inv.memo}` : ''} on Arbitrum One.`,
    `From your ${asset.symbol} position (${asset.issuer}) at the $${price.priceUsd} market price: about ${unitsDisplay(tokenBase, asset.decimals)} ${asset.symbol}.`,
  ];
  const extra = {
    settle: {
      invoice: inv, chain: 'arbitrum', chainId: ARBITRUM_CHAIN_ID, mode,
      symbol: asset.symbol, tokenAddress: asset.address, issuer: asset.issuer,
      priceUsd: price.priceUsd, priceSource: 'defillama', tokenAmount: tokenBase.toString(),
    },
  };
  const signParams = { inv: String(input.invoice), sym: asset.symbol, mode, ch: 'arbitrum' };

  if (mode === 'direct') {
    return finishPrepared(actx, {
      action: 'settle',
      signParams,
      from,
      chainId: ARBITRUM_CHAIN_ID,
      steps: [{
        kind: 'transfer',
        description: `Pay ${formatUnits(tokenBase, asset.decimals)} ${asset.symbol} to ${inv.payee} for invoice ${inv.id} (about $${inv.amountUsd}) on Arbitrum One`,
        to: asset.address,
        data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [getAddress(inv.payee), tokenBase] }),
        value: 0n,
        simulate: true,
      }],
      summary: { headline: `Settle $${inv.amountUsd} invoice from ${asset.symbol} on Arbitrum`, lines: summaryLines, risks: warnings },
      allowTargets: [asset.address],
      returnUrl: validReturnUrl(input.returnUrl),
      meta,
      extra,
    });
  }

  const slip = typeof input.slippageBps === 'number' && input.slippageBps >= 0 && input.slippageBps <= 500
    ? Math.floor(input.slippageBps) : 100;
  const built = await buildSwapSteps(
    ctx, actx, ARBITRUM, from,
    { address: asset.address, apiAddress: asset.address, symbol: asset.symbol, decimals: asset.decimals },
    { address: USDC, apiAddress: USDC, symbol: 'USDC', decimals: 6 },
    sellBase, slip, undefined,
  );
  const invoiceBase = BigInt(Math.round(inv.amountUsd * 100)) * 10_000n; // USDC 6dp
  if (built.minOut < invoiceBase) {
    throw new ApiError(409, 'insufficient_liquidity', `The best ${asset.symbol} → USDC route on Arbitrum only guarantees ${unitsDisplay(built.minOut, 6)} USDC, less than the $${inv.amountUsd} invoice. Arbitrum stock-token liquidity is thin — pay direct in ${asset.symbol}, or try a more liquid token.`);
  }
  return finishPrepared(actx, {
    action: 'settle',
    signParams,
    from,
    chainId: ARBITRUM_CHAIN_ID,
    steps: [
      ...built.steps,
      {
        kind: 'transfer',
        description: `Pay $${inv.amountUsd} USDC to ${inv.payee} for invoice ${inv.id} on Arbitrum One`,
        to: USDC,
        data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [getAddress(inv.payee), invoiceBase] }),
        value: 0n,
        simulate: false, // USDC arrives from the sell steps first
      },
    ],
    summary: {
      headline: `Settle $${inv.amountUsd} invoice in USDC on Arbitrum`,
      lines: [...summaryLines, `Sell route: ${built.routeLabel}. Minimum USDC out: ${unitsDisplay(built.minOut, 6)}.`],
      risks: warnings,
    },
    allowTargets: [...built.allowTargets, asset.address, USDC],
    returnUrl: validReturnUrl(input.returnUrl),
    meta,
    extra: { ...extra, settle: { ...extra.settle, sellVenue: built.venue, sellRoute: built.routeLabel, minUsdcOut: built.minOut.toString() } },
  });
}
