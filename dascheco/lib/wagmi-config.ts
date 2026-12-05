import { http, createConfig, createStorage, injected } from 'wagmi'
import { base, mainnet } from 'wagmi/chains'
import { robinhoodChain } from './staking'

export const config = createConfig({
  chains: [base, mainnet, robinhoodChain],
  connectors: [
    injected(),
  ],
  transports: {
    [base.id]: http(),
    [mainnet.id]: http(),
    [robinhoodChain.id]: http(),
  },
  ssr: true,
  storage: createStorage({
    storage: typeof window !== 'undefined' ? window.localStorage : undefined,
  }),
})
