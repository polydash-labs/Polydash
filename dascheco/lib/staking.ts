import { createPublicClient, defineChain, formatUnits, http } from 'viem'
import { ERC20_ABI, FACTORY_ABI } from './staking-abi'
import { FACTORY_V2_ABI } from './staking-abi-v2'

export const robinhoodChain = defineChain({
  id: 4663,
  name: 'Robinhood Chain',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.mainnet.chain.robinhood.com'] } },
  blockExplorers: { default: { name: 'Blockscout', url: 'https://robinhoodchain.blockscout.com' } },
})

/** Legacy V1 factory: 1% fee on unstaked principal. Kept so existing stakers can withdraw. */
export const STAKING_FACTORY_V1 = '0x0aAEa47d2e7303EC5a809062eafa59e7F011D857' as const
/** Current V2 factory: creator-chosen 1–5% fee taken from rewards only (30% platform / 70% creator). */
export const STAKING_FACTORY_V2 = '0x904b8F5d95B593b5F4a6Dbb116b58e1d5CBe93f0' as const
export const STAKING_FACTORY = STAKING_FACTORY_V2
export const EXPLORER = 'https://robinhoodchain.blockscout.com'
/** Legacy V1 unstake fee. */
export const UNSTAKE_FEE_PCT = 1
export const CLAIM_FEE_MIN_PCT = 1
export const CLAIM_FEE_MAX_PCT = 5
export const PLATFORM_SHARE_PCT = 30
export const CREATOR_SHARE_PCT = 70

export const publicClient = createPublicClient({ chain: robinhoodChain, transport: http() })

export type PoolInfo = {
  pool: `0x${string}`
  creator: `0x${string}`
  stakeToken: `0x${string}`
  rewardToken: `0x${string}`
  stakeSymbol: string
  rewardSymbol: string
  stakeDecimals: number
  rewardDecimals: number
  name: string
  description: string
  startTime: bigint
  endTime: bigint
  totalRewards: bigint
  rewardRate: bigint
  totalStaked: bigint
  maxTotalStake: bigint
  stakerCount: bigint
  /** V1 only: fee on unstaked principal (0 for V2). */
  unstakeFeeBps: bigint
  /** V2 only: fee on claimed rewards (0 for V1). */
  claimFeeBps: bigint
  verified: boolean
  version: 1 | 2
}

const tokenMeta = new Map<string, Promise<{ symbol: string; decimals: number }>>()
function getTokenMeta(addr: `0x${string}`) {
  const key = addr.toLowerCase()
  let m = tokenMeta.get(key)
  if (!m) {
    m = Promise.all([
      publicClient.readContract({ address: addr, abi: ERC20_ABI, functionName: 'symbol' }).catch(() => '???'),
      publicClient.readContract({ address: addr, abi: ERC20_ABI, functionName: 'decimals' }).catch(() => 18),
    ]).then(([symbol, decimals]) => ({ symbol: String(symbol), decimals: Number(decimals) }))
    tokenMeta.set(key, m)
  }
  return m
}

async function fetchPoolV2(address: `0x${string}`): Promise<PoolInfo> {
  const i = await publicClient.readContract({
    address: STAKING_FACTORY_V2,
    abi: FACTORY_V2_ABI,
    functionName: 'getPoolInfo',
    args: [address],
  })
  const [s, r] = await Promise.all([getTokenMeta(i.stakeToken), getTokenMeta(i.rewardToken)])
  return {
    ...i,
    stakeSymbol: s.symbol,
    stakeDecimals: s.decimals,
    rewardSymbol: r.symbol,
    rewardDecimals: r.decimals,
    unstakeFeeBps: BigInt(0),
    version: 2,
  }
}

async function fetchAllPoolsV2(): Promise<PoolInfo[]> {
  const n = await publicClient.readContract({ address: STAKING_FACTORY_V2, abi: FACTORY_V2_ABI, functionName: 'poolsLength' })
  const addrs: `0x${string}`[] = []
  const page = BigInt(50)
  for (let off = BigInt(0); off < n; off += page) {
    const list = await publicClient.readContract({
      address: STAKING_FACTORY_V2,
      abi: FACTORY_V2_ABI,
      functionName: 'getPoolAddresses',
      args: [off, page],
    })
    addrs.push(...list)
  }
  const res = await Promise.allSettled(addrs.map((a) => fetchPoolV2(a)))
  return res.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
}

