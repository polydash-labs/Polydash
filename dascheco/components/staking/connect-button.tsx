'use client'

import { useEffect, useState } from 'react'
import { Wallet, LogOut } from 'lucide-react'
import { shortAddr } from '../../lib/staking'
import { useStakingWallet } from './use-staking-wallet'

export default function ConnectButton() {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  const { address, isConnected, connectWallet, connecting, disconnect, connectError } = useStakingWallet()

  if (mounted && isConnected && address) {
    return (
      <button
        onClick={() => disconnect()}
        title="Disconnect"
        className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-[#111111] px-3 py-2 text-[13px] font-medium text-white hover:bg-white/[0.03] transition-colors"
      >
        <span className="h-2 w-2 rounded-full bg-polydash-green" />
        {shortAddr(address)}
        <LogOut className="h-3.5 w-3.5 text-white/50" />
      </button>
    )
  }

  return (
    <div className="relative">
      <button
        onClick={connectWallet}
        disabled={connecting}
        className="inline-flex items-center gap-1.5 rounded-xl bg-polydash-green hover:bg-polydash-green-light px-3.5 py-2 text-[13px] font-medium text-black transition-colors disabled:opacity-60"
      >
        <Wallet className="h-4 w-4" />
        {connecting ? 'Connecting…' : 'Connect Wallet'}
      </button>
      {connectError && (
        <p className="absolute right-0 top-full mt-2 w-60 rounded-lg bg-[#111111] p-2 text-[12px] text-red-400 shadow-lg border border-white/10">
          {connectError}
        </p>
      )}
    </div>
  )
}
