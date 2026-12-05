import { decodeEventLog, erc20Abi, parseAbiItem, type Log } from 'viem'
import { isRateLimit, rewardsClient, rpcBatch, sleep } from './chain'
import { fetchAllPools } from '../staking'

const TRANSFER = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)')
const ZERO = '0x0000000000000000000000000000000000000000'
export const WINDOW_DAYS = 7

export type TraderStat = { wallet: string; buy: bigint; sell: bigint; buyCount: number; sellCount: number }
export type ScanResult = {
  fromBlock: number
  toBlock: number
  windowStart: Date
  windowEnd: Date
  decimals: number
  symbol: string
  transfers: number
  markets: string[]
  traders: TraderStat[]
}

/** Binary-search the first block with timestamp >= ts. */
async function blockAtOrAfter(ts: number, latest: bigint): Promise<bigint> {
  let lo = 0n
  let hi = latest
  // narrow lower bound quickly (~10 blocks/s on Robinhood Chain)
  const latestBlock = await rewardsClient.getBlock({ blockNumber: latest })
  const guess = latest - BigInt(Math.max(0, Number(latestBlock.timestamp) - ts)) * 12n
  if (guess > 0n) {
    const g = await rewardsClient.getBlock({ blockNumber: guess })
    if (Number(g.timestamp) <= ts) lo = guess
  }
  while (lo < hi) {
    const mid = (lo + hi) / 2n
    const b = await rewardsClient.getBlock({ blockNumber: mid })
    if (Number(b.timestamp) < ts) lo = mid + 1n
    else hi = mid
  }
  return lo
}

/** getLogs with adaptive range splitting (RPC caps results at 10k logs per query). */
async function fetchTransfers(token: `0x${string}`, from: bigint, to: bigint): Promise<Log[]> {
  const logs: Log[] = []
  const stack: [bigint, bigint][] = [[from, to]]
  let throttled = 0
  while (stack.length) {
    const [a, b] = stack.pop()!
    try {
      const part = await rewardsClient.getLogs({ address: token, event: TRANSFER, fromBlock: a, toBlock: b })
      logs.push(...(part as Log[]))
      throttled = 0
    } catch (e) {
      const msg = String((e as Error)?.message || e)
      if (isRateLimit(msg) && throttled < 10) {
        throttled++
        await sleep(Math.min(10000, 1000 * throttled))
        stack.push([a, b])
        continue
      }
      if (b - a < 50n) {
        console.error('getLogs failed', msg)
        throw new Error(`RPC getLogs failed: ${msg.slice(0, 160)}`)
      }
      const mid = (a + b) / 2n
      stack.push([mid + 1n, b], [a, mid])
    }
  }
  return logs
}

async function stakingPools(): Promise<string[]> {
  try {
    const pools = await fetchAllPools()
    return pools.map((p) => p.pool.toLowerCase())
  } catch (e) {
    console.warn('Could not load staking pools for exclusion:', e)
    return []
  }
}

/**
 * Scan the last 7 days of token transfers and compute per-wallet buy/sell volume.
 * A trade is any transaction where tokens move to/from a market contract (DEX pool, pair, bonding curve).
 * The trader is the wallet that signed the transaction; its net token change in that tx decides buy vs sell.
 */
