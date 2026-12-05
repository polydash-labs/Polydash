export type TermsKey = 'poly-trader' | 'poly-pad' | 'polydash' | 'staking'

export type ProductTerms = {
  title: string
  version: string
  updated: string
  intro: string
  sections: { heading: string; body: string[] }[]
}

const COMMON_RISK =
  'Digital assets are highly volatile and may lose some or all of their value. Blockchain transactions are irreversible. You are solely responsible for your wallet, private keys and seed phrase — Polydash cannot recover lost funds or reverse transactions.'

const COMMON_ELIGIBILITY =
  'You must be at least 18 years old (or the age of majority where you live) and legally permitted to use this product in your jurisdiction. You may not use it if you are located in, or a resident of, a sanctioned or restricted territory, or if you are on any sanctions list.'

const COMMON_LIABILITY =
  'The product is provided “as is” and “as available”, without warranties of any kind. To the maximum extent permitted by law, Polydash, its contributors and affiliates are not liable for any direct, indirect, incidental or consequential losses, including lost profits, lost funds, smart-contract failures, network outages or third-party actions.'

const COMMON_CHANGES =
  'We may update these terms at any time. When we do, you will be asked to accept the new version before continuing. Continued use after an update means you accept the revised terms.'

export const PRODUCT_TERMS: Record<TermsKey, ProductTerms> = {
  'poly-trader': {
    title: 'Poly Trader Terms & Conditions',
    version: '1.1',
    updated: 'October 2026',
    intro:
      'Poly Trader provides AI-assisted trading tools that suggest trades; you review and confirm every trade from your own wallet, and nothing is executed without your approval. Poly Trader is non-custodial and never holds your funds. Crypto trading carries risk, including loss of funds. Not financial advice.',
    sections: [
      { heading: '1. Eligibility', body: [COMMON_ELIGIBILITY] },
      {
        heading: '2. Not financial advice',
        body: [
          'Poly Trader provides AI-assisted tools and AI-generated suggestions for informational purposes only. Nothing it says or does is financial, investment, tax or legal advice, and Polydash is not a broker, adviser or fiduciary.',
          'Any goals, strategies or projections shown are illustrative. Past performance does not guarantee future results.',
        ],
      },
      {
        heading: '3. You approve every trade',
        body: [
          'Poly Trader only suggests trades. You review and confirm every trade from your own wallet, and nothing is executed without your approval.',
          'Poly Trader is non-custodial and never holds your funds. Your assets stay in your wallet and under your control at all times.',
          'AI models can make mistakes, misread market conditions or act on incomplete data. Trades you confirm may execute at unfavourable prices due to slippage, low liquidity or network congestion. You are fully responsible for every trade you approve. Only trade with funds you can afford to lose.',
        ],
      },
      {
        heading: '4. Fees',
        body: [
          'There is no subscription or upfront fee. A 1% fee is charged on each executed trade. Network (gas) fees are paid separately and are non-refundable. Fees may change with notice in the app.',
        ],
      },
      { heading: '5. Risk disclosure', body: [COMMON_RISK] },
      {
        heading: '6. Prohibited use',
        body: [
          'You agree not to use Poly Trader for market manipulation, wash trading, money laundering, fraud or any unlawful activity, and not to interfere with or reverse-engineer the service.',
        ],
      },
      { heading: '7. Limitation of liability', body: [COMMON_LIABILITY] },
      { heading: '8. Changes to these terms', body: [COMMON_CHANGES] },
    ],
  },
  'poly-pad': {
    title: 'Poly Pad Terms & Conditions',
    version: '1.0',
    updated: 'October 2026',
    intro:
      'These terms govern your use of Poly Pad, the Polydash token launchpad on Base and Robinhood Chain, whether you launch a token or trade tokens launched on it.',
    sections: [
      { heading: '1. Eligibility', body: [COMMON_ELIGIBILITY] },
      {
        heading: '2. Permissionless launches',
        body: [
          'Anyone can create a token on Poly Pad. Polydash does not review, audit, endorse or guarantee any token, project or team. A listing on Poly Pad is not a recommendation.',
          'Tokens may be speculative, illiquid, have no utility and lose all value. Always do your own research before buying.',
        ],
      },
      {
        heading: '3. Responsibilities of token creators',
        body: [
          'If you launch a token you confirm that you have the right to use its name, ticker, logo and content; that it does not infringe anyone’s intellectual property; and that it is not a security or regulated instrument in any jurisdiction where it is offered, or that you have complied with all applicable laws.',
          'You must not create tokens that impersonate other projects or people, or that are designed to defraud buyers (rug pulls, honeypots, misleading claims). Polydash may hide or delist such tokens from its interface.',
        ],
      },
      {
        heading: '4. Liquidity and trading',
        body: [
          'Launches are paired with liquidity automatically. Prices are set by the market and can move sharply. Slippage, front-running and failed transactions are possible. Trades are final once confirmed onchain.',
        ],
      },
      {
        heading: '5. Fees and trading rewards',
        body: [
          'Trading fees apply to tokens launched on Poly Pad. 20% of eligible trading fees go to a community reward pool distributed weekly by trading contribution; the remaining 80% supports the platform.',
          'Reward eligibility, calculation and timing are determined by Polydash and may change. Unclaimed rewards may expire when the next round is published. Rewards are not guaranteed and are not a return on investment.',
        ],
      },
      { heading: '6. Risk disclosure', body: [COMMON_RISK] },
      { heading: '7. Limitation of liability', body: [COMMON_LIABILITY] },
      { heading: '8. Changes to these terms', body: [COMMON_CHANGES] },
    ],
  },
  polydash: {
    title: 'Polydash Predictions Terms & Conditions',
    version: '1.0',
    updated: 'October 2026',
    intro:
      'These terms govern your use of the Polydash prediction platform, accessed through the @PolydashUS_bot Telegram bot, where you take positions on the outcome of real-world events.',
    sections: [
      {
        heading: '1. Eligibility and local laws',
        body: [
          COMMON_ELIGIBILITY,
          'Prediction markets may be treated as gambling, betting or regulated derivatives in some countries. It is your responsibility to make sure that participating is legal where you live. Do not use Polydash where it is prohibited.',
        ],
      },
      {
        heading: '2. How markets work',
        body: [
          'Each market asks a question with defined outcomes (for example Yes / No). Prices reflect the collective view of participants and are not a guarantee of any result.',
          'If your chosen outcome is wrong, you may lose the entire amount you placed on it.',
        ],
      },
      {
        heading: '3. Resolution',
        body: [
          'Markets are resolved using the resolution source and rules stated for that market. Resolution decisions are final. Markets may be voided, delayed or resolved differently if the event is cancelled, ambiguous or the source becomes unavailable.',
        ],
      },
      {
        heading: '4. Telegram and your account',
        body: [
          'Polydash runs inside Telegram. You are responsible for securing your Telegram account and any wallet or balance linked to the bot. Polydash is not affiliated with Telegram and is not responsible for Telegram outages or account issues.',
          'Polydash staff will never ask for your seed phrase or private key. Beware of impersonators.',
        ],
      },
      {
        heading: '5. Fair play',
        body: [
          'You must not manipulate markets, trade on non-public information about an outcome you can influence, use multiple accounts to abuse promotions, or exploit bugs. We may suspend accounts and void positions involved in abuse.',
        ],
      },
      {
        heading: '6. Responsible participation',
        body: [
          'Only use money you can afford to lose. If participation stops being fun or becomes compulsive, take a break and seek support.',
        ],
      },
      { heading: '7. Risk disclosure', body: [COMMON_RISK] },
      { heading: '8. Limitation of liability', body: [COMMON_LIABILITY] },
      { heading: '9. Changes to these terms', body: [COMMON_CHANGES] },
    ],
  },
  staking: {
    title: 'Polydash Staking Terms & Conditions',
    version: '2.0',
    updated: 'October 2026',
    intro:
      'These terms govern your use of Polydash Staking on Robinhood Chain — both creating staking pools and staking tokens in pools created by others. Staking runs entirely on public smart contracts.',
    sections: [
      { heading: '1. Eligibility', body: [COMMON_ELIGIBILITY] },
      {
        heading: '2. Self-custodial smart contracts',
        body: [
          'Staking pools are created through the Polydash Staking Factory smart contract. Your tokens are held by the pool contract, not by Polydash. The factory owner cannot withdraw or move funds held in any pool.',
          'Smart contracts can contain bugs or be exploited despite care in their design. You accept the risk of partial or total loss caused by contract vulnerabilities, chain reorganisations or failures of Robinhood Chain.',
        ],
      },
      {
        heading: '3. Permissionless pools',
        body: [
          'Anyone can create a pool for any token. Polydash does not vet the tokens in a pool. A “verified” badge only indicates the pool was reviewed at a point in time and is not an endorsement or guarantee.',
          'Reward tokens may lose value or become illiquid. Displayed APR figures are estimates that change as more people stake and as token prices move.',
        ],
      },
      {
        heading: '4. Fees and withdrawals',
        body: [
          'Each pool has a claim fee of 1% to 5%, chosen by the pool creator and fixed when the pool is created. The fee is taken only from the rewards you claim — never from the tokens you stake. Of each fee, 70% goes to the pool creator and 30% to the Polydash fee recipient. Unstaking from current pools is free.',
          'Pools marked “Legacy” were created with the earlier contract and instead deduct a 1% unstake fee from the principal you withdraw. Emergency withdraw returns your principal (minus that fee on legacy pools) but forfeits all unclaimed rewards, which return to the pool creator. Network (gas) fees are always paid by you and are non-refundable.',
        ],
      },
      {
        heading: '5. Pool creators',
        body: [
          'If you create a pool you must deposit the full reward amount up front. Rewards are distributed over the duration you choose and cannot be withdrawn once the pool starts, except unallocated or forfeited rewards, which you may recover after the pool ends. Your 70% share of claim fees accrues in the pool and can be collected at any time.',
          'You are responsible for the accuracy of your pool’s name and description and must not use pools to mislead stakers.',
        ],
      },
      { heading: '6. Risk disclosure', body: [COMMON_RISK] },
      { heading: '7. Limitation of liability', body: [COMMON_LIABILITY] },
      { heading: '8. Changes to these terms', body: [COMMON_CHANGES] },
    ],
  },
}