async function fetchAllPoolsV1(): Promise<PoolInfo[]> {
  const n = await publicClient.readContract({ address: STAKING_FACTORY_V1, abi: FACTORY_ABI, functionName: 'poolsLength' })
  const out: PoolInfo[] = []
  const page = BigInt(25)
  for (let off = BigInt(0); off < n; off += page) {
    const list = await publicClient.readContract({
      address: STAKING_FACTORY_V1,
      abi: FACTORY_ABI,
      functionName: 'getPools',
      args: [off, page],
    })
    out.push(...(list as unknown as Omit<PoolInfo, 'version' | 'claimFeeBps'>[]).map((p) => ({ ...p, claimFeeBps: BigInt(0), version: 1 as const })))
  }
  return out
}

/** All pools: V2 first, then legacy V1. A failure on one factory doesn't hide the other. */
export async function fetchAllPools(): Promise<PoolInfo[]> {
  const [v2, v1] = await Promise.allSettled([fetchAllPoolsV2(), fetchAllPoolsV1()])
  if (v2.status === 'rejected' && v1.status === 'rejected') throw v2.reason
  return [...(v2.status === 'fulfilled' ? v2.value : []), ...(v1.status === 'fulfilled' ? v1.value : [])]
}

export async function fetchPool(address: `0x${string}`): Promise<PoolInfo> {
  const isV2 = await publicClient
    .readContract({ address: STAKING_FACTORY_V2, abi: FACTORY_V2_ABI, functionName: 'isPool', args: [address] })
    .catch(() => false)
  if (isV2) return fetchPoolV2(address)
  const info = await publicClient.readContract({
    address: STAKING_FACTORY_V1,
    abi: FACTORY_ABI,
    functionName: 'getPoolInfo',
    args: [address],
  })
  return { ...(info as unknown as Omit<PoolInfo, 'version' | 'claimFeeBps'>), claimFeeBps: BigInt(0), version: 1 }
}

export function nowSec() {
  return Math.floor(Date.now() / 1000)
}

export function poolStatus(p: PoolInfo, now: number): 'upcoming' | 'open' | 'closed' {
  if (now >= Number(p.endTime)) return 'closed'
  if (now < Number(p.startTime)) return 'upcoming'
  return 'open'
}

export function durationDays(p: PoolInfo) {
  return Math.round(Number(p.endTime - p.startTime) / 86400)
}

/** APR is only meaningful when staking and rewards use the same token. */
export function poolApr(p: PoolInfo): number | null {
  if (p.stakeToken.toLowerCase() !== p.rewardToken.toLowerCase()) return null
  const yearly = Number(formatUnits(p.rewardRate * BigInt(31536000), 18 + p.rewardDecimals))
  const staked = Number(formatUnits(p.totalStaked, p.stakeDecimals))
  if (staked <= 0) return null
  return (yearly / staked) * 100
}

export function fmtToken(v: bigint, decimals: number, maxFrac = 2) {
  const n = Number(formatUnits(v, decimals))
  if (n >= 1e9) return (n / 1e9).toLocaleString('en-US', { maximumFractionDigits: 2 }) + 'B'
  if (n >= 1e6) return (n / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 }) + 'M'
  return n.toLocaleString('en-US', { maximumFractionDigits: n < 1 ? 6 : maxFrac })
}

export function fmtDate(sec: bigint | number) {
  return new Date(Number(sec) * 1000).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

export function timeLeft(target: number, now: number) {
  const d = Math.max(0, target - now)
  const days = Math.floor(d / 86400)
  if (days >= 1) return `${days} day${days === 1 ? '' : 's'}`
  const h = Math.floor(d / 3600)
  if (h >= 1) return `${h} hr${h === 1 ? '' : 's'}`
  return `${Math.max(0, Math.floor(d / 60))} min`
}

export function shortAddr(a: string) {
  return `${a.slice(0, 6)}…${a.slice(-4)}`
}

export function errMsg(e: unknown): string {
  const err = e as { shortMessage?: string; message?: string }
  const m = err?.shortMessage || err?.message || 'Transaction failed'
  if (/User rejected|denied/i.test(m)) return 'Transaction rejected in wallet.'
  return m.split('\n')[0].slice(0, 180)
}
