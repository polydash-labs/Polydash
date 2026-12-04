// Pure helpers for the public proof page (/proof) — no I/O, no Next.js.
// Everything here is unit-tested in settled.test.ts. The live reads live
// in ./server.ts.

/** x402 product prices, in smallest units of the settlement token (6dp).
 * token-report $0.01, cto-report $0.05, fund-nav $0.01 — see /api/pulse x402.
 * A settled x402 payment is exactly one of these amounts: the facilitator
 * only settles exact product prices. Anything else arriving at the fee
 * wallet (escrow funding, escrow fees, dust) is NOT an x402 payment. */
export const X402_PRODUCT_AMOUNTS = [10_000, 50_000] as const;

/** True when an inbound transfer to the fee wallet is a settled x402 payment. */
export function isX402Payment(valueRaw: number): boolean {
  return (X402_PRODUCT_AMOUNTS as readonly number[]).includes(valueRaw);
}

/** Sum + count of the settled payments in a transfer list. */
export function summarizeSettledPayments(
  transfers: { value: number }[],
): { count: number; totalUsd: number } {
  let count = 0;
  let totalRaw = 0;
  for (const t of transfers) {
    if (isX402Payment(t.value)) {
      count += 1;
      totalRaw += t.value;
    }
  }
  return { count, totalUsd: Math.round((totalRaw / 1e6) * 100) / 100 };
}

/** A transfer list is only evidence when every counted row is a product price;
 * this flags rows that arrived at the fee wallet but are not x402 payments,
 * so the page can say why the wallet balance is higher than settled volume. */
export function summarizeNonProductInflows(
  transfers: { value: number }[],
): { count: number; totalUsd: number } {
  let count = 0;
  let totalRaw = 0;
  for (const t of transfers) {
    if (!isX402Payment(t.value)) {
      count += 1;
      totalRaw += t.value;
    }
  }
  return { count, totalUsd: Math.round((totalRaw / 1e6) * 100) / 100 };
}

/** Net paid to the agent for a settled escrow lock, in dollars.
 * The lock's agentShare is the GROSS agent portion; the platform fee is
 * taken from it (AgentEarnEscrowV2.sol release/panelResolve). Pilot lock:
 * agentShare 10,000,000 ($10.00), feePaid 250,000 ($0.25) -> $9.75, which
 * the release receipt confirms (Transfer $9.75 to the agent, $0.25 to the
 * fee wallet, tx 0xc5973ecf…). */
export function netPaidUsd(agentShareRaw: bigint, feePaidRaw: bigint, decimals = 6): number {
  const net = Number(agentShareRaw - feePaidRaw) / 10 ** decimals;
  return Math.round(net * 100) / 100;
}

export function formatUsd(n: number): string {
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatEth(wei: bigint): string {
  const eth = Number(wei) / 1e18;
  return `${eth.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 5 })} ETH`;
}

/** Shorten an address/tx hash for display: 0x9a21…76d0. */
export function shortHash(hash: string): string {
  return hash.length > 12 ? `${hash.slice(0, 6)}…${hash.slice(-4)}` : hash;
}

export const HOOD_EXPLORER = 'https://robinhoodchain.blockscout.com';
export const BASE_EXPLORER = 'https://basescan.io';

export function hoodTxUrl(txHash: string): string {
  return `${HOOD_EXPLORER}/tx/${txHash}`;
}
export function hoodAddressUrl(address: string): string {
  return `${HOOD_EXPLORER}/address/${address}`;
}
export function baseTxUrl(txHash: string): string {
  return `${BASE_EXPLORER}/tx/${txHash}`;
}
export function baseAddressUrl(address: string): string {
  return `${BASE_EXPLORER}/address/${address}`;
}
