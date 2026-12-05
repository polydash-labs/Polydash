export type ProductSlug = 'poly-trader' | 'poly-pad' | 'polydash' | 'staking'

export type ProductDetail = {
  slug: ProductSlug
  name: string
  eyebrow: string
  headline: [string, string]
  subcopy: string
  appUrl: string
  ctaLabel: string
  useCasesTitle: string
  useCases: { title: string; desc: string }[]
  stepsEyebrow: string
  stepsTitle: string
  stepsSub: string
  steps: { title: string; desc: string }[]
  highlights: { value: string; label: string }[]
  features: { title: string; desc: string; tone: 'green' | 'ink' }[]
  closingTitle: string
  closingSub: string
  disclaimer?: string
}

export const PRODUCT_DETAILS: ProductDetail[] = [
  {
    slug: 'poly-trader',
    name: 'Poly Trader',
    eyebrow: 'Poly Trader',
    headline: ['AI-assisted', 'trading tools.'],
    subcopy:
      'AI-assisted trading tools to help you research and manage your positions.',
    appUrl: 'https://usepolytrader.com/',
    ctaLabel: 'Open Poly Trader',
    useCasesTitle: 'Tools to help you research and manage your positions.',
    useCases: [
      {
        title: 'AI-assisted research',
        desc: 'Use AI to research tokens, track your positions and review market activity around the clock. You decide and confirm every trade.',
      },
      {
        title: 'Goal-based guidance',
        desc: 'Tell Poly Trader your preferences and risk level and get research and suggestions to review before you act.',
      },
      {
        title: 'Simple, fair pricing',
        desc: 'No subscription and no upfront fee. A 1% fee applies only to executed trades.',
      },
    ],
    stepsEyebrow: 'How it works',
    stepsTitle: 'Get started in minutes.',
    stepsSub: 'Four steps to start researching and managing your positions with AI-assisted tools.',
    steps: [
      { title: 'Open the app', desc: 'Launch Poly Trader and start a chat with the AI.' },
      { title: 'Connect your wallet', desc: 'Your funds stay in your wallet and under your control.' },
      { title: 'Set your preferences', desc: 'Share your timeframe and risk appetite so research fits your needs.' },
      { title: 'Review and decide', desc: 'Review the research and suggestions, then confirm any trade yourself.' },
    ],
    highlights: [
      { value: '1%', label: 'Fee per executed trade' },
      { value: '$0', label: 'Subscription' },
      { value: '24/7', label: 'AI market coverage' },
      { value: 'AI', label: 'Assisted research' },
    ],
    features: [
      {
        title: 'Chat-first research',
        desc: 'Ask Poly Trader questions, adjust your preferences and review its research and suggestions, all in one conversation.',
        tone: 'green',
      },
      {
        title: 'Part of the ecosystem',
        desc: 'Protocol fees support the ecosystem, including buybacks and staking rewards, at the team\'s discretion.',
        tone: 'ink',
      },
    ],
    closingTitle: 'Research tokens, track positions and stay in control of every trade.',
    closingSub: 'Tools to help you research and manage your positions.',
    disclaimer: 'Not financial advice. You stay in control of your wallet and every trade.',
  },
  {
    slug: 'poly-pad',
    name: 'Poly Pad',
    eyebrow: 'Poly Pad',
    headline: ['Launch tokens on', 'Robinhood Chain.'],
    subcopy:
      'Poly Pad is the Polydash launchpad — live on Robinhood Chain — giving builders a fast way to launch and communities early access to onchain opportunities.',
    appUrl: 'https://polypad.family',
    ctaLabel: 'Open Poly Pad',
    useCasesTitle: 'Everything a launch needs.',
    useCases: [
      {
        title: 'Launch in minutes',
        desc: 'Create and launch a token without complex setup, on the chain that fits your community.',
      },
      {
        title: 'Automatic liquidity',
        desc: 'Launches are paired with liquidity from day one, so tokens can trade as soon as they go live.',
      },
      {
        title: 'Staking built in',
        desc: 'Create a staking pool for your token at launch, so holders can earn rewards from day one.',
      },
    ],
    stepsEyebrow: 'How it works',
    stepsTitle: 'From idea to live token.',
    stepsSub: 'Launch, trade and earn — all in one place.',
    steps: [
      { title: 'Pick your token', desc: 'Set the name, ticker and details for your launch.' },
      { title: 'Create your token', desc: 'Set the name, ticker and details for your project.' },
      { title: 'Go live with liquidity', desc: 'Your token launches with liquidity ready for trading.' },
      { title: 'Add staking', desc: 'Create a staking pool for your token so holders can earn from day one.' },
    ],
    highlights: [
      { value: '1', label: 'Chain live: Robinhood Chain' },
      { value: '1%', label: 'Creator fee per launch' },
      { value: 'Staking', label: 'Built in at launch' },
      { value: 'Auto', label: 'Liquidity on launch' },
    ],
    features: [
      {
        title: 'Built for builders',
        desc: 'A clean, fast launch flow so projects can focus on their community instead of infrastructure.',
        tone: 'green',
      },
      {
        title: 'Graduate to funds',
        desc: 'Graduated launches can join the tokenized-funds allowlist — the path from launch to fund.',
        tone: 'ink',
      },
    ],
    closingTitle: 'Launch your next token.',
    closingSub: 'Go live on Robinhood Chain with Poly Pad.',
  },
  {
    slug: 'polydash',
    name: 'Polydash',
    eyebrow: 'Polydash Predictions',
    headline: ['Predict the future.', 'Right in Telegram.'],
    subcopy:
      'Polydash is a prediction platform where you take positions on real-world outcomes — markets, crypto, sports and more — straight from the Polydash Telegram bot.',
    appUrl: 'https://t.me/PolydashUS_bot',
    ctaLabel: 'Open Polydash bot',
    useCasesTitle: 'Your view on the world, onchain.',
    useCases: [
      {
        title: 'Predict real outcomes',
        desc: 'Browse open markets and back the outcome you believe in, from crypto prices to global events.',
      },
      {
        title: 'Telegram-native',
        desc: 'No new app to install. Open the bot, pick a market and place your prediction in a few taps.',
      },
      {
        title: 'Part of the ecosystem',
        desc: 'Protocol fees support the ecosystem, including buybacks and staking rewards, at the team\'s discretion.',
      },
    ],
    stepsEyebrow: 'How it works',
    stepsTitle: 'Make your first prediction.',
    stepsSub: 'Get started in Telegram in under a minute.',
    steps: [
      { title: 'Open the bot', desc: 'Start @PolydashUS_bot on Telegram.' },
      { title: 'Fund your account', desc: 'Add funds to start taking positions.' },
      { title: 'Pick a market', desc: 'Choose an event and the outcome you believe in.' },
      { title: 'Track and collect', desc: 'Follow the market and collect when your prediction is right.' },
    ],
    highlights: [
      { value: 'Telegram', label: 'Native experience' },
      { value: 'Yes / No', label: 'Simple outcome markets' },
      { value: '24/7', label: 'Always-open markets' },
      { value: '$POLYDASH', label: 'Ecosystem powered' },
    ],
    features: [
      {
        title: 'Simple by design',
        desc: 'Clear markets, clear odds and a chat interface anyone can use — no complex trading screens.',
        tone: 'green',
      },
      {
        title: 'Backed by the flywheel',
        desc: 'Polydash is one of several products in the ecosystem, all connected through $POLYDASH utility.',
        tone: 'ink',
      },
    ],
    closingTitle: 'Make your call.',
    closingSub: 'Open the Polydash bot and place your first prediction.',
  },
  {
    slug: 'staking',
    name: 'Staking',
    eyebrow: 'Polydash Staking',
    headline: ['Stake tokens.', 'Earn rewards.'],
    subcopy:
      'Create or join staking pools on Robinhood Chain. Anyone can launch a pool for any token, fund the rewards and let the community stake — all through self-custodial smart contracts.',
    appUrl: '/staking',
    ctaLabel: 'Open Staking',
    useCasesTitle: 'Staking for every community.',
    useCases: [
      {
        title: 'Earn on your holdings',
        desc: 'Stake your tokens in any live pool and earn rewards every second, claimable whenever you like.',
      },
      {
        title: 'Launch a pool in minutes',
        desc: 'Pick a stake token and a reward token, deposit the rewards and set the duration. Your pool goes live for everyone.',
      },
      {
        title: 'Self-custodial by design',
        desc: 'Funds sit in the pool contract. The factory owner can never move or withdraw staked tokens or rewards.',
      },
    ],
    stepsEyebrow: 'How it works',
    stepsTitle: 'Start earning in four steps.',
    stepsSub: 'Connect, stake and claim — directly onchain.',
    steps: [
      { title: 'Connect your wallet', desc: 'Connect a wallet on Robinhood Chain.' },
      { title: 'Choose a pool', desc: 'Compare APR, rewards and time remaining across live pools.' },
      { title: 'Approve and stake', desc: 'Approve the token once, then stake any amount.' },
      { title: 'Claim or exit', desc: 'Claim rewards anytime, or exit to withdraw your stake and rewards together.' },
    ],
    highlights: [
      { value: '1–5%', label: 'Claim fee, from rewards only' },
      { value: '0%', label: 'Unstake fee' },
      { value: 'Any', label: 'ERC-20 token' },
      { value: '24/7', label: 'Claim anytime' },
    ],
    features: [
      {
        title: 'Permissionless pools',
        desc: 'Any project can reward its community with a staking pool — no approval needed, no middlemen.',
        tone: 'green',
      },
      {
        title: 'Always-available withdrawals',
        desc: 'Emergency withdraw is always open, so your principal is never locked in a pool.',
        tone: 'ink',
      },
    ],
    closingTitle: 'Put your tokens to work.',
    closingSub: 'Join a live pool or create your own on Robinhood Chain.',
  },
]

export function getProductDetail(slug: string) {
  return PRODUCT_DETAILS.find((p) => p.slug === slug)
}
