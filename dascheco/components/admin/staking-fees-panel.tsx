'use client'

import { useCallback, useEffect, useState } from 'react'
import { formatUnits } from 'viem'
import { Coins, ExternalLink, Loader2, RefreshCw } from 'lucide-react'
import { EXPLORER } from '../../lib/staking'

type PoolFee = { pool: string; name: string; rewardToken: string; rewardSymbol: string; rewardDecimals: number; feesWei: string }
type Result = { pool: string; name: string; ok: boolean; tx?: string; error?: string }

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`
const amt = (v: string, d: number) => Number(formatUnits(BigInt(v), d)).toLocaleString('en-US', { maximumFractionDigits: 4 })
const btn = 'inline-flex items-center justify-center gap-1.5 rounded-full px-4 py-2 text-[13px] font-medium disabled:opacity-40 transition-colors'

export default function StakingFeesPanel() {
  const [pools, setPools] = useState<PoolFee[] | null>(null)
  const [recipient, setRecipient] = useState('')
  const [walletConnected, setWalletConnected] = useState(false)
  const [loading, setLoading] = useState(false)
  const [collecting, setCollecting] = useState(false)
  const [error, setError] = useState('')
  const [results, setResults] = useState<Result[] | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const r = await fetch('/api/admin/staking-fees')
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || 'Failed to load')
      setPools(d.pools)
      setRecipient(d.feeRecipient)
      setWalletConnected(d.walletConnected)
    } catch (e) {
      console.error('Staking fees load failed:', e)
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const pending = (pools ?? []).filter((p) => BigInt(p.feesWei) > 0n)
  const totals = new Map<string, { symbol: string; decimals: number; wei: bigint }>()
  for (const p of pending) {
    const t = totals.get(p.rewardToken) ?? { symbol: p.rewardSymbol, decimals: p.rewardDecimals, wei: 0n }
    t.wei += BigInt(p.feesWei)
    totals.set(p.rewardToken, t)
  }

  async function collectAll() {
    if (!confirm(`Collect platform fees from ${pending.length} pool${pending.length === 1 ? '' : 's'}? The reward wallet pays gas; fees go to ${short(recipient)}.`)) return
    setCollecting(true)
    setError('')
    setResults(null)
    try {
      const r = await fetch('/api/admin/staking-fees', { method: 'POST' })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || 'Collect failed')
      setResults(d.results)
      await load()
    } catch (e) {
      console.error('Collect failed:', e)
      setError((e as Error).message)
    } finally {
      setCollecting(false)
    }
  }

  return (
    <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 mt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">Staking platform fees</h2>
          <p className="text-[13px] text-white/60">
            Polydash&apos;s 30% share of claim fees, waiting in each V2 pool.
            {recipient && (
              <>
                {' '}Paid to{' '}
                <a href={`${EXPLORER}/address/${recipient}`} target="_blank" rel="noopener noreferrer" className="font-mono hover:underline">{short(recipient)}</a>.
              </>
            )}
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={load} disabled={loading || collecting} className={`${btn} border border-white/10 bg-[#111111] hover:bg-white/[0.03]`}>
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <button onClick={collectAll} disabled={collecting || loading || !pending.length || !walletConnected} className={`${btn} bg-polydash-green text-black hover:bg-polydash-green-light`}>
            {collecting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Coins className="h-4 w-4" />}
            {collecting ? 'Collecting…' : `Collect all${pending.length ? ` (${pending.length})` : ''}`}
          </button>
        </div>
      </div>

      {!walletConnected && pools && <p className="mt-4 rounded-xl bg-amber-500/10 px-4 py-3 text-[13px] text-amber-300">Connect the reward wallet above first — it pays the gas for collecting.</p>}
      {error && <p className="mt-4 rounded-xl bg-red-500/10 px-4 py-3 text-[13px] text-red-400">{error}</p>}

      {totals.size > 0 && (
        <div className="mt-4 flex flex-wrap gap-2">
          {Array.from(totals.values()).map((t) => (
            <div key={t.symbol} className="rounded-xl bg-white/[0.04] px-4 py-3">
              <p className="text-[11px] text-white/55">Waiting</p>
              <p className="text-[15px] font-semibold">{amt(t.wei.toString(), t.decimals)} {t.symbol}</p>
            </div>
          ))}
        </div>
      )}

      {results && (
        <div className="mt-4 space-y-1.5 text-[13px]">
          {results.map((r) => (
            <p key={r.pool} className={r.ok ? 'text-polydash-green' : 'text-red-400'}>
              {r.ok ? '✓' : '✕'} {r.name || short(r.pool)}{' '}
              {r.tx ? (
                <a href={`${EXPLORER}/tx/${r.tx}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:underline">tx <ExternalLink className="h-3 w-3" /></a>
              ) : null}
              {r.error ? ` — ${r.error}` : ''}
            </p>
          ))}
        </div>
      )}

      <div className="mt-5 overflow-x-auto rounded-xl border border-white/[0.06]">
        <table className="w-full min-w-[520px] text-[12px]">
          <thead className="bg-white/[0.04] text-left text-white/60">
            <tr>
              <th className="px-3 py-2 font-medium">Pool</th>
              <th className="px-3 py-2 font-medium">Address</th>
              <th className="px-3 py-2 font-medium text-right">Platform fees waiting</th>
            </tr>
          </thead>
          <tbody>
            {(pools ?? []).map((p) => (
              <tr key={p.pool} className="border-t border-white/[0.05]">
                <td className="px-3 py-2">{p.name}</td>
                <td className="px-3 py-2 font-mono">
                  <a href={`${EXPLORER}/address/${p.pool}`} target="_blank" rel="noopener noreferrer" className="hover:underline">{short(p.pool)}</a>
                </td>
                <td className={`px-3 py-2 text-right ${BigInt(p.feesWei) > 0n ? 'font-semibold' : 'text-white/50'}`}>{amt(p.feesWei, p.rewardDecimals)} {p.rewardSymbol}</td>
              </tr>
            ))}
            {pools && !pools.length && (
              <tr><td colSpan={3} className="px-3 py-8 text-center text-white/50">No V2 pools yet.</td></tr>
            )}
            {!pools && (
              <tr><td colSpan={3} className="px-3 py-8 text-center text-white/50">{loading ? 'Loading pools…' : 'Not loaded'}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
