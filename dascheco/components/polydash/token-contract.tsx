'use client'

import { useState } from 'react'
import { Check, Copy, ExternalLink } from 'lucide-react'
import { POLYDASH_TOKEN } from '../../lib/site-data'

export default function TokenContract({ className = '' }: { className?: string }) {
  const [copied, setCopied] = useState(false)
  const t = POLYDASH_TOKEN

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(t.address)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch (err) {
      console.error('Copy failed:', err)
    }
  }

  return (
    <div className={`rounded-2xl border border-white/10 bg-[#111111] p-5 sm:p-6 ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-polydash-green">
            {t.symbol} contract
          </p>
          <p className="mt-1 text-sm text-white/60">{t.chain} · Chain ID {t.chainId}</p>
        </div>
        <div className="text-right">
          <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-white/50">Total supply</p>
          <p className="mt-1 text-sm font-semibold">{t.supply}</p>
        </div>
      </div>

      <div className="mt-4 flex items-center gap-2 rounded-xl bg-white/[0.03] p-2 pl-3">
        <code className="flex-1 min-w-0 truncate font-mono text-[12px] sm:text-[13px] text-white/85">{t.address}</code>
        <button
          type="button"
          onClick={copy}
          aria-label="Copy contract address"
          className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-polydash-green text-black text-[12px] font-medium px-3 py-1.5 hover:bg-polydash-green-light transition-colors"
        >
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>

      <div className="mt-3 flex flex-wrap gap-4 text-[13px] font-medium">
        <a href={t.explorerUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-white/70 hover:text-polydash-green transition-colors">
          View on explorer <ExternalLink className="h-3.5 w-3.5" />
        </a>
        <a href={t.chartUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-white/70 hover:text-polydash-green transition-colors">
          Chart <ExternalLink className="h-3.5 w-3.5" />
        </a>
      </div>
    </div>
  )
}
