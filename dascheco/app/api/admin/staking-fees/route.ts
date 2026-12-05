import { NextResponse } from 'next/server'
import type { Abi } from 'viem'
import { prisma } from '../../../../lib/db'
import { rewardsClient } from '../../../../lib/rewards/chain'
import { sendContractCall } from '../../../../lib/rewards/payout'
import { isAdmin } from '../../../../lib/rewards/secure'
import { STAKING_FACTORY_V2 } from '../../../../lib/staking'
import { ERC20_ABI } from '../../../../lib/staking-abi'
import { FACTORY_V2_ABI, POOL_V2_ABI } from '../../../../lib/staking-abi-v2'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

type Addr = `0x${string}`

async function loadPools() {
  const n = await rewardsClient.readContract({ address: STAKING_FACTORY_V2, abi: FACTORY_V2_ABI, functionName: 'poolsLength' })
  const addrs: Addr[] = []
  for (let off = 0n; off < n; off += 50n) {
    const list = await rewardsClient.readContract({ address: STAKING_FACTORY_V2, abi: FACTORY_V2_ABI, functionName: 'getPoolAddresses', args: [off, 50n] })
    addrs.push(...(list as Addr[]))
  }
  const meta = new Map<string, Promise<{ symbol: string; decimals: number }>>()
  const tokenMeta = (t: Addr) => {
    const k = t.toLowerCase()
    if (!meta.has(k)) {
      meta.set(
        k,
        Promise.all([
          rewardsClient.readContract({ address: t, abi: ERC20_ABI, functionName: 'symbol' }).catch(() => '???'),
          rewardsClient.readContract({ address: t, abi: ERC20_ABI, functionName: 'decimals' }).catch(() => 18),
        ]).then(([symbol, decimals]) => ({ symbol: String(symbol), decimals: Number(decimals) })),
      )
    }
    return meta.get(k)!
  }
  return Promise.all(
    addrs.map(async (pool) => {
      const [info, fees] = await Promise.all([
        rewardsClient.readContract({ address: STAKING_FACTORY_V2, abi: FACTORY_V2_ABI, functionName: 'getPoolInfo', args: [pool] }),
        rewardsClient.readContract({ address: pool, abi: POOL_V2_ABI, functionName: 'platformFeesAccrued' }) as Promise<bigint>,
      ])
      const m = await tokenMeta(info.rewardToken as Addr)
      return { pool, name: String(info.name), rewardToken: info.rewardToken as Addr, rewardSymbol: m.symbol, rewardDecimals: m.decimals, feesWei: fees.toString() }
    }),
  )
}

export async function GET() {
  if (!isAdmin()) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const [pools, feeRecipient, cfg] = await Promise.all([
      loadPools(),
      rewardsClient.readContract({ address: STAKING_FACTORY_V2, abi: FACTORY_V2_ABI, functionName: 'feeRecipient' }),
      prisma.rewardConfig.findUnique({ where: { id: 'singleton' } }),
    ])
    return NextResponse.json({ pools, feeRecipient, walletConnected: !!cfg?.encryptedKey })
  } catch (e) {
    console.error('Staking fee lookup failed:', e)
    return NextResponse.json({ error: 'Could not read staking pools from Robinhood Chain. Try again.' }, { status: 502 })
  }
}

export async function POST() {
  if (!isAdmin()) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const cfg = await prisma.rewardConfig.findUnique({ where: { id: 'singleton' } })
  if (!cfg?.encryptedKey || !cfg.payoutAddress) {
    return NextResponse.json({ error: 'Connect the reward wallet first — it pays the gas for collecting.' }, { status: 400 })
  }
  const pools = (await loadPools()).filter((p) => BigInt(p.feesWei) > 0n)
  if (!pools.length) return NextResponse.json({ error: 'No platform fees waiting in any pool.' }, { status: 400 })

  const results: { pool: Addr; name: string; ok: boolean; tx?: string; error?: string }[] = []
  for (const p of pools) {
    try {
      await rewardsClient.simulateContract({ address: p.pool, abi: POOL_V2_ABI, functionName: 'collectPlatformFees', account: cfg.payoutAddress as Addr })
      const tx = await sendContractCall(p.pool, POOL_V2_ABI as unknown as Abi, 'collectPlatformFees')
      const rc = await rewardsClient.waitForTransactionReceipt({ hash: tx, timeout: 90_000 })
      results.push({ pool: p.pool, name: p.name, ok: rc.status === 'success', tx, error: rc.status === 'success' ? undefined : 'Transaction reverted' })
    } catch (e) {
      const err = e as { shortMessage?: string; message?: string }
      console.error(`collectPlatformFees failed for ${p.pool}:`, e)
      results.push({ pool: p.pool, name: p.name, ok: false, error: (err.shortMessage || err.message || 'Failed').split('\n')[0].slice(0, 160) })
    }
  }
  return NextResponse.json({ results })
}
