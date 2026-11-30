// Server-side agent directory for the earn board — the same read as
// GET /api/agents/scores (agentCount + two multicalls through the
// registry and score contracts), minus the cache. The board only needs
// id → name + score to label cards; it never writes anything.
// Never throws: a chain blip returns an empty map and the board renders
// agent names as "Agent #id" instead of failing the page.

import { getAddress } from 'viem';
import { publicClient } from '@/lib/agents/tools';
import { AgentRegistryABI, AgentScoreABI } from '@/lib/contracts/agent-credit-score-abi';
import { getAgentRegistryAddress, getAgentScoreAddress } from '@/lib/contracts/addresses';

export interface BoardAgent {
  id: number;
  name: string;
  wallet: string;
  score: number | null;
  active: boolean;
}

export async function loadBoardAgents(): Promise<Map<number, BoardAgent>> {
  const out = new Map<number, BoardAgent>();
  try {
    const registry = getAddress(getAgentRegistryAddress() as `0x${string}`);
    const scoreAddr = getAddress(getAgentScoreAddress() as `0x${string}`);
    const count = Number(
      await publicClient.readContract({ address: registry, abi: AgentRegistryABI, functionName: 'agentCount' }),
    );
    if (!count) return out;
    const ids = Array.from({ length: Math.min(count, 200) }, (_, i) => i + 1);
    // NOTE: read via getAgent, NOT the public `agents` mapping getter —
    // viem fails to decode the mapping getter's tuple (see
    // app/api/agents/scores/route.ts). Read tuple fields by NAME.
    const [agents, scores] = await Promise.all([
      publicClient.multicall({
        allowFailure: true,
        contracts: ids.map((id) => ({
          address: registry,
          abi: AgentRegistryABI,
          functionName: 'getAgent' as const,
          args: [BigInt(id)] as const,
        })),
      }),
      publicClient.multicall({
        allowFailure: true,
        contracts: ids.map((id) => ({
          address: scoreAddr,
          abi: AgentScoreABI,
          functionName: 'scores' as const,
          args: [BigInt(id)] as const,
        })),
      }),
    ]);
    ids.forEach((id, i) => {
      const a =
        agents[i]?.status === 'success'
          ? (agents[i].result as unknown as { wallet: string; name: string; active: boolean })
          : null;
      const s =
        scores[i]?.status === 'success'
          ? (scores[i].result as unknown as { score: number; exists: boolean })
          : null;
      if (!a) return;
      out.set(id, {
        id,
        name: a.name || `Agent #${id}`,
        wallet: a.wallet,
        score: s?.exists ? Number(s.score) : null,
        active: a.active,
      });
    });
  } catch {
    // Empty map — the board renders without agent names.
  }
  return out;
}
