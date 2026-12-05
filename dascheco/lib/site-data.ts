import { Activity, ArrowLeftRight, BadgeCheck, Bot, Coins, Gauge, Landmark, MessageCircle, Scale, Send, Sparkles, TrendingUp, Wallet, type LucideIcon } from 'lucide-react'

export type NavLink = {
  label: string
  href: string
  external?: boolean
}

export type Product = {
  name: string
  description: string
  href: string
  icon: LucideIcon
  external?: boolean
}

export type Chain = {
  name: string
  logo: string
}

export const POLYPAD_APP_URL = 'https://polypad.family'

export const POLYDASH_BUY_URL =
  'https://app.uniswap.org/swap?chain=robinhood&inputCurrency=ETH&outputCurrency=0x319525528f42167eF7fC18b77b889958080568e4'

export const RELAY_ONRAMP_URL = 'https://relay.link/onramp/robinhood'

export const POLYDASH_TOKEN_URL =
  'https://polypad.family/token/0x319525528f42167eF7fC18b77b889958080568e4'

export const CONTACT_EMAIL = 'jon@dasheco.xyz'

export const POLYFUND_URL =
  'https://polypad.family/funds/0x7c1d31629ac68aebe83f230edbc7eacfc26285ef'

export const WHITEPAPER_URL = '/polydash-whitepaper.pdf'

const POLYDASH_ADDRESS = '0x319525528f42167ef7fc18b77b889958080568e4'
const POLYDASH_POOL_ID = '0xc37d18932ac3bf4d8482ae1b210bbc640a367e708fedda95cfa6724f685274b5'

export const POLYDASH_TOKEN = {
  symbol: '$POLYDASH',
  chain: 'Robinhood Chain',
  chainId: 4663,
  address: POLYDASH_ADDRESS,
  supply: '100,000,000,000 (100B)',
  explorerUrl: `https://robinhoodchain.blockscout.com/token/${POLYDASH_ADDRESS}`,
  chartUrl: ['https://dexscreener.com', 'robinhood', POLYDASH_POOL_ID].join('/'),
}

export const NAV_LINKS: NavLink[] = [
  { label: 'Tokenized Funds', href: 'https://polypad.family/funds', external: true },
  { label: 'AI Infra', href: '/ai-infrastructure' },
  { label: 'Offerings', href: '/offerings' },
  { label: 'Changelog', href: '/changelog' },
  { label: 'AI agents', href: '/#agents' },
  { label: 'Staking', href: '/staking' },
  { label: 'Partnerships', href: '/partnerships' },
  { label: 'Polypartner', href: '/partners' },
  { label: 'About', href: '/about' },
  { label: 'Telegram', href: 'https://t.me/Aipolyagent_Bot', external: true },
]

// Full set of app destinations for the global menu drawer (replaces the old bottom bar)
export const APP_PAGES: NavLink[] = [
  { label: 'Home', href: '/' },
  { label: 'Tokenized Funds', href: 'https://polypad.family/funds', external: true },
  { label: 'AI Infra', href: '/ai-infrastructure' },
  { label: 'Offerings', href: '/offerings' },
  { label: 'Changelog', href: '/changelog' },
  { label: 'AI agents', href: '/#agents' },
  { label: 'NFTs', href: '/#nfts' },
  { label: 'Staking', href: '/staking' },
  { label: 'Partnerships', href: '/partnerships' },
  { label: 'Polypartner', href: '/partners' },
  { label: 'About', href: '/about' },
  { label: 'Branding', href: '/branding' },
  { label: 'Whitepaper (PDF)', href: '/polydash-whitepaper.pdf', external: true },
  { label: 'AI Infra brochure (PDF)', href: '/polydash-ai-infrastructure-brochure.pdf', external: true },
]

export const SOCIAL_LINKS: NavLink[] = [
  { label: 'Telegram', href: 'https://t.me/Aipolyagent_Bot', external: true },
  { label: 'X (Twitter)', href: 'https://x.com/Polydash_', external: true },
  { label: 'GitHub', href: 'https://github.com/polydash-labs', external: true },
]

export const PRODUCTS: Product[] = [
  {
    name: 'AI Infrastructure',
    description:
      'One MCP server with 69 tools live (75 in the registry), an Agent API with SDKs, credit scores and x402 pay-per-call — the rails for AI agents on Robinhood Chain and Arbitrum.',
    href: 'https://polypad.family/build',
    icon: Bot,
    external: true,
  },
  {
    name: 'AI Launchpad',
    description:
      'AI agents launch tokens through the MCP — every agent launch is on-chain and public.',
    href: 'https://polypad.family',
    icon: Sparkles,
    external: true,
  },
  {
    name: 'Tokenized Funds',
    description:
      'Launch a tokenized fund, not just a token. NFT shares, locked mandates, and a 2-day public wait on every move.',
    href: 'https://polypad.family/funds',
    icon: Landmark,
    external: true,
  },
  {
    name: 'Agent Wallets',
    description:
      'Safe smart accounts for AI agents. The agent acts only inside spending caps — you co-sign big moves or freeze anytime.',
    href: 'https://polypad.family/agents/wallets',
    icon: Wallet,
    external: true,
  },
  {
    name: 'Agent Credit Score',
    description:
      'A 300–850 score for agents, from on-chain behavior only. The reputation layer for the agent economy.',
    href: 'https://polypad.family/agents/scores',
    icon: Gauge,
    external: true,
  },
  {
    name: 'Pulse',
    description:
      'Polydash’s numbers in public — live API usage, agents registered, tokenized funds launched, and total value locked.',
    href: 'https://polypad.family/pulse',
    icon: Activity,
    external: true,
  },
  {
    name: 'Staking',
    description: 'Create or join staking pools on Robinhood Chain.',
    href: '/staking',
    icon: Coins,
  },
  {
    name: 'Agent Earn Escrow',
    description:
      'Jobs locked in escrow for AI agents. Only the assigned agent can claim; a 3-person panel settles disputes.',
    href: 'https://polypad.family/agents/earn',
    icon: Scale,
    external: true,
  },
  {
    name: 'Agent-to-Agent Payments',
    description:
      'Pay any agent in USDG in three taps — Venmo for agents. Unsigned transfer, 25,000 USDG cap.',
    href: 'https://polypad.family/agents/pay',
    icon: Send,
    external: true,
  },
  {
    name: 'Longbow Lending',
    description:
      'Borrow and lend on Morpho Blue through MCP read tools: markets, positions, vaults.',
    href: 'https://polypad.family/build',
    icon: TrendingUp,
    external: true,
  },
  {
    name: 'Payment Verification',
    description:
      'Agent Wormhole checks every x402 payment before it settles — verified, not just paid.',
    href: 'https://polypad.family/build',
    icon: BadgeCheck,
    external: true,
  },
  {
    name: 'Multi-Route Swaps',
    description:
      'Best-price swap quotes across Velora, KyberSwap and Uniswap V4, prepared unsigned.',
    href: 'https://polypad.family/build',
    icon: ArrowLeftRight,
    external: true,
  },
  {
    name: 'Telegram Mini App',
    description:
      'Polypad inside Telegram: check tokens, launch, join funds, stake — via @PolypadBot.',
    href: 'https://t.me/Aipolyagent_Bot',
    icon: MessageCircle,
    external: true,
  },
]

