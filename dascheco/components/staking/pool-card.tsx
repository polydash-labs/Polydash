'use client'

import Link from 'next/link'
import { ArrowRight, Users, Timer, CalendarDays, BadgeCheck } from 'lucide-react'
import {
  type PoolInfo,
  durationDays,
  fmtDate,
  fmtToken,
  poolApr,
  poolStatus,
  timeLeft,
} from '../../lib/staking'
import TokenAvatar from './token-avatar'

const STATUS_STYLE = {
  open: 'bg-polydash-green/10 text-polydash-green',
  upcoming: 'bg-amber-500/10 text-amber-300',
  closed: 'bg-white/[0.05] text-white/60',
}
const STATUS_LABEL = { open: 'Open', upcoming: 'Upcoming', closed: 'Closed' }

export default function PoolCard({ p, now, primary }: { p: PoolInfo; now: number; primary?: boolean }) {
  const status = poolStatus(p, now)
  const apr = poolApr(p)
  const capped = p.maxTotalStake > BigInt(0)
  const start = Number(p.startTime)
  const end = Number(p.endTime)
  const pct = capped
    ? Math.min(100, Number((p.totalStaked * BigInt(10000)) / p.maxTotalStake) / 100)
    : Math.min(100, Math.max(0, ((now - start) / (end - start)) * 100))

  return (
    <div className="min-w-0 overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111111] p-4 sm:p-6 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
      <div className="flex items-start gap-3 sm:gap-4">
        <TokenAvatar symbol={p.stakeSymbol} />
        <div className="min-w-0 flex-1">
          <h3 className="flex min-w-0 items-center gap-1.5 text-[17px] font-semibold">
            <span className="truncate">{p.name}</span>
            {p.verified && <BadgeCheck className="h-4 w-4 shrink-0 text-polydash-green" aria-label="Verified" />}
            {p.version === 1 && <span className="shrink-0 rounded-full bg-white/[0.05] px-2 py-0.5 text-[10px] font-semibold text-white/60">Legacy</span>}
          </h3>
          <p className="text-[13px] text-white/60 truncate">{p.description || `Stake ${p.stakeSymbol}, earn ${p.rewardSymbol}`}</p>
        </div>
        <span className={`shrink-0 rounded-full px-3 py-1 text-[12px] font-semibold ${STATUS_STYLE[status]}`}>
          {STATUS_LABEL[status]}
        </span>
      </div>

      <div className="mt-4 border-t border-white/[0.06] pt-4 grid grid-cols-3 gap-3 [&>div]:min-w-0">
        <div>
          <p className="text-[12px] text-white/60">Total Staked</p>
          <p className="text-[16px] font-semibold truncate">{fmtToken(p.totalStaked, p.stakeDecimals)}</p>
          <p className="text-[11px] text-white/60 truncate">{p.stakeSymbol}</p>
        </div>
        <div>
          <p className="text-[12px] text-white/60">Reward</p>
          <p className="text-[16px] font-semibold truncate">{fmtToken(p.totalRewards, p.rewardDecimals)}</p>
          <p className="text-[11px] text-white/60 truncate">{p.rewardSymbol}</p>
        </div>
        <div>
          <p className="text-[12px] text-white/60">Duration</p>
          <p className="text-[16px] font-semibold">{durationDays(p)} Days</p>
        </div>
      </div>

      <div className="mt-4 rounded-xl bg-white/[0.04] p-4 grid grid-cols-2 divide-x divide-white/[0.06] [&>div]:min-w-0">
        <div className="pr-3 sm:pr-4">
          <p className="text-[12px] text-white/60">APY</p>
          <p className="mt-1 truncate text-xl sm:text-2xl font-bold text-polydash-green">
            {apr === null ? (p.totalStaked === BigInt(0) && p.stakeToken.toLowerCase() === p.rewardToken.toLowerCase() ? 'New' : '—') : `${apr >= 10000 ? apr.toExponential(1) : apr.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`}
          </p>
        </div>
        <div className="pl-3 sm:pl-4">
          <p className="text-[12px] text-white/60">{status === 'upcoming' ? 'Starts In' : status === 'closed' ? 'Ended' : 'Ends In'}</p>
          <p className="mt-1 flex items-center gap-1.5 text-[13px] font-semibold">
            <Timer className="h-3.5 w-3.5" />
            {status === 'closed' ? 'Finished' : timeLeft(status === 'upcoming' ? start : end, now)}
          </p>
          <p className="mt-0.5 flex items-center gap-1.5 text-[12px] text-white/60">
            <CalendarDays className="h-3.5 w-3.5" />
            {fmtDate(status === 'upcoming' ? p.startTime : p.endTime)}
          </p>
        </div>
      </div>

      <div className="mt-4">
        <div className="flex items-center gap-3">
          <div className="h-2 flex-1 rounded-full bg-white/[0.06] overflow-hidden">
            <div className="h-full rounded-full bg-polydash-green" style={{ width: `${pct}%` }} />
          </div>
          <span className="text-[12px] font-semibold">{Math.round(pct)}%</span>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[12px] text-white/60">
          <span className="min-w-0 truncate">
            {capped
              ? `${fmtToken(p.totalStaked, p.stakeDecimals)} / ${fmtToken(p.maxTotalStake, p.stakeDecimals)} ${p.stakeSymbol}`
              : 'Time elapsed'}
          </span>
          <span className="flex items-center gap-1 whitespace-nowrap">
            <Users className="h-3.5 w-3.5" />
            {p.stakerCount.toString()} stakers
            <span className="ml-1.5">· {p.version === 2 ? `${Number(p.claimFeeBps) / 100}% claim fee` : `${Number(p.unstakeFeeBps) / 100}% unstake fee`}</span>
          </span>
        </div>
      </div>

      <Link
        href={`/staking/${p.pool}`}
        className={`mt-4 flex items-center justify-center gap-1.5 rounded-xl py-3 text-[14px] font-semibold transition-colors ${
          primary
            ? 'bg-polydash-green text-black hover:bg-polydash-green-light'
            : 'border border-polydash-green text-polydash-green hover:bg-polydash-green/5'
        }`}
      >
        {status === 'closed' ? 'View Pool' : 'Stake Now'}
        <ArrowRight className="h-4 w-4" />
      </Link>
    </div>
  )
}
