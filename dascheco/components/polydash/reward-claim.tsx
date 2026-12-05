'use client'

import { useEffect, useState } from 'react'
import { formatEther, formatUnits } from 'viem'
import { Bell, CheckCircle2, ExternalLink, Loader2, Search, Wallet, XCircle } from 'lucide-react'
import { EXPLORER } from '../../lib/staking'

type Live = {
  windowStart: string
  windowEnd: string
  totalAmountWei: string
  qualified: number
  claimed: number
}
type Check = {
  live: boolean
  round?: { windowStart: string; windowEnd: string; tokenSymbol: string; tokenDecimals: number }
  allocation?: {
    amountWei: string
    volume: string
    buyVolume: string
    sellVolume: string
    buyCount: number
    sellCount: number
    status: string
    claimTx: string | null
  } | null
}

const fmtDate = (d: string) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const fmtEth = (wei: string) => Number(formatEther(BigInt(wei))).toLocaleString('en-US', { maximumFractionDigits: 6 })
const fmtTok = (v: string, d: number) => Number(formatUnits(BigInt(v), d)).toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 2 })

export default function RewardClaim() {
  const [live, setLive] = useState<Live | null | undefined>(undefined)
  const [wallet, setWallet] = useState('')
  const [checking, setChecking] = useState(false)
  const [check, setCheck] = useState<Check | null>(null)
  const [checkErr, setCheckErr] = useState('')
  const [claiming, setClaiming] = useState(false)
  const [claimErr, setClaimErr] = useState('')
  const [email, setEmail] = useState('')
  const [subState, setSubState] = useState<'idle' | 'busy' | 'done'>('idle')
  const [subErr, setSubErr] = useState('')

  useEffect(() => {
    fetch('/api/rewards/status')
      .then((r) => r.json())
      .then((d) => setLive(d.live ?? null))
      .catch((e) => {
        console.error('Reward status failed:', e)
        setLive(null)
      })
  }, [])

  async function onCheck(e?: React.FormEvent) {
    e?.preventDefault()
    setCheckErr('')
    setClaimErr('')
    setCheck(null)
    setChecking(true)
    try {
      const r = await fetch(`/api/rewards/check?wallet=${encodeURIComponent(wallet.trim())}`)
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || 'Could not check this wallet')
      setCheck(d)
    } catch (err) {
      setCheckErr((err as Error).message)
    } finally {
      setChecking(false)
    }
  }

  async function onClaim() {
    setClaimErr('')
    setClaiming(true)
    try {
      const r = await fetch('/api/rewards/claim', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ wallet: wallet.trim() }),
      })
      const d = await r.json()
      if (!r.ok && !d.claimTx) throw new Error(d.error || 'Claim failed')
      await onCheck()
    } catch (err) {
      setClaimErr((err as Error).message)
    } finally {
      setClaiming(false)
    }
  }

  async function onSubscribe(e: React.FormEvent) {
    e.preventDefault()
    setSubErr('')
    setSubState('busy')
    try {
      const r = await fetch('/api/rewards/subscribe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || 'Could not subscribe')
      setSubState('done')
    } catch (err) {
      setSubErr((err as Error).message)
      setSubState('idle')
    }
  }

  const a = check?.allocation
  const dec = check?.round?.tokenDecimals ?? 18

  return (
    <div className="grid lg:grid-cols-[1.35fr_1fr] gap-4">
      {/* Check & claim */}
      <div className="rounded-2xl border border-white/10 bg-[#111111] p-6 sm:p-8 shadow-[0_20px_60px_-30px_rgba(0,200,83,0.35)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-lg font-semibold">Check &amp; claim</h3>
          {live === undefined ? (
            <span className="h-6 w-28 rounded-full bg-white/5 animate-pulse" />
          ) : live ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-polydash-green/10 px-3 py-1 text-[12px] font-medium text-polydash-green">
              <span className="h-1.5 w-1.5 rounded-full bg-polydash-green animate-pulse" /> Claims open
            </span>
          ) : (
            <span className="rounded-full bg-white/5 px-3 py-1 text-[12px] font-medium text-white/60">No open round</span>
          )}
        </div>

        {live && (
          <div className="mt-5 grid grid-cols-3 gap-2">
            <div className="rounded-xl bg-white/[0.04] p-3">
              <p className="text-[11px] text-white/55">Week</p>
              <p className="mt-0.5 text-[13px] sm:text-[14px] font-semibold">
                {fmtDate(live.windowStart)} – {fmtDate(live.windowEnd)}
              </p>
            </div>
            <div className="rounded-xl bg-white/[0.04] p-3">
              <p className="text-[11px] text-white/55">Reward pool</p>
              <p className="mt-0.5 text-[13px] sm:text-[14px] font-semibold text-polydash-green">{fmtEth(live.totalAmountWei)} ETH</p>
            </div>
            <div className="rounded-xl bg-white/[0.04] p-3">
              <p className="text-[11px] text-white/55">Claimed</p>
              <p className="mt-0.5 text-[13px] sm:text-[14px] font-semibold">
                {live.claimed}/{live.qualified}
              </p>
            </div>
          </div>
        )}
        {live === null && (
          <p className="mt-4 text-sm text-white/60">
            Rewards are calculated every Saturday. Turn on email alerts and we’ll let you know the moment the next round is ready.
          </p>
        )}

        <form onSubmit={onCheck} className="mt-5 flex flex-col sm:flex-row gap-2">
          <div className="flex-1 flex items-center gap-2 rounded-full border border-white/10 bg-[#111111] px-4 focus-within:border-polydash-green">
            <Wallet className="h-4 w-4 text-white/45 shrink-0" />
            <input
              value={wallet}
              onChange={(e) => setWallet(e.target.value)}
              placeholder="Your wallet address (0x…)"
              spellCheck={false}
              className="w-full bg-transparent py-2.5 text-[13px] font-mono outline-none placeholder:font-sans placeholder:text-white/35"
            />
          </div>
          <button
            type="submit"
            disabled={checking || !wallet.trim()}
            className="inline-flex items-center justify-center gap-1.5 rounded-full bg-polydash-green px-5 py-2.5 text-[13px] font-medium text-black hover:bg-polydash-green-light disabled:opacity-40"
          >
            {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            Check eligibility
          </button>
        </form>
        {checkErr && <p className="mt-3 text-[13px] text-red-400">{checkErr}</p>}

        {check && !check.live && (
          <p className="mt-5 rounded-xl bg-white/[0.03] p-4 text-[13px] text-white/70">There is no open reward round right now. Check back after Saturday’s distribution.</p>
        )}

        {check?.live && !a && (
          <div className="mt-5 flex gap-3 rounded-xl bg-white/[0.03] p-4">
            <XCircle className="h-5 w-5 shrink-0 text-white/40" />
            <div className="text-[13px]">
              <p className="font-semibold">No reward for this wallet this week</p>
              <p className="mt-0.5 text-white/60">To qualify, a wallet must both buy and sell $POLYDASH during the weekly window.</p>
            </div>
          </div>
        )}

        {a && (
          <div className="mt-5 rounded-xl border border-polydash-green/30 bg-polydash-green/[0.06] p-5">
            <p className="text-[12px] text-white/60">Your reward</p>
            <p className="mt-1 text-3xl font-semibold tracking-tight">
              {fmtEth(a.amountWei)} <span className="text-base font-medium text-white/60">ETH</span>
            </p>
            <div className="mt-4 grid grid-cols-3 gap-2 text-[12px]">
              <div>
                <p className="text-white/55">Bought</p>
                <p className="font-semibold">{fmtTok(a.buyVolume, dec)} · {a.buyCount}x</p>
              </div>
              <div>
                <p className="text-white/55">Sold</p>
                <p className="font-semibold">{fmtTok(a.sellVolume, dec)} · {a.sellCount}x</p>
              </div>
              <div>
                <p className="text-white/55">Volume power</p>
                <p className="font-semibold">{fmtTok(a.volume, dec)}</p>
              </div>
            </div>
            {a.status === 'claimed' ? (
              <div className="mt-5 flex flex-wrap items-center gap-2 text-[13px]">
                <CheckCircle2 className="h-5 w-5 text-polydash-green" />
                <span className="font-semibold">Claimed</span>
                {a.claimTx && (
                  <a href={`${EXPLORER}/tx/${a.claimTx}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-polydash-green hover:underline">
                    View transaction <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            ) : (
              <button
                onClick={onClaim}
                disabled={claiming || a.status === 'processing'}
                className="mt-5 w-full inline-flex items-center justify-center gap-2 rounded-full bg-polydash-green px-5 py-3 text-[14px] font-semibold text-black hover:bg-polydash-green-light disabled:opacity-50"
              >
                {claiming || a.status === 'processing' ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {claiming || a.status === 'processing' ? 'Sending your reward…' : `Claim ${fmtEth(a.amountWei)} ETH`}
              </button>
            )}
            {claimErr && <p className="mt-3 text-[13px] text-red-400">{claimErr}</p>}
            <p className="mt-3 text-[11px] text-white/50">Paid in ETH on Robinhood Chain directly to this wallet. Unclaimed rewards expire when the next round is published.</p>
          </div>
        )}
      </div>

      {/* Email alerts */}
      <div className="rounded-2xl bg-polydash-ink p-6 sm:p-8 text-white flex flex-col">
        <span className="flex h-10 w-10 items-center justify-center rounded-full bg-polydash-green/15">
          <Bell className="h-5 w-5 text-polydash-green" />
        </span>
        <h3 className="mt-5 text-lg font-semibold">Get notified when rewards are ready</h3>
        <p className="mt-2 text-sm text-white/55 leading-relaxed">
          We’ll email you every week the moment rewards are ready to claim — so you never miss a round.
        </p>
        {subState === 'done' ? (
          <p className="mt-6 flex items-center gap-2 text-sm text-polydash-green">
            <CheckCircle2 className="h-4 w-4" /> You’re on the list.
          </p>
        ) : (
          <form onSubmit={onSubscribe} className="mt-6 flex flex-col gap-2">
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@email.com"
              className="rounded-full border border-white/15 bg-white/5 px-4 py-2.5 text-[13px] outline-none placeholder:text-white/35 focus:border-polydash-green"
            />
            <button
              type="submit"
              disabled={subState === 'busy'}
              className="inline-flex items-center justify-center gap-1.5 rounded-full bg-polydash-green px-5 py-2.5 text-[13px] font-medium text-black hover:bg-polydash-green-light disabled:opacity-50"
            >
              {subState === 'busy' && <Loader2 className="h-4 w-4 animate-spin" />}
              Notify me
            </button>
            {subErr && <p className="text-[13px] text-red-400">{subErr}</p>}
          </form>
        )}
        <p className="mt-auto pt-6 text-[11px] text-white/35">Only used for reward alerts.</p>
      </div>
    </div>
  )
}
