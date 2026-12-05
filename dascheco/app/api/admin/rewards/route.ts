import { NextResponse } from 'next/server'
import { formatEther, parseEther } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { prisma } from '../../../../lib/db'
import { isAddr } from '../../../../lib/rewards/chain'
import { normalizeKey, payoutBalance } from '../../../../lib/rewards/payout'
import { notifySubscribers } from '../../../../lib/rewards/notify'
import { scanVolume, splitByVolume } from '../../../../lib/rewards/scanner'
import { encryptSecret, isAdmin } from '../../../../lib/rewards/secure'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const unauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status })

function parseList(v: unknown): string[] | null {
  const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,]+/) : []
  const clean = arr.map((s) => String(s).trim()).filter(Boolean)
  if (clean.some((a) => !isAddr(a))) return null
  return Array.from(new Set(clean.map((a) => a.toLowerCase())))
}

async function getConfig() {
  return (
    (await prisma.rewardConfig.findUnique({ where: { id: 'singleton' } })) ??
    (await prisma.rewardConfig.create({ data: { id: 'singleton', poolAddresses: [], excludeAddresses: [] } }))
  )
}

function serializeRound(r: Awaited<ReturnType<typeof loadRoundSorted>>) {
  if (!r) return null
  const { allocations, ...rest } = r
  const claimed = allocations.filter((a) => a.status === 'claimed')
  return {
    ...rest,
    qualified: allocations.length,
    claimedCount: claimed.length,
    claimedWei: claimed.reduce((s, a) => s + BigInt(a.amountWei), 0n).toString(),
    allocations: allocations.map((a) => ({ ...a })),
  }
}

async function loadRoundSorted(id: string) {
  const r = await prisma.rewardRound.findUnique({ where: { id }, include: { allocations: true } })
  if (!r) return null
  r.allocations.sort((a, b) => (BigInt(b.volume) > BigInt(a.volume) ? 1 : BigInt(b.volume) < BigInt(a.volume) ? -1 : 0))
  return r
}

export async function GET() {
  if (!isAdmin()) return unauthorized()
  const cfg = await getConfig()
  let balanceWei: string | null = null
  if (cfg.payoutAddress) {
    try {
      balanceWei = (await payoutBalance(cfg.payoutAddress)).toString()
    } catch (e) {
      console.error('Balance lookup failed:', e)
    }
  }
  const rounds = await prisma.rewardRound.findMany({ orderBy: { createdAt: 'desc' }, take: 20 })
  const current = rounds.find((r) => r.status === 'draft') ?? rounds.find((r) => r.status === 'live') ?? null
  const subscribers = await prisma.rewardSubscriber.count()
  return NextResponse.json({
    config: {
      tokenAddress: cfg.tokenAddress,
      poolAddresses: cfg.poolAddresses,
      excludeAddresses: cfg.excludeAddresses,
      payoutAddress: cfg.payoutAddress,
      walletConnected: !!cfg.encryptedKey,
      balanceWei,
    },
    subscribers,
    rounds: rounds.map(({ marketAddresses, ...r }) => ({ ...r, markets: marketAddresses.length })),
    current: current ? serializeRound(await loadRoundSorted(current.id)) : null,
  })
}

