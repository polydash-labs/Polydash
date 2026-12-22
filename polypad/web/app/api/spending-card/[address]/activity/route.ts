import { NextResponse, type NextRequest } from 'next/server';
import { createPublicClient, erc20Abi, http, isAddress, parseAbiItem } from 'viem';
import { robinhoodChain } from '@/lib/chain';
import { AgentWalletModuleV2ABI } from '@/lib/agent-wallet/abi-v2';
import { AGENT_WALLET_V2_HOOD_DEPLOY } from '@/lib/agent-wallet/chains';
import { USDG_ADDRESS } from '@/lib/x402/constants';
import { STORE_ADDRESS } from '@/app/spending-card/_lib/agent-execute';

export const dynamic = 'force-dynamic';
export const maxDuration = 10;

/**
 * Spending Card — both buy lists, read from the chain.
 *
 * helperBuys: every payment the helper made, from the module's Executed
 * events for this card. ownBuys: every payment the shopper made directly,
 * from dollar transfers from their address to the store. Each row carries
 * its receipt hash; the item name is matched on the page from its own
 * record of what was approved (the chain proves the money moved, not what
 * was bought). No rows are ever invented here.
 */
const client = createPublicClient({
  chain: robinhoodChain,
  transport: http('https://robinhood.drpc.org', { timeout: 8_000 }),
});

/** Hood's v2 deploy — always present (the type carries `| null` only
 * because the same shape covers chains where v2 has not deployed). */
const MODULE = AGENT_WALLET_V2_HOOD_DEPLOY.moduleV2 as `0x${string}`;
const FACTORY = AGENT_WALLET_V2_HOOD_DEPLOY.factoryV2 as `0x${string}`;
const USDG = USDG_ADDRESS as `0x${string}`;
/** drpc's free plan caps eth_getLogs at 100-block ranges ("ranges over 100
 * blocks are not supported on free plan", verified Dec 6 2026). */
const LOG_CHUNK = 100n;
/** 60 chunks = 6,000 blocks, about 14 minutes of Hood blocks. History
 * older than that is not reachable through the free RPC; the route returns
 * the recent window (and flags it) instead of failing. (The window is
 * inclusive, so 5,000 blocks need 51 chunks — the cap has headroom.) */
const MAX_CHUNKS = 60;
const WINDOW = 5_000n;
/** Creation-block scan stops after this many 100-block chunks; a card made
 * on this page is found in the first chunk or two. */
const CREATION_SCAN_CHUNKS = 15;

/** Retry a log read that failed transiently (the free RPC rate-limits
 * bursts). A too-wide range is permanent and is never retried. */
async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes('ranges over 100 blocks')) throw e;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw last;
}

const ExecutedEvent = parseAbiItem(
  'event Executed(address indexed safe, address indexed key, address indexed target, address token, uint256 amount, uint256 value)',
);
const TransferEvent = parseAbiItem(
  'event Transfer(address indexed from, address indexed to, uint256 value)',
);
const WalletCreatedV2Event = parseAbiItem(
  'event WalletCreatedV2(address indexed safe, address indexed owner, address indexed agentKey, uint256 dailyCap)',
);

type LogParams = {
  address: `0x${string}`;
  event: ReturnType<typeof parseAbiItem>;
  args?: Record<string, unknown>;
  fromBlock: bigint;
  toBlock: bigint;
};

async function getLogsChunked(p: LogParams): Promise<unknown[]> {
  const ranges: { fromBlock: bigint; toBlock: bigint }[] = [];
  for (let s = p.fromBlock; s <= p.toBlock; s += LOG_CHUNK) {
    const e = s + LOG_CHUNK - 1n;
    ranges.push({ fromBlock: s, toBlock: e > p.toBlock ? p.toBlock : e });
  }
  if (ranges.length > MAX_CHUNKS) throw new Error('History scan too large.');
  const out: unknown[] = [];
  // 8 chunks in flight at a time; each chunk is a 100-block range (the
  // drpc free plan's limit).
  for (let i = 0; i < ranges.length; i += 8) {
    const batch = ranges.slice(i, i + 8);
    const parts = await Promise.all(
      batch.map(({ fromBlock, toBlock }) =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        withRetry(async () => client.getLogs({ ...p, fromBlock, toBlock } as any) as Promise<unknown[]>)),
    );
    for (const part of parts) out.push(...part);
  }
  return out;
}

