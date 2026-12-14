# Polyagent credits

Design document, written before the hosted path shipped. Status (Dec 2026): hosted chat is live on polyagent.cloud and proxies **OpenAI** (GPT-6.2 Sol default, GPT-6.3 Astra as Max power, gpt-4o-mini; server key in `POLYAGENT_OPENAI_API_KEY`), not xAI as originally designed below. Bring-your-own-key mode still calls xAI directly from the desktop/mobile apps. Nothing in it has been audited. A Sourcify match, a Slither run, or a passing test is not a review.

v1 takes crypto only. People buy Poly credits with **$Polydash** or **USDC**. Those tokens are sent to the Polyagent treasury. The server credits an off-chain USD balance and spends it on a hosted model proxy (OpenAI in the shipped version). The operator buys the model usage himself from the crypto he receives. The server does not swap, bridge, or manage the treasury.

Card payments, Stripe, Apple Pay, Privy funding, Coinbase Onramp, and the Relay onramp are a later option. They are listed under [Later](#later-fiat) and are not part of v1.

## $Polydash and POLY are one token

The repository has one ecosystem token. The names POLY, $POLY, $Polydash, and $POLYDASH all point at it.

| Field | Value | Where |
| --- | --- | --- |
| Address | `0x319525528f42167eF7fC18b77b889958080568e4` | `tokenlist/polydash.tokenlist.json`, `polypad/web/lib/x402/constants.ts`, `src/buyback/README.md` |
| Chain | Robinhood Chain, chain id 4663 | `tokenlist/README.md`, `dascheco/lib/site-data.ts` |
| Decimals | 18 | Token list. `polypad/web/lib/x402/constants.ts` records the same 18 for the x402 POLYDASH asset |
| Token-list symbol | `polydash` | `tokenlist/polydash.tokenlist.json` |
| Name on the token list | Polydash | Same file |
| Published supply figure | 100,000,000,000 | `dascheco/lib/site-data.ts` |
| Deployment | Clanker-deployed. Listed out of audit scope | `docs/AUDIT_SCOPE.md` |

There is no second contract in this repo whose symbol is POLY.

`polypad/contracts/src/PolydashToken.sol` is the launch template. Each Polypad launch mints its own fixed-supply token to its own curve. Those tokens are different assets. The watcher must allowlist the one address above. A transfer of a launch token to the treasury is not a Polyagent payment.

$Polydash is not on Arbitrum. Arbitrum One (42161) is where the Polyagent desktop reads agent wallets (`apps/polyagent-desktop/README.md`). Staking, the pool, and this token are on Robinhood Chain.

### Liquidity

The pool the repo prices is the Uniswap v4 POLYDASH/WETH pool.

| Field | Value | Where |
| --- | --- | --- |
| Pool id | `0xc37d18932ac3bf4d8482ae1b210bbc640a367e708fedda95cfa6724f685274b5` | `polypad/web/lib/credits/pricing.ts`, `src/buyback/README.md` |
| PoolManager | `0x8366a39CC670B4001A1121B8F6A443A643e40951` | Fork tests, including `test/fund/growth/PolydashTwapFeed.t.sol` |
| WETH | `0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73` | Same tests, `polypad/web/lib/onramp.ts` |
| StateView | `0xf3334192d15450cdd385c8b70e03f9a6bd9e673b` | `polypad/web/lib/credits/pricing.ts` |
| Hook used by the fork tests and the buyback notes | `0x48B8F6AD3A1b4aA477314c9a23035b8F84dDe8cc` | `src/buyback/README.md`, `test/fund/phase3/LPDividendFork.t.sol` |
| PoolKey fee in those tests | `0x800000` (dynamic-fee flag), tick spacing 200 | `src/fund/growth/PolydashTwapFeed.sol`, `src/fund/growth/UniswapV4RouterAdapter.sol` |

`polypad/web/lib/credits/pricing.ts` and `polypad/web/lib/total-tvl.ts` describe that same pool id as "1% fee, no hook". A live pricing test records slot0 `lpFee` of 10000, which is 1% (`polypad/web/lib/credits/pricing-live.test.ts`). The fork tests and `src/buyback/README.md` put a hook and a dynamic fee in the pool key. Those two descriptions disagree. The watcher and the pricer must use the pool id above and must not assume the web comment is the pool key. The hook on this pool is not `polypad/contracts/src/PolydashHook.sol`. That hook is for graduated launch tokens.

What the repo says about depth, as written, not as a live reading:

- `src/buyback/README.md` calls the pool thin and caps a protocol buy at 0.02 ETH.
- `src/fund/growth/PolydashTwapFeed.sol` says the pool trades rarely (about $41 a day in that comment) and that v4-core 4.0.0 has no TWAP oracle. `PoolManager.observe` and `getSlot0` are not available. Price is read with `extsload` or StateView. The feed contract is marked not reviewed and not deployed.
- `src/fund/growth/UniswapV4RouterAdapter.sol` is also marked not reviewed and not deployed. It targets this one pool.

### How someone buys $Polydash today

A public Uniswap link already exists:

`https://app.uniswap.org/swap?chain=robinhood&inputCurrency=ETH&outputCurrency=0x319525528f42167eF7fC18b77b889958080568e4`

That string is `POLYDASH_BUY_URL` in `dascheco/lib/site-data.ts`. The token page is `https://polypad.family/token/0x319525528f42167eF7fC18b77b889958080568e4`.

Polypad also accepts POLYDASH as a top-up for a different product. `polypad/web/lib/credits/topup.ts` credits Polypad's own ledger when POLYDASH is transferred to `0x9a21c75aC263cC43125E70200636f6397f8776d0` (`X402_PAY_TO` in `polypad/web/lib/x402/constants.ts`). The dollar amount comes from the v4 slot0 spot price, cached for 60 seconds (`polypad/web/lib/credits/pricing.ts`). That path is for Polypad report credits. Polyagent must not send people to that address and must not write into that ledger.

v1 does not add an in-app swap. The pay page links to the Uniswap URL for someone who already has ETH on Robinhood Chain. Moving card money onto the chain is the later onramp, not v1.

## USDC

USDC stays a v1 rail. The USDC this repo can actually identify is native USDC on Base.

| Field | Value | Where |
| --- | --- | --- |
| Chain | Base, chain id 8453 | `polypad/web/lib/x402/constants.ts` |
| Address | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | Same file. The comment says an earlier brief had a transposed address and must not be used |
| Decimals | 6 | Standard for that contract. The x402 Base path settles this token |
| EIP-712 | name `USD Coin`, version `2` | `polypad/web/lib/x402/constants.ts` |

`docs/PHASE2_DEPLOY_CONFIG.md` records bridged USDC on Robinhood Chain at `0x80e0e24718dbFcad49ECAA6F1e6C89A190586cA8` as a dead end for trading: negligible bridged supply, and no Uniswap v3 pool against WETH. v1 does not accept that token. A transfer of it to the treasury stays unmatched.

The dollar token Polypad uses on Robinhood Chain is USDG (Global Dollar), `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`, 6 decimals (`polypad/web/lib/x402/constants.ts`). USDG is not a v1 Polyagent rail. It can be added later if Jonathan wants a Robinhood-native dollar next to $Polydash.

USDC is priced at face value: 1,000,000 base units = $1.00 = 100 cents. The pricer checks the log address. It does not read a pool price for USDC. A depeg is a residual risk and belongs in the legal and treasury review. v1 does not try to oracle USDC.

## What already exists around payments

### Polypad wallets

Privy, Coinbase Wallet, and WalletConnect live in `polypad/web`. They are not in `apps/`. The Polyagent apps do not connect a wallet today.

| Piece | Fact |
| --- | --- |
| Packages | `@privy-io/react-auth` `^3.52.0`, `@privy-io/wagmi` `^4.0.20`, `wagmi` `^3.7.7`, `@rainbow-me/rainbowkit` `^2.2.11` in `polypad/web/package.json` |
| Privy switch | `NEXT_PUBLIC_PRIVY_APP_ID` in `polypad/web/lib/privy-config.ts`. Empty means Privy is off: no provider, no button. The file says the app did not exist when that comment was written |
| Login methods | `email` and `google`. Apple is omitted until Apple credentials exist in the Privy dashboard |
| Embedded wallet | `embeddedWallets.ethereum.createOnLogin: 'users-without-wallets'` |
| Chains | Robinhood Chain and Arbitrum, from `polypad/web/lib/chain.ts` |
| Wagmi bridge | Custom connector `privy-embedded` in `polypad/web/lib/privy/privy-connector.ts`. `@privy-io/wagmi` is installed and unused. The comment says Privy's `createConfig` would drop RainbowKit and the deep-link wallets |
| Coinbase | Not the Coinbase Wallet SDK connector. `polypad/web/lib/deep-link-wallets.ts` builds `polydash-coinbase` ("Coinbase / Base") and opens `https://go.cb-w.com/dapp?cb_url=...` when no injected provider exists. `coinbaseWallet()` is used for the icon |
| WalletConnect | `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` in `polypad/web/.env.example` and `polypad/web/lib/wagmi-config.ts`. The id is used only when it is at least 32 characters. Then RainbowKit adds `walletConnectWallet` and `rainbowWallet`, and Robinhood Wallet connects through `getWalletConnectConnector` |
| Other wallets in that dialog | Polycube (injected, EIP-6963 rdns `family.polypad.polycube`), MetaMask and Trust Wallet deep links, injected browser wallets |

`dascheco/lib/wagmi-config.ts` is a separate wagmi setup (injected connector, Base, mainnet, Robinhood Chain). `dascheco/package.json` depends on `wagmi` and `@web3modal/wagmi`. That app does not mount Privy.

`@coinbase/cdp-sdk` in Polypad is the x402 facilitator client, not a wallet. `@moonpay/moonpay-js` is still a dependency. `polypad/web/lib/onramp.ts` says the MoonPay path was removed in November 2026. The live fiat link in that file is Relay (`https://relay.link/onramp/robinhood`) for ETH or USDG. Relay does not credit a ledger.

### Polypad credits and x402

Polypad already has an off-chain credit ledger. It pays for x402 products (token report $0.01, fund NAV $0.01, CTO report $0.05), not for model tokens.

- Tables `PolyCreditAccount`, `PolyCreditLedger`, `PolyCreditTopup`, `PolyCreditCardTopup`, `PolyCreditClaim` in `polypad/web/prisma/schema.prisma`.
- Balances are integer cents. Subjects are `wallet:<address>` or `key:<id>` (`polypad/web/lib/credits/ledger.ts`).
- A top-up is a successful receipt of ETH or POLYDASH to `X402_PAY_TO`, from the wallet that signed a one-time nonce, no older than 24 hours. `PolyCreditTopup.txHash` is unique. The credit and the ledger row commit together (`polypad/web/lib/credits/topup.ts`). The first successful receipt is enough. There is no extra confirmation depth.
- Card packs go through Stripe Checkout (`polypad/web/lib/credits/card.ts`) into the same ledger. Env names: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`. That code stays where it is. v1 Polyagent does not call it.
- A 1:1 match exists and is off unless `POLY_CREDITS_MATCH_ENABLED=true`. Cap env: `POLY_CREDITS_MATCH_CAP_CENTS` (default 500000). Starter grant env: `POLY_CREDITS_STARTER_CENTS` (default 2500) and `POLY_CREDITS_STARTER_EXPIRY_DAYS`.
- x402 itself is pay-per-call. Hood payments use USDG (EIP-3009) or POLYDASH (Permit2). Base payments use USDC through the CDP facilitator (`polypad/web/lib/x402/`). Spending caps scale with the agent credit score (`GUARDRAIL_BANDS` in `polypad/web/lib/x402/constants.ts`).

Polyagent credits are a new ledger on the Polyagent database. Sharing the Polypad tables would mix report credits with model credits and would mix two treasuries.

### Polyagent today

| App | Role |
| --- | --- |
| `apps/polyagent-desktop` | Tauri app. Chat, tools, local SQLite, OS keychain. Pull request #78 added optional accounts and encrypted sync |
| `apps/polyagent-web` | Download site and account service at polyagent.cloud. Postgres when `POLYAGENT_DATABASE_URL` or `DATABASE_URL` is set. Tables created in `apps/polyagent-web/lib/account-store.ts`: `polyagent_users`, `polyagent_codes`, `polyagent_sessions`, `polyagent_oauth_states`, `polyagent_blobs` |
| `apps/polyagent-sync` | Shared encryption and the xAI SSE parser |
| `apps/polyagent-mobile` | Expo app from pull request #79 (merged on `main`). Same account and ciphertext. xAI key in `expo-secure-store` |

`polyagent_users.email` is `UNIQUE NOT NULL`. A wallet-only person needs that column to become nullable, with `privy_user_id` as a second unique key. That schema change is part of v1 because sign-in is email or wallet.

Model calls are bring-your-own-key. The desktop default provider is xAI, `https://api.x.ai/v1`, model `grok-4.7`, `POST /v1/responses` (`apps/polyagent-desktop/src/lib/router.ts`, `apps/polyagent-desktop/src/lib/responses.ts`). The key is read from the OS keychain (`keyring` service name `polyagent`, account `provider:xai`) in `apps/polyagent-desktop/src-tauri/src/lib.rs`. The mobile app posts the same Responses URL with the key from the secure store (`apps/polyagent-mobile/src/chat.ts`). Usage on the desktop parser comes from `response.completed` (`input_tokens` / `output_tokens`). No call goes through a Polyagent server, and no balance is checked.

Hosted mode is the new path. BYO mode stays: if `provider:xai` is in the keychain, or the phone secure store has a key, the app calls xAI directly and credits are not charged. The server key is never written into the keychain, the secure store, or the sync blobs.

## User flow

Three steps on desktop and on mobile.

1. **Sign in.** Privy, with email or a wallet. The Polyagent session token is what the apps already store (`polyagent:session` in the desktop keychain, the phone secure store on mobile).
2. **Top up.** Send $Polydash on Robinhood Chain, or USDC on Base, from a linked wallet to the treasury. The pay page shows the address, the amount, and the balance. Someone who needs $Polydash and already has ETH on Robinhood Chain gets the existing Uniswap link. Someone who has USDC on Base sends it. v1 has no card button.
3. **Chat.** Hosted chat spends the balance. The composer shows the remaining dollars.

When the balance is too low to reserve the next reply, the app does not sign the user out and does not drop the draft. It does not call xAI. It opens the top-up step. After the ledger updates, the person sends the same draft again. The app does not send it on its own when the payment lands.

Desktop opens the pay page in the system browser, the same way connector login already leaves the Tauri window. WalletConnect QR and Privy need a browser. Mobile opens that same page. Both poll the balance with the session token when the person comes back.

A first-time trial, if enabled, lets step 3 happen once before step 2. The trial is a small USD grant on the ledger. It is real xAI usage that Jonathan pays for with no incoming crypto. Keep it off until he sets the amount. Wallet-only accounts do not get it. A Privy-verified email gets it once.

## Treasury

Default receiver, both chains:

`0x976A793c51C5266382B6A949D8C3F13428bC8Aa5`

Override with `POLYAGENT_TREASURY_ADDRESS`. The same address is the receiver on Robinhood Chain and on Base. An EOA can hold both. If this address is a contract, it still has to be able to receive these ERC-20 transfers.

Jonathan holds the keys. The server only reads the address. It does not sign, swap, or forward. He sends crypto out of this wallet himself when he buys xAI credit.

Do not reuse `X402_PAY_TO` (`0x9a21c75aC263cC43125E70200636f6397f8776d0`). Report revenue and model revenue would be one pile.

## How a payment becomes credits

Two assets, two chains:

| Rail | Chain id | Token | Decimals | Price |
| --- | --- | --- | --- | --- |
| $Polydash (this is also POLY) | 4663 | `0x319525528f42167eF7fC18b77b889958080568e4` | 18 | Guarded pool price below |
| USDC | 8453 | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` | 6 | Face value |

Anything else received by the treasury is visible in the admin view and is not credited.

### Direct transfer

This is the v1 path. No new contract.

The server watches both chains from a configured start block (`POLYAGENT_CREDITS_START_BLOCK_4663`, `POLYAGENT_CREDITS_START_BLOCK_8453`). It reads `Transfer` logs whose address is the token above and whose `to` topic is the treasury. It also accepts a transaction hash submitted by the signed-in user, and then reads that same log. The submit is a faster hint. The log is the payment.

Credit only when all of these hold:

1. The log address is the allowlisted token on that chain. A different token's `Transfer` is ignored, including a token that copies the event.
2. `to` is the treasury.
3. `from` is a wallet linked to exactly one Polyagent user. Linking requires a one-time signature over a server nonce, the same idea as `polypad/web/app/api/credits/_lib/nonce.ts`. Pasting an address is not a link. The Privy embedded wallet is linked when Privy reports it for that signed-in user.
4. The receipt status is success, and the chain head is at least `POLYAGENT_CREDITS_MIN_CONFIRMATIONS` blocks after the payment block. Read the receipt again at that depth. Polypad's top-up credits the first successful receipt. This ledger waits. This repo does not record a finality rule for Robinhood Chain or Base, so the depth is a parameter, not a property of the chain. Start at 10 blocks on Robinhood Chain and 5 blocks on Base, and raise either number if a reorg is observed inside that window.
5. The priced amount is at least 1 cent. The $Polydash price guard below passes.
6. The insert of `(chain_id, tx_hash, log_index)` succeeds. That triple is unique. The payment row, the ledger row, and the balance update commit in one database transaction. A second delivery, a replayed hash, or a second watcher returns the existing credit and does not add balance.

`from` on the `Transfer` log is the token holder. It can differ from `tx.from` when a wallet uses `transferFrom`. That still counts, as long as `from` is the linked wallet. This covers a smart wallet and a contract that pulls tokens from the user and forwards them, if the `Transfer` `from` is the user.

A contract that takes the tokens into itself and then sends them onward has `from` equal to the contract. Those logs are not auto-credited. They sit in the unmatched list.

### Payment contract and memo

ERC-20 `transfer` has no memo field. A memo cannot name the payer by itself. Anyone could put someone else's user id in calldata.

v1 does not need a new contract. If a forwarder is added later, it has to do three things in one transaction: take the tokens from the payer, deliver that same amount to the treasury, and emit an event with the payer address, the token, the amount, and an optional reference. The server credits only when the `Transfer` to the treasury and that event agree, and the payer is a linked wallet. The reference is a hint. It is not identity. The event source must be an allowlisted forwarder address, not any contract that emits a similar log.

Until that forwarder exists, unmatched contract forwards stay in the admin list. Jonathan can attach one to a user by hand. That action writes an audit row (admin id, payment id, user id, time). It uses the same unique payment key, so it cannot credit twice.

### After a reorg

If the receipt is gone when the confirmation depth is reached, nothing is credited. If a payment that was already credited disappears from a deeper reorg, the server does not silently debit a balance that may already have been spent. It flags the payment in the admin view. Jonathan decides the ledger adjustment. This is an operational rule, not a claim about how deep a reorg can be.

### $Polydash price

Credits are USD cents, computed when the payment reaches confirmation depth. The quote shown before the user sends is an estimate.

The spot reader in `polypad/web/lib/credits/pricing.ts` is the wrong price for this product if it is used alone. It reads StateView slot0, multiplies by Coinbase ETH/USD (`getEthUsd`), and caches the result for 60 seconds. On a thin pool, a one-block move of slot0 changes how many dollars a transfer is worth. The buyback vault does not buy off raw spot: it observes, waits 5 to 60 minutes, requires spot within 2% of the observation, and caps the buy at 0.02 ETH (`src/buyback/README.md`). `PolydashTwapFeed` says a poisoned observation can move a 30-minute average by a large factor when pokes are minutes apart, and that contract is not deployed.

v1 price guard, in the server, with no new contract:

- Keep a series of slot0 readings (time, sqrt price, ETH/USD).
- When crediting, use a reading from before the payment by at least `POLYAGENT_CREDITS_PRICE_DELAY_SEC` (start at 600 seconds), and only if the slot0 at credit time is within `POLYAGENT_CREDITS_PRICE_BAND_BPS` of that reading (start at 200, the buyback band).
- If the band fails, or no delayed reading exists, do not invent a price. Leave the payment unmatched with reason `price_unavailable`. The tokens are already in the treasury. The admin view shows them. A later reading can credit them at the guarded price, still under the same unique key.
- Cap one credit at `POLYAGENT_CREDITS_MAX_TOPUP_CENTS`. A payment above the cap stays unmatched for the admin. The buyback cap of 0.02 ETH is the precedent for refusing size on this pool.
- Do not read CoinGecko for this token. `polypad/web/lib/total-tvl.ts` says that simple price was far above the pool. Do not read DexScreener for it. `polypad/web/lib/credits/pricing.ts` says DexScreener returned no pairs.

Deploying `PolydashTwapFeed` is later work. It needs a review and a keeper. v1 does not pretend the server's delayed reading is that feed.

### Bonus

A bonus is extra credits, written as its own ledger kind, so the admin view can see liability that no deposit funded.

Recommend the bonus **off** (`POLYAGENT_CREDITS_POLYDASH_BONUS_BPS=0`). USDC gets no bonus. If Jonathan turns a $Polydash bonus on, cap it with `POLYAGENT_CREDITS_POLYDASH_BONUS_CAP_CENTS` per account, lifetime. A 10% bonus (1000 bps) is a promotion, not a change to the pool price. Do not use the Polypad 1:1 match here. He buys xAI by hand, and a 1:1 match doubles usage he has to prepay. Apply the bonus only after the price guard. A bonus on a pumped price multiplies the over-credit.

A lower sticker price on the token is the same economics as a bonus, with a worse failure mode: the USD ledger stops matching the admin's "what did we receive" number. Keep the deposit priced in USD, and put any promotion in the bonus row.

This bonus is a product setting. It is also a legal question. See [Compliance](#compliance).

## Ledger

Off-chain, on the Polyagent Postgres (`POLYAGENT_DATABASE_URL` or `DATABASE_URL`). Integer cents. One account per Polyagent user.

Suggested tables, alongside the existing account tables:

- `polyagent_credit_accounts`: user id, `balance_cents`, `trial_granted_at`.
- `polyagent_credit_ledger`: append-only. Kinds `topup`, `bonus`, `trial`, `reserve`, `spend`, `release`, `adjust`. Amount in cents, balance after, payment id when there is one.
- `polyagent_payments`: the unique `(chain_id, tx_hash, log_index)`, user id nullable while unmatched, asset, amount raw, amount cents, price used, block number, status (`pending`, `credited`, `unmatched`, `flagged`).
- `polyagent_wallets`: user id, address, chain-agnostic lowercase address, unique, linked time.

Spend is a reserve, then a settle. Before the proxy calls xAI it reserves the maximum this request is allowed to cost. The reserve decrement is conditional (`balance_cents >= reserve`). If it updates no row, the proxy is not called. When `response.completed` arrives, the server debits the actual marked-up cost and releases the rest of the reserve. The request id is unique, so a retry does not reserve twice. If the call fails before usage is known, the server releases the reserve. If the stream runs past the reserve, the server aborts the upstream call and charges the reserve.

Polypad's `PolyCreditAccount` is a different ledger. Do not write Polyagent spends there.

## Hosted model proxy

The hosted key lives only on the server, in `POLYAGENT_OPENAI_API_KEY` (the design below named an xAI key; the shipped proxy is OpenAI). Clients send the Polyagent session. The server calls the OpenAI Responses API.

Meter from the provider's usage object (`input_tokens` and `output_tokens` on `response.completed`), not from a number the client sends. The desktop parser already reads those fields (`apps/polyagent-desktop/src/lib/responses.ts`).

Price in USD per million tokens from `POLYAGENT_CREDITS_INPUT_USD_PER_MILLION` and `POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION`. Jonathan sets them from the xAI price he is actually paying. `POLYAGENT_CREDITS_MARKUP_BPS` is the markup over that cost. The markup is his buffer for a $Polydash price that moves before he sells, and for trial usage. The app shows the rate it is charging.

v1 hosted requests do not turn on X search, image generation, or voice. Those are billed separately from chat tokens (the desktop README records X search per post and profile, images per image, and voice per minute or per hour). The mobile app currently sends web search and X search on every call. The hosted path must not copy that blindly. Web search stays off on the hosted path as well unless its whole cost appears in the usage object the server already meters. A bill the server cannot see is a bill Jonathan pays without a debit.

Limits: one hosted stream per user, a max output-token cap, and a per-minute request cap. The trial is once per verified email, amount `POLYAGENT_CREDITS_TRIAL_CENTS`, default 0.

If the xAI account has no remaining usage, the proxy returns a clear error and does not debit. The user's credits stay. The admin view is how Jonathan sees that he needs to buy more usage. The server will not convert treasury tokens to do it.

BYO mode ignores this proxy. The key never leaves the machine except to `api.x.ai`.

## Admin view

One signed-in page for the emails in `POLYAGENT_CREDITS_ADMIN_EMAILS`. Read-only except the manual "attach unmatched payment" action.

Four numbers at the top:

| Number | Meaning |
| --- | --- |
| Outstanding cents | Sum of balances. This is xAI usage he still owes people, at the marked-up rate |
| Spent cents | Sum of settled spend. Usage the proxy already consumed |
| Credited cents | Sum of top-ups, plus bonus, plus trial, as separate lines |
| Treasury balances | Live token balances of the treasury for the two allowlisted tokens, plus the raw sum of credited payments |

He buys xAI against **outstanding** cents, converted back through the markup to his cost, plus whatever buffer he wants. Spent cents have already hit xAI. Trial and bonus cents are outstanding with no matching deposit. The raw token amounts tell him what he can sell. The live wallet balance will be lower after he withdraws to pay xAI. That difference is expected. The page shows it. It does not move funds.

Below that, a table of payments: time, chain, asset, raw amount, USD credited, user, status, confirmation depth, transaction hash. Unmatched and flagged rows are first.

This page is how he decides how much xAI usage to buy. It is not a treasury bot.

## Sign-in, accounts, and keys

Link Privy to the #78 account. Do not replace it.

- The browser pay page uses the Polypad Privy and wagmi setup (embedded wallet, Coinbase deep link, WalletConnect). Polyagent-web gains that stack on the pay page. The desktop and the phone open the page. They do not embed wagmi in v1.
- The server checks the Privy token with `PRIVY_APP_SECRET`.
- A verified Privy email that matches `polyagent_users.email` attaches `privy_user_id` to that row. It does not create a second user.
- A wallet with no email creates a user only after `email` can be null. Merging that user into an email account later is a manual admin action in v1, so a wallet login cannot take over an existing mailbox.
- Magic-link and GitHub sign-in stay. Privy is off in this repo until `NEXT_PUBLIC_PRIVY_APP_ID` is set (`polypad/web/lib/privy-config.ts`).
- The session token remains the credential for sync and for the proxy. The sync passphrase and `polyagent:sync-key` stay on the device. Credits are server state, not an encrypted blob.
- `provider:xai` stays the BYO key. Wallet keys and connector tokens stay unsynced, as `apps/polyagent-web/app/privacy/page.tsx` says today.

Hosted chat changes that privacy page. The page says chat text goes to the provider the person configures, and that the account server cannot read chats. In hosted mode the Polyagent server sees the prompt and forwards it to xAI. The privacy page has to say that before hosted mode is offered. Sync ciphertext is unchanged.

## Compliance

This is a list of questions for a lawyer. It is not a legal conclusion, and it is not a claim that the design is compliant.

- Holding a USD balance that people buy with tokens, and that the operator redeems for compute, can be stored value or money transmission. The off-chain ledger is that balance.
- Accepting $Polydash for that balance, and linking out to a place that buys $Polydash, can be treated as a token sale or as facilitating one. $Polydash is a Clanker-deployed token. This repo's audit scope excludes it (`docs/AUDIT_SCOPE.md`).
- A bonus paid in extra credits can be treated as a promotion tied to the token. Leave it off until it is reviewed.
- USDC on Base is a dollar token. Taking it for a stored balance has the same stored-value question.
- Refunds of a chain transfer are a new outgoing transfer plus a ledger debit. The chain payment does not reverse. Refund only unspent credits, and only with a written policy. Spent credits already paid for xAI usage. Who may approve a refund, and from which wallet, needs a decision before launch.
- Sanctions screening of wallet addresses is not in the repo. Whether v1 needs it is a legal question.
- The terms of service and the privacy page have to match hosted mode: what is metered, what is refundable, and that prompts are processed by Polyagent and by xAI.
- Stripe, card acquiring, and Apple Pay are not in v1. When they are added, the Stripe account's rules for this business are a separate review. Polypad's existing Stripe credits do not decide that question for Polyagent.
- No contract, feed, or price method in this design should be described as audited, safe, or guaranteed. `src/buyback/README.md` calls the buyback contracts unaudited. `PolydashTwapFeed` and `UniswapV4RouterAdapter` are marked not reviewed and not deployed. `docs/RISK.md` says the contracts in the repository are unaudited.

## Milestones

### v1

Crypto only. Scope:

- Nullable email and `privy_user_id` on the Polyagent user, plus linked wallets.
- Pay page on `apps/polyagent-web` using the existing Privy, Coinbase deep-link, and WalletConnect pattern. Default treasury address as above.
- Watcher and user-submitted hash, confirmation depth, idempotent credit, $Polydash price guard, USDC at face value.
- Ledger, reserve and settle, hosted Responses proxy, BYO path left in place.
- Admin page with the four numbers and the payment table.
- Desktop and mobile send hosted chat when no BYO key is stored, and keep the draft when the balance is short.
- Privacy page updated for hosted prompts.
- Tests for the unique payment key, the price-band rejection, a USDC face-value credit, a replay, and a reserve that blocks the proxy.

No Solidity. No card. No onramp. No automatic sale of treasury tokens.

The work is in `apps/polyagent-web` plus the send path in `apps/polyagent-desktop` and `apps/polyagent-mobile`. The hard parts are the watcher matching the right log and the price guard. The admin page is a read of the ledger and two token balances.

### Later

Fiat, in this order when a lawyer and a Stripe account are ready: Stripe Checkout (card, and Apple Pay if that Stripe account enables it). Privy funding, Coinbase Onramp, and Relay are alternatives that drop ETH or a dollar token into the embedded wallet. The person would still send a v1 transfer after that. MoonPay was removed from Polypad on purpose (`polypad/web/lib/onramp.ts`). Do not bring it back as the default.

Also later, not required to take the first crypto payment:

- Privy inside the Tauri window and the Expo app, so top-up does not leave the app.
- An in-app swap for $Polydash. The v4 adapter in `src/fund/growth/UniswapV4RouterAdapter.sol` is not deployed and is marked not reviewed. The pool is thin.
- A deployed TWAP feed, after a review, plus a keeper. `PolydashTwapFeed` is the starting point and is not deployed.
- Meters for voice, images, and X search on the hosted path.
- USDG on Robinhood Chain as a third asset, if a Robinhood-native dollar is wanted.
- A forwarder contract for wallets that cannot `Transfer` directly from the linked address. It needs the same review bar as any new contract.

## What Jonathan provides

Names only. Values stay out of the repo, except the public treasury address, which is the default.

| Name | Purpose |
| --- | --- |
| `POLYAGENT_TREASURY_ADDRESS` | Receiver. Default `0x976A793c51C5266382B6A949D8C3F13428bC8Aa5` |
| `POLYAGENT_XAI_API_KEY` | Server key for the hosted proxy. He buys the usage this key spends |
| `POLYAGENT_DATABASE_URL` or `DATABASE_URL` | Already the account database |
| `NEXT_PUBLIC_PRIVY_APP_ID` | Already the Polypad switch. Privy is off while this is empty |
| `PRIVY_APP_SECRET` | Server check of Privy tokens |
| `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` | Already the Polypad WalletConnect id. WalletConnect stays hidden while this is shorter than 32 characters |
| `POLYAGENT_RPC_URL_4663` | Robinhood Chain read for the watcher and the pool. Polypad's public default is the RPC in `polypad/web/lib/chain.ts` |
| `POLYAGENT_RPC_URL_8453` | Base read for USDC logs |
| `POLYAGENT_CREDITS_MIN_CONFIRMATIONS_4663` | Starting value 10 |
| `POLYAGENT_CREDITS_MIN_CONFIRMATIONS_8453` | Starting value 5 |
| `POLYAGENT_CREDITS_START_BLOCK_4663` | Ignore older Robinhood logs |
| `POLYAGENT_CREDITS_START_BLOCK_8453` | Ignore older Base logs |
| `POLYAGENT_CREDITS_PRICE_DELAY_SEC` | Starting value 600 |
| `POLYAGENT_CREDITS_PRICE_BAND_BPS` | Starting value 200 |
| `POLYAGENT_CREDITS_MAX_TOPUP_CENTS` | Per-payment cap |
| `POLYAGENT_CREDITS_INPUT_USD_PER_MILLION` | His xAI input price |
| `POLYAGENT_CREDITS_OUTPUT_USD_PER_MILLION` | His xAI output price |
| `POLYAGENT_CREDITS_MARKUP_BPS` | Markup over those prices |
| `POLYAGENT_CREDITS_TRIAL_CENTS` | Default 0 |
| `POLYAGENT_CREDITS_POLYDASH_BONUS_BPS` | Default 0 |
| `POLYAGENT_CREDITS_POLYDASH_BONUS_CAP_CENTS` | Lifetime cap, used only if the bonus is on |
| `POLYAGENT_CREDITS_ADMIN_EMAILS` | Who can open the admin view |

Accounts and decisions, not env vars:

- A Privy app, if one is not already created. The Polypad comment says the id was unset when Privy was wired.
- An xAI project he can prepay by hand. The treasury key stays with him. The server never needs it.
- A Reown / WalletConnect project id, if Polypad's is not shared with this pay page.
- The Postgres database the account service already uses.
- A lawyer on stored value, token payments, the bonus, refunds, and the terms. v1 should not launch payments ahead of that review.
- Stripe, Apple Pay, and an onramp provider are not required for v1.

`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `POLY_CREDITS_*` belong to Polypad credits. Leave them there.
