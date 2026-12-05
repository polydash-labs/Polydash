'use client'

import { useCallback, useState } from 'react'
import { useAccount, useConnect, useDisconnect, useConfig } from 'wagmi'
import { getChainId, switchChain, writeContract } from 'wagmi/actions'
import type { Abi } from 'viem'
import { publicClient, robinhoodChain } from '../../lib/staking'

export function useStakingWallet() {
  const config = useConfig()
  const { address, isConnected, chainId } = useAccount()
  const { connectAsync, connectors, isPending } = useConnect()
  const { disconnect } = useDisconnect()
  const [connectError, setConnectError] = useState('')

  const connectWallet = useCallback(async () => {
    setConnectError('')
    if (typeof window !== 'undefined' && !(window as unknown as { ethereum?: unknown }).ethereum) {
      setConnectError('Install MetaMask, Rabby or another Web3 wallet to connect.')
      return
    }
    const c = connectors.find((x) => x.id === 'injected') ?? connectors[0]
    if (!c) {
      setConnectError('No wallet connector found.')
      return
    }
    try {
      await connectAsync({ connector: c, chainId: robinhoodChain.id })
    } catch (e) {
      console.error('Wallet connect error:', e)
      try {
        await connectAsync({ connector: c })
      } catch (e2) {
        console.error('Wallet connect retry error:', e2)
        setConnectError('Could not connect wallet. Please try again.')
      }
    }
  }, [connectAsync, connectors])

  const ensureChain = useCallback(async () => {
    if (getChainId(config) !== robinhoodChain.id || chainId !== robinhoodChain.id) {
      await switchChain(config, { chainId: robinhoodChain.id })
    }
  }, [config, chainId])

  /** Switch to Robinhood Chain, send the tx, wait for confirmation. */
  const send = useCallback(
    async (params: { address: `0x${string}`; abi: Abi; functionName: string; args?: readonly unknown[] }) => {
      await ensureChain()
      const hash = await writeContract(config, {
        ...params,
        chainId: robinhoodChain.id,
      } as Parameters<typeof writeContract>[1])
      const receipt = await publicClient.waitForTransactionReceipt({ hash })
      if (receipt.status !== 'success') throw new Error('Transaction reverted')
      return receipt
    },
    [config, ensureChain],
  )

  return {
    address,
    isConnected,
    wrongChain: isConnected && chainId !== robinhoodChain.id,
    connectWallet,
    connecting: isPending,
    connectError,
    disconnect,
    ensureChain,
    send,
  }
}