export async function scanVolume(opts: {
  token: string
  pools: string[]
  exclude: string[]
}): Promise<ScanResult> {
  const token = opts.token.toLowerCase() as `0x${string}`
  const [decimals, symbol, latest] = await Promise.all([
    rewardsClient.readContract({ address: token, abi: erc20Abi, functionName: 'decimals' }).catch(() => 18),
    rewardsClient.readContract({ address: token, abi: erc20Abi, functionName: 'symbol' }).catch(() => 'TOKEN'),
    rewardsClient.getBlockNumber(),
  ])
  const latestBlock = await rewardsClient.getBlock({ blockNumber: latest })
  const windowEnd = new Date(Number(latestBlock.timestamp) * 1000)
  const startTs = Number(latestBlock.timestamp) - WINDOW_DAYS * 86400
  const fromBlock = await blockAtOrAfter(startTs, latest)

  const raw = await fetchTransfers(token, fromBlock, latest)
  const transfers = raw
    .map((l) => {
      try {
        const d = decodeEventLog({ abi: [TRANSFER], data: l.data, topics: l.topics })
        return {
          tx: l.transactionHash as string,
          from: (d.args.from as string).toLowerCase(),
          to: (d.args.to as string).toLowerCase(),
          value: d.args.value as bigint,
        }
      } catch {
        return null
      }
    })
    .filter((t): t is NonNullable<typeof t> => !!t && t.value > 0n)

  const exclude = new Set([ZERO, token, ...opts.exclude.map((a) => a.toLowerCase()), ...(await stakingPools())])

  // Determine market contracts
  let markets: Set<string>
  if (opts.pools.length) {
    markets = new Set(opts.pools.map((p) => p.toLowerCase()))
  } else {
    const addrs = Array.from(new Set(transfers.flatMap((t) => [t.from, t.to]))).filter((a) => !exclude.has(a))
    const codes = await rpcBatch<string>(addrs.map((a) => ({ method: 'eth_getCode', params: [a, 'latest'] })))
    markets = new Set(
      addrs.filter((a, i) => {
        const c = codes[i]
        // real contracts only; skip empty code and EIP-7702 delegated EOAs (0xef0100...)
        return !!c && c !== '0x' && !c.startsWith('0xef0100')
      }),
    )
  }

  // Group transfers by transaction, keep txs touching a market
  const byTx = new Map<string, typeof transfers>()
  for (const t of transfers) {
    const arr = byTx.get(t.tx)
    if (arr) arr.push(t)
    else byTx.set(t.tx, [t])
  }
  const tradeTxs = Array.from(byTx.entries()).filter(([, ts]) => ts.some((t) => markets.has(t.from) || markets.has(t.to)))

  const txInfo = await rpcBatch<{ from: string }>(tradeTxs.map(([hash]) => ({ method: 'eth_getTransactionByHash', params: [hash] })))

  const stats = new Map<string, TraderStat>()
  const usedMarkets = new Set<string>()
  tradeTxs.forEach(([, ts], i) => {
    const origin = txInfo[i]?.from?.toLowerCase()
    if (!origin || exclude.has(origin) || markets.has(origin)) return
    let delta = 0n
    for (const t of ts) {
      if (t.to === origin) delta += t.value
      if (t.from === origin) delta -= t.value
      if (markets.has(t.from)) usedMarkets.add(t.from)
      if (markets.has(t.to)) usedMarkets.add(t.to)
    }
    if (delta === 0n) return
    const s = stats.get(origin) ?? { wallet: origin, buy: 0n, sell: 0n, buyCount: 0, sellCount: 0 }
    if (delta > 0n) {
      s.buy += delta
      s.buyCount++
    } else {
      s.sell += -delta
      s.sellCount++
    }
    stats.set(origin, s)
  })

  return {
    fromBlock: Number(fromBlock),
    toBlock: Number(latest),
    windowStart: new Date(startTs * 1000),
    windowEnd,
    decimals: Number(decimals),
    symbol: String(symbol),
    transfers: transfers.length,
    markets: Array.from(usedMarkets),
    traders: Array.from(stats.values()),
  }
}

/** Split `total` wei pro-rata by volume. Remainder dust (< 1 wei per wallet) stays in the reward wallet. */
export function splitByVolume(total: bigint, vols: { id: string; volume: bigint }[]) {
  const sum = vols.reduce((a, v) => a + v.volume, 0n)
  if (sum === 0n) return vols.map((v) => ({ id: v.id, amount: 0n }))
  return vols.map((v) => ({ id: v.id, amount: (total * v.volume) / sum }))
}