export async function POST(req: Request) {
  if (!isAdmin()) return unauthorized()
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const action = body.action

  if (action === 'saveConfig') {
    const token = String(body.tokenAddress || '').trim()
    if (!isAddr(token)) return bad('Enter a valid token contract address')
    const pools = parseList(body.poolAddresses)
    const exclude = parseList(body.excludeAddresses)
    if (!pools || !exclude) return bad('One of the addresses in the lists is not valid')
    await getConfig()
    await prisma.rewardConfig.update({
      where: { id: 'singleton' },
      data: { tokenAddress: token.toLowerCase(), poolAddresses: pools, excludeAddresses: exclude },
    })
    return NextResponse.json({ ok: true })
  }

  if (action === 'connectWallet') {
    let key: `0x${string}`
    try {
      key = normalizeKey(String(body.privateKey || ''))
    } catch (e) {
      return bad((e as Error).message)
    }
    const account = privateKeyToAccount(key)
    await getConfig()
    await prisma.rewardConfig.update({
      where: { id: 'singleton' },
      data: { encryptedKey: encryptSecret(key), payoutAddress: account.address },
    })
    return NextResponse.json({ ok: true, address: account.address })
  }

  if (action === 'disconnectWallet') {
    await prisma.rewardConfig.update({ where: { id: 'singleton' }, data: { encryptedKey: null, payoutAddress: null } })
    return NextResponse.json({ ok: true })
  }

  if (action === 'scan') {
    const cfg = await getConfig()
    if (!cfg.tokenAddress) return bad('Save the token contract address first')
    let res
    try {
      res = await scanVolume({ token: cfg.tokenAddress, pools: cfg.poolAddresses, exclude: [...cfg.excludeAddresses, ...(cfg.payoutAddress ? [cfg.payoutAddress] : [])] })
    } catch (e) {
      console.error('Scan failed:', e)
      return bad(`Scan failed: ${(e as Error).message}`, 502)
    }
    const qualified = res.traders.filter((t) => t.buy > 0n && t.sell > 0n)
    const totalVolume = qualified.reduce((s, t) => s + t.buy + t.sell, 0n)
    // replace any previous unpublished draft
    await prisma.rewardRound.deleteMany({ where: { status: 'draft' } })
    const round = await prisma.rewardRound.create({
      data: {
        tokenAddress: cfg.tokenAddress,
        windowStart: res.windowStart,
        windowEnd: res.windowEnd,
        fromBlock: res.fromBlock,
        toBlock: res.toBlock,
        tokenDecimals: res.decimals,
        tokenSymbol: res.symbol,
        totalVolume: totalVolume.toString(),
        marketAddresses: res.markets,
        allocations: {
          create: qualified.map((t) => ({
            wallet: t.wallet,
            buyVolume: t.buy.toString(),
            sellVolume: t.sell.toString(),
            volume: (t.buy + t.sell).toString(),
            buyCount: t.buyCount,
            sellCount: t.sellCount,
          })),
        },
      },
    })
    return NextResponse.json({
      ok: true,
      roundId: round.id,
      transfers: res.transfers,
      traders: res.traders.length,
      qualified: qualified.length,
      buyOnly: res.traders.filter((t) => t.sell === 0n).length,
      sellOnly: res.traders.filter((t) => t.buy === 0n).length,
    })
  }

  if (action === 'publish') {
    const id = String(body.roundId || '')
    let total: bigint
    try {
      total = parseEther(String(body.amountEth || '').trim() as `${number}`)
    } catch {
      return bad('Enter a valid ETH amount')
    }
    if (total <= 0n) return bad('Amount must be greater than 0')
    const round = await loadRoundSorted(id)
    if (!round || round.status !== 'draft') return bad('Draft round not found — run a new scan')
    if (!round.allocations.length) return bad('No qualifying wallets in this round')
    const cfg = await getConfig()
    if (!cfg.encryptedKey || !cfg.payoutAddress) return bad('Connect the reward wallet before publishing')
    const bal = await payoutBalance(cfg.payoutAddress)
    if (bal < total) return bad(`Reward wallet only holds ${formatEther(bal)} ETH. Top it up or lower the amount (leave a little extra for gas).`)
    const shares = splitByVolume(total, round.allocations.map((a) => ({ id: a.id, volume: BigInt(a.volume) })))
    const now = new Date()
    await prisma.$transaction([
      // previous live rounds expire — unclaimed rewards stay with the team
      prisma.rewardRound.updateMany({ where: { status: 'live' }, data: { status: 'closed', closedAt: now } }),
      ...shares.map((s) => prisma.rewardAllocation.update({ where: { id: s.id }, data: { amountWei: s.amount.toString() } })),
      prisma.rewardRound.update({ where: { id }, data: { status: 'live', publishedAt: now, totalAmountWei: total.toString() } }),
    ])
    const origin = req.headers.get('origin') || process.env.NEXTAUTH_URL || 'https://dasheco.xyz'
    const mail = await notifySubscribers({ totalAmountWei: total.toString(), windowStart: round.windowStart, windowEnd: round.windowEnd }, origin)
    return NextResponse.json({ ok: true, emailed: mail.sent, emailFailed: mail.failed })
  }

  if (action === 'close') {
    const id = String(body.roundId || '')
    await prisma.rewardRound.updateMany({ where: { id, status: 'live' }, data: { status: 'closed', closedAt: new Date() } })
    return NextResponse.json({ ok: true })
  }

  if (action === 'discard') {
    await prisma.rewardRound.deleteMany({ where: { id: String(body.roundId || ''), status: 'draft' } })
    return NextResponse.json({ ok: true })
  }

  return bad('Unknown action')
}
