import { NextResponse, type NextRequest } from 'next/server';
import { createPublicClient, erc20Abi, http, isAddress } from 'viem';
import { robinhoodChain } from '@/lib/chain';
import { AgentWalletModuleV2ABI } from '@/lib/agent-wallet/abi-v2';
import { AGENT_WALLET_V2_HOOD_DEPLOY } from '@/lib/agent-wallet/chains';
import { USDG_ADDRESS } from '@/lib/x402/constants';

export const dynamic = 'force-dynamic';
export const maxDuration = 10;

/**
 * Spending Card — fast live state for one card.
 *
 * Deliberately NOT the wallet-detail route: that route scans event history
 * and currently 500s in Production (its full-range log scan is rejected by
 * the official RPC). This route makes only single-block reads, through the
 * public RPC that answers reliably, so it stays fast:
 * balance, dollars held, frozen, the helper's key, the daily limit, and
 * what the helper has spent today. No event scans, no history.
 */
const client = createPublicClient({
  chain: robinhoodChain,
  transport: http('https://robinhood.drpc.org', { timeout: 8_000 }),
});

/** Hood's v2 module — always present (the type carries `| null` only
 * because the same shape covers chains where v2 has not deployed). */
const MODULE = AGENT_WALLET_V2_HOOD_DEPLOY.moduleV2 as `0x${string}`;
const USDG = USDG_ADDRESS as `0x${string}`;
const ZERO = '0x0000000000000000000000000000000000000000';

export async function GET(_req: NextRequest, ctx: { params: Promise<{ address: string }> }) {
  const { address } = await ctx.params;
  if (!address || !isAddress(address, { strict: false })) {
    return NextResponse.json({ error: 'That card number is not valid.' }, { status: 400 });
  }
  const safe = address as `0x${string}`;
  try {
    const [eth, usdg, frozen, agentKey] = await Promise.all([
      client.getBalance({ address: safe }),
      client.readContract({ address: USDG, abi: erc20Abi, functionName: 'balanceOf', args: [safe] }) as Promise<bigint>,
      client.readContract({ address: MODULE, abi: AgentWalletModuleV2ABI, functionName: 'frozen', args: [safe] }) as Promise<boolean>,
      client.readContract({ address: MODULE, abi: AgentWalletModuleV2ABI, functionName: 'agentKeyOf', args: [safe] }) as Promise<string>,
    ]);
    if (agentKey === ZERO) {
      return NextResponse.json({
        safe, eth: eth.toString(), usdg: usdg.toString(), frozen,
        agentKey: null, dailyCapUsdg: null, spentTodayUsdg: null, day: null, expiry: null, active: false,
      });
    }
    const [policy, caps, spent, active] = await Promise.all([
      client.readContract({ address: MODULE, abi: AgentWalletModuleV2ABI, functionName: 'getPolicy', args: [safe, agentKey as `0x${string}`] }) as Promise<{ expiry: bigint; startHour: number; endHour: number; exists: boolean }>,
      client.readContract({ address: MODULE, abi: AgentWalletModuleV2ABI, functionName: 'getTokenCaps', args: [safe, agentKey as `0x${string}`, USDG] }) as Promise<{ daily: bigint }>,
      client.readContract({ address: MODULE, abi: AgentWalletModuleV2ABI, functionName: 'getSpent', args: [safe, agentKey as `0x${string}`, USDG] }) as Promise<[bigint, bigint]>,
      client.readContract({ address: MODULE, abi: AgentWalletModuleV2ABI, functionName: 'isKeyActive', args: [safe, agentKey as `0x${string}`] }) as Promise<boolean>,
    ]);
    if (!policy.exists) {
      return NextResponse.json({
        safe, eth: eth.toString(), usdg: usdg.toString(), frozen,
        agentKey, dailyCapUsdg: null, spentTodayUsdg: null, day: null, expiry: null, active: false,
      });
    }
    return NextResponse.json({
      safe,
      eth: eth.toString(),
      usdg: usdg.toString(),
      frozen,
      agentKey,
      dailyCapUsdg: caps.daily.toString(),
      spentTodayUsdg: spent[0].toString(),
      day: Number(spent[1]),
      expiry: Number(policy.expiry),
      active,
    });
  } catch (e) {
    console.error('[spending-card-state]', address, e);
    return NextResponse.json({ error: 'Could not read the card right now.' }, { status: 500 });
  }
}