/** Find the block this card was created in, scanning backwards from the
 * tip — a card made on this page is near the tip, so this is usually one
 * or two calls. Falls back to the recent window when nothing is found. */
async function findCreatedBlock(safe: `0x${string}`, latest: bigint): Promise<bigint> {
  const deployBlock = 121006574n;
  let chunks = 0;
  for (let e = latest; e >= deployBlock; e -= LOG_CHUNK) {
    if (++chunks > CREATION_SCAN_CHUNKS) break;
    const s = e - LOG_CHUNK + 1n < deployBlock ? deployBlock : e - LOG_CHUNK + 1n;
    const logs = await withRetry(async () => (await client.getLogs({
      address: FACTORY, event: WalletCreatedV2Event, args: { safe }, fromBlock: s, toBlock: e,
    })) as { blockNumber: bigint }[]);
    if (logs.length) return logs[logs.length - 1].blockNumber;
  }
  return latest > WINDOW ? latest - WINDOW : 0n;
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ address: string }> }) {
  const { address } = await ctx.params;
  const url = new URL(req.url);
  const owner = url.searchParams.get('owner') ?? '';
  const fromParam = url.searchParams.get('from') ?? '';
  if (!address || !isAddress(address, { strict: false })) {
    return NextResponse.json({ error: 'That card number is not valid.' }, { status: 400 });
  }
  if (owner && !isAddress(owner, { strict: false })) {
    return NextResponse.json({ error: 'That owner address is not valid.' }, { status: 400 });
  }
  const safe = address as `0x${string}`;
  try {
    const latest = await withRetry(() => client.getBlockNumber());
    // History is bounded to the recent window (the free RPC caps log
    // ranges at 100 blocks); a `from` older than that is clamped.
    const windowStart = latest > WINDOW ? latest - WINDOW : 0n;
    const requested = /^\d+$/.test(fromParam) ? BigInt(fromParam) : await findCreatedBlock(safe, latest);
    const from = requested < windowStart ? windowStart : requested;
    // A failed log read degrades to empty lists, never a 500: the page
    // still shows the card; it just notes the buy lists could not load.
    let execLogs: unknown[] = [];
    let transferLogs: unknown[] = [];
    let historyUnavailable = false;
    try {
      [execLogs, transferLogs] = await Promise.all([
        getLogsChunked({ address: MODULE, event: ExecutedEvent, args: { safe }, fromBlock: from, toBlock: latest }),
        owner
          ? getLogsChunked({ address: USDG, event: TransferEvent, args: { from: owner as `0x${string}`, to: STORE_ADDRESS }, fromBlock: from, toBlock: latest })
          : Promise.resolve([]),
      ]);
    } catch (e) {
      console.error('[spending-card-activity] history unavailable', address, e);
      historyUnavailable = true;
    }
    const helperBuys = (execLogs as { args: { target: string; token: string; amount: bigint }; blockNumber: bigint; transactionHash: string }[])
      .filter((l) => l.args.token.toLowerCase() === USDG.toLowerCase())
      .map((l) => ({
        txHash: l.transactionHash,
        blockNumber: l.blockNumber.toString(),
        amountUsdg: l.args.amount.toString(),
      }))
      .sort((a, b) => Number(BigInt(b.blockNumber) - BigInt(a.blockNumber)));
    const ownBuys = (transferLogs as { args: { value: bigint }; blockNumber: bigint; transactionHash: string }[])
      .map((l) => ({
        txHash: l.transactionHash,
        blockNumber: l.blockNumber.toString(),
        amountUsdg: l.args.value.toString(),
      }))
      .sort((a, b) => Number(BigInt(b.blockNumber) - BigInt(a.blockNumber)));
    return NextResponse.json({ fromBlock: from.toString(), latestBlock: latest.toString(), helperBuys, ownBuys, historyUnavailable });
  } catch (e) {
    console.error('[spending-card-activity]', address, e);
    return NextResponse.json({ error: 'Could not read the buy lists right now.' }, { status: 500 });
  }
}
