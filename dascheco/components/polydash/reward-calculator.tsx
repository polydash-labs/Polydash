'use client'

import { useState } from 'react'

const REWARD_SHARE = 0.2

function toNum(v: string) {
  const n = parseFloat(v.replace(/,/g, ''))
  return Number.isFinite(n) && n > 0 ? n : 0
}

function usd(n: number) {
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 })
}

function Field({
  label,
  value,
  onChange,
  suffix,
  prefix,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  suffix?: string
  prefix?: string
}) {
  return (
    <label className="block">
      <span className="text-[12px] font-medium text-white/70">{label}</span>
      <div className="mt-1.5 flex items-center rounded-lg border border-white/10 bg-[#111111] px-3 focus-within:border-polydash-green transition-colors">
        {prefix && <span className="text-sm text-white/50 mr-1">{prefix}</span>}
        <input
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-full bg-transparent py-2.5 text-sm text-white outline-none"
        />
        {suffix && <span className="text-sm text-white/50 ml-1">{suffix}</span>}
      </div>
    </label>
  )
}

export default function RewardCalculator() {
  const [tokenVolume, setTokenVolume] = useState('4000')
  const [feeRate, setFeeRate] = useState('2')
  const [yourVolume, setYourVolume] = useState('400')

  const total = toNum(tokenVolume)
  const fees = total * (toNum(feeRate) / 100)
  const pool = fees * REWARD_SHARE
  const mine = Math.min(toNum(yourVolume), total)
  const share = total > 0 ? mine / total : 0
  const reward = share * pool

  return (
    <div className="rounded-2xl border border-white/10 bg-[#111111] p-6 sm:p-8 shadow-[0_20px_60px_-30px_rgba(0,0,0,0.15)]">
      <div className="grid sm:grid-cols-3 gap-4">
        <Field label="Token weekly volume" prefix="$" value={tokenVolume} onChange={setTokenVolume} />
        <Field label="Trading fee" suffix="%" value={feeRate} onChange={setFeeRate} />
        <Field label="Your weekly volume" prefix="$" value={yourVolume} onChange={setYourVolume} />
      </div>

      <div className="mt-6 grid grid-cols-3 gap-3 text-center">
        <div className="rounded-lg bg-white/[0.03] p-3">
          <p className="text-[11px] uppercase tracking-wider text-white/50">Weekly fees</p>
          <p className="mt-1 text-base font-semibold">{usd(fees)}</p>
        </div>
        <div className="rounded-lg bg-white/[0.03] p-3">
          <p className="text-[11px] uppercase tracking-wider text-white/50">Reward pool</p>
          <p className="mt-1 text-base font-semibold">{usd(pool)}</p>
        </div>
        <div className="rounded-lg bg-white/[0.03] p-3">
          <p className="text-[11px] uppercase tracking-wider text-white/50">Your share</p>
          <p className="mt-1 text-base font-semibold">{(share * 100).toFixed(2)}%</p>
        </div>
      </div>

      <div className="mt-4 rounded-xl bg-polydash-ink p-5 flex items-center justify-between">
        <span className="text-sm text-white/60">Estimated weekly reward</span>
        <span className="text-2xl font-semibold text-polydash-green">{usd(reward)}</span>
      </div>
      <p className="mt-3 text-[12px] text-white/50">
        Illustrative estimate only. Actual rewards depend on each token&apos;s real fees and total eligible
        trading volume for the week.
      </p>
    </div>
  )
}
