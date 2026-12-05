'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ShieldCheck } from 'lucide-react'
import { PRODUCT_TERMS, type TermsKey } from '../../lib/product-terms'

export default function TermsGate({ product, theme = 'dark' }: { product: TermsKey; theme?: 'dark' | 'light' }) {
  const terms = PRODUCT_TERMS[product]
  const storageKey = `polydash-terms:${product}:v${terms.version}`
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [checked, setChecked] = useState(false)
  const [scrolledEnd, setScrolledEnd] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    try {
      if (localStorage.getItem(storageKey) !== 'accepted') setOpen(true)
    } catch {
      setOpen(true)
    }
  }, [storageKey])

  useEffect(() => {
    if (!open) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const el = bodyRef.current
    if (el && el.scrollHeight <= el.clientHeight + 8) setScrolledEnd(true)
    return () => {
      document.body.style.overflow = prev
    }
  }, [open])

  if (!open) return null

  const dark = theme === 'dark'

  const accept = () => {
    try {
      localStorage.setItem(storageKey, 'accepted')
    } catch (e) {
      console.error('Could not save terms acceptance', e)
    }
    setOpen(false)
  }

  const onScroll = () => {
    const el = bodyRef.current
    if (el && el.scrollTop + el.clientHeight >= el.scrollHeight - 24) setScrolledEnd(true)
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="terms-title"
      className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-0 sm:p-6"
    >
      <div
        className={`flex w-full max-w-2xl max-h-[92vh] sm:max-h-[85vh] flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl shadow-2xl ${
          dark ? 'bg-[#0f0f0f] text-white border border-white/10' : 'bg-white text-black'
        }`}
      >
        <div className={`flex items-start gap-3 px-5 sm:px-7 pt-6 pb-4 border-b ${dark ? 'border-white/10' : 'border-black/10'}`}>
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-polydash-green/15">
            <ShieldCheck className="h-5 w-5 text-polydash-green" />
          </span>
          <div>
            <h2 id="terms-title" className="text-lg font-semibold leading-tight">
              {terms.title}
            </h2>
            <p className={`mt-1 text-xs ${dark ? 'text-white/40' : 'text-black/40'}`}>
              Version {terms.version} · Last updated {terms.updated}
            </p>
          </div>
        </div>

        <div ref={bodyRef} onScroll={onScroll} className="flex-1 overflow-y-auto px-5 sm:px-7 py-5 space-y-5">
          <p className={`text-sm leading-relaxed ${dark ? 'text-white/70' : 'text-black/70'}`}>{terms.intro}</p>
          {terms.sections.map((s) => (
            <section key={s.heading}>
              <h3 className="text-sm font-semibold">{s.heading}</h3>
              {s.body.map((p, i) => (
                <p key={i} className={`mt-1.5 text-[13px] leading-relaxed ${dark ? 'text-white/55' : 'text-black/55'}`}>
                  {p}
                </p>
              ))}
            </section>
          ))}
        </div>

        <div className={`px-5 sm:px-7 py-4 border-t space-y-4 ${dark ? 'border-white/10' : 'border-black/10'}`}>
          <label className="flex items-start gap-3 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[#00E676]"
            />
            <span className={`text-[13px] ${dark ? 'text-white/70' : 'text-black/70'}`}>
              I have read and agree to the {terms.title}.
            </span>
          </label>
          {!scrolledEnd && (
            <p className={`text-xs ${dark ? 'text-white/40' : 'text-black/40'}`}>Scroll to the end of the terms to continue.</p>
          )}
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <button
              type="button"
              onClick={() => router.push('/')}
              className={`rounded-full px-5 py-2.5 text-sm font-medium transition-colors ${
                dark ? 'border border-white/15 hover:bg-white/5' : 'border border-black/15 hover:bg-black/5'
              }`}
            >
              Decline
            </button>
            <button
              type="button"
              onClick={accept}
              disabled={!checked || !scrolledEnd}
              className="rounded-full bg-polydash-green px-5 py-2.5 text-sm font-medium text-black transition-colors hover:bg-polydash-green-light disabled:cursor-not-allowed disabled:opacity-40"
            >
              I accept
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
