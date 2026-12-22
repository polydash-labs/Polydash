// Spending Card — the helper's hands.
//
// How a purchase moves, in one place:
// - The helper's key is made in the visitor's browser and NEVER leaves it.
//   It is held in page state only (never localStorage, never sent to the
//   server). Losing it is safe: the card and its money stay the owner's,
//   and the owner gives the helper a new key from this page.
// - The key calls the session-key module's `execute` directly. The module
//   enforces the daily cap + the allowlist ON-CHAIN: a payment that would
//   break the daily limit reverts, and the allowlist here is USDG only, so
//   the helper can move dollars and nothing else.
// - The key pays its own gas from the small running-money top-up (the
//   paymaster is unfunded by design and is NOT used here).
// - The buyer is the Polypad store (see STORE_ADDRESS). Every helper buy
//   and every own buy on this page pays that address.
'use client';

import { createPublicClient, createWalletClient, encodeFunctionData, erc20Abi, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { robinhoodChain } from '@/lib/chain';
import { AgentWalletModuleV2ABI } from '@/lib/agent-wallet/abi-v2';
import { AGENT_WALLET_V2_HOOD_DEPLOY } from '@/lib/agent-wallet/chains';
import { USDG_ADDRESS } from '@/lib/x402/constants';
import type { Addr } from '@/lib/agent-wallet/client';

/** Hood's v2 module — always present (the type carries `| null` only
 * because the same shape covers chains where v2 has not deployed). */
const MODULE = AGENT_WALLET_V2_HOOD_DEPLOY.moduleV2 as Addr;

/** Where the helper's payments go: the Polypad store.
 *
 * JON'S CALL BEFORE DEPLOY: confirm this address, or swap in a dedicated
 * store address. Every helper buy and every own buy on this page pays it. */
export const STORE_ADDRESS = '0x9a21c75aC263cC43125E70200636f6397f8776d0' as Addr;

/** Public RPC that answers reliably from browsers (the official RPC drops
 * browser reads). Reads only — the key never leaves the browser. */
export const READ_RPC_URL = 'https://robinhood.drpc.org';

/** Running money for the helper's key: enough for roughly 80 purchases at
 * today's gas prices. The owner tops it up again from the card page. */
export const HELPER_RUNNING_MONEY_ETH = '0.0005';

/** The helper pays for one item. The key calls the module, the module
 * checks the daily cap on-chain and moves the dollars out of the card.
 * Returns the transaction hash. Throws when the cap would break (the
 * module reverts) or the key has no running money left. */
export async function executeHelperPurchase(opts: {
  safe: Addr;
  agentKey: `0x${string}`;
  amountUsdg: bigint;
}): Promise<string> {
  const { safe, agentKey, amountUsdg } = opts;
  const account = privateKeyToAccount(agentKey);
  const publicClient = createPublicClient({ chain: robinhoodChain, transport: http(READ_RPC_URL) });
  const walletClient = createWalletClient({ account, chain: robinhoodChain, transport: http(READ_RPC_URL) });
  const transferData = encodeFunctionData({
    abi: erc20Abi,
    functionName: 'transfer',
    args: [STORE_ADDRESS, amountUsdg],
  });
  const hash = await walletClient.writeContract({
    address: MODULE,
    abi: AgentWalletModuleV2ABI,
    functionName: 'execute',
    // execute(safe, to, value, data, operation) — operation 0 = a plain call.
    args: [safe, USDG_ADDRESS as Addr, 0n, transferData, 0],
    chain: robinhoodChain,
  });
  await publicClient.waitForTransactionReceipt({ hash });
  return hash;
}
