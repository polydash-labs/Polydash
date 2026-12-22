// Pure evaluators for the public /status probes. Each takes the parsed JSON
// reply (or null) plus elapsed ms and returns an honest state + plain detail.
// No fake green: a missing/malformed reply is "down", never "ok".

export type ProbeState = 'ok' | 'slow' | 'unknown' | 'down';
export type ProbeResult = { state: ProbeState; detail: string };

export const SLOW_MS = 5000;
// Keeper needs gas to poke price feeds / execute fund buys. Below the low
// mark it is degraded; below the empty mark automation is effectively paused.
export const KEEPER_LOW_WEI = 5_000_000_000_000_000n; // 0.005 ETH
export const KEEPER_EMPTY_WEI = 1_000_000_000_000_000n; // 0.001 ETH
export const KEEPER_ADDRESS = '0x3e298C64B4073ccFfd9df671eBaEdb886Dcb9270';

function timed(state: ProbeState, detail: string, ms: number): ProbeResult {
  if (state === 'ok' && ms > SLOW_MS) return { state: 'slow', detail: `${detail} (slow: ${ms} ms)` };
  return { state, detail };
}

export function evaluateHealth(json: unknown, ms: number): ProbeResult {
  const j = json as { status?: string; tools?: number } | null;
  if (j?.status === 'ok') {
    return timed('ok', `Answered in ${ms} ms${typeof j.tools === 'number' ? ` · ${j.tools} public tools` : ''}`, ms);
  }
  return { state: 'down', detail: 'The health endpoint did not report ok.' };
}

export function evaluateToolsList(json: unknown, ms: number): ProbeResult {
  const j = json as { result?: { tools?: unknown[] } } | null;
  const tools = j?.result?.tools;
  if (Array.isArray(tools) && tools.length > 0) {
    return timed('ok', `Answered in ${ms} ms · ${tools.length} tools listed`, ms);
  }
  return { state: 'down', detail: 'The MCP endpoint listed no tools.' };
}

export function evaluateCatalog(json: unknown, ms: number): ProbeResult {
  const j = json as { resources?: unknown[] } | null;
  if (Array.isArray(j?.resources) && j.resources.length > 0) {
    return timed('ok', `Answered in ${ms} ms · ${j.resources.length} paid reports in the catalog`, ms);
  }
  return { state: 'down', detail: 'The x402 catalog listed no paid reports.' };
}

export function evaluateModels(json: unknown, ms: number): ProbeResult {
  const j = json as { models?: unknown[]; default?: string } | null;
  if (Array.isArray(j?.models) && j.models.length > 0) {
    return timed('ok', `Answered in ${ms} ms · ${j.models.length} models${j.default ? `, default ${j.default}` : ''}`, ms);
  }
  return { state: 'down', detail: 'Polyagent listed no models.' };
}

export function evaluateBlock(json: unknown, ms: number): ProbeResult {
  const j = json as { result?: string; error?: { message?: string } } | null;
  if (typeof j?.result === 'string') {
    return timed('ok', `Answered in ${ms} ms · block ${parseInt(j.result, 16).toLocaleString('en-US')}`, ms);
  }
  if (j?.error) return { state: 'down', detail: `The chain answered with an error: ${j.error.message ?? 'unknown error'}.` };
  return { state: 'down', detail: 'No block number in the reply.' };
}

export function evaluateKeeperBalance(json: unknown): ProbeResult {
  const j = json as { result?: string } | null;
  if (typeof j?.result !== 'string') {
    return { state: 'unknown', detail: 'Could not read the keeper wallet balance from the chain.' };
  }
  let wei: bigint;
  try {
    wei = BigInt(j.result);
  } catch {
    return { state: 'unknown', detail: 'Could not read the keeper wallet balance from the chain.' };
  }
  const eth = Number(wei) / 1e18;
  const shown = eth < 0.0001 ? eth.toExponential(1) : eth.toFixed(4);
  if (wei >= KEEPER_LOW_WEI) return { state: 'ok', detail: `Keeper wallet holds ${shown} ETH for gas.` };
  if (wei >= KEEPER_EMPTY_WEI) {
    return { state: 'slow', detail: `Keeper wallet is low on gas (${shown} ETH). Automated price-feed updates and fund buys may pause soon.` };
  }
  return {
    state: 'down',
    detail: `Keeper wallet is out of gas (${shown} ETH). Automated price-feed updates and fund buys are paused until it is topped up; your funds are not affected.`,
  };
}
