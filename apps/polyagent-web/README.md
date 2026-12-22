# Polyagent download site

A Next.js site for Polyagent: a landing page, download buttons, and short privacy and approval pages. It does not invent download counts, testimonials, or a user total.

The desktop app is [`../polyagent-desktop`](../polyagent-desktop).

## Setup

```bash
pnpm install
pnpm test
pnpm dev
```

`pnpm dev` serves the site at `http://127.0.0.1:3000`. `pnpm build` is the production build. `pnpm test` checks that download buttons select a `polyagent-v*` release and ignore other tags in this monorepo, such as `v1.4.0`.

The download page needs no environment variables. The account, credits, hosted chat, sync, and routines features do — see [`.env.example`](.env.example) for every variable the code reads (placeholder values only; production values live in Vercel). The page reads the public GitHub releases API for `polydash-labs/Polydash` and caches the response for five minutes. If GitHub is down, or no `polyagent-v*` release exists yet, the buttons say so and link to the releases page.

## How the buttons choose a file

`lib/releases.ts` keeps the newest release whose tag starts with `polyagent-v` and is not a draft. For that release it prefers:

- macOS: a universal `.dmg`, then Apple silicon, then Intel
- Windows: an NSIS `-setup.exe`, then an `.msi`
- Linux: an `amd64` `.deb`, then an AppImage, then an `.rpm`

Updater files (`.sig`, `latest.json`, `.tar.gz`) are not offered as the download.

The site is meant to be served at [polyagent.cloud](https://polyagent.cloud). Metadata and the canonical URL already point there.

## Deploy on Vercel

1. Import `polydash-labs/Polydash` as a Vercel project. Do not use the repository root. The Foundry repo is not this site.
2. Set **Root Directory** to `apps/polyagent-web`.
3. Framework preset: Next.js. `vercel.json` in this folder sets `"framework": "nextjs"`. Install command `pnpm install`, build command `pnpm build`.
4. Deploy. Download buttons need no environment variables. Connector login does.

## Connector OAuth broker

`/api/oauth/<provider>/start` and `/callback` sign the desktop into providers that cannot register a public MCP client. `<provider>` is one of `github`, `google`, `slack`, `x`, `notion`, `vercel`. The broker keeps no token database. Set these on the `polyagent-web` Vercel project for Production and Preview. Both the id and the secret must be set or the desktop shows **Setup needed**.

| Env var | Redirect URI to register |
| --- | --- |
| `POLYAGENT_OAUTH_GITHUB_CLIENT_ID` / `POLYAGENT_OAUTH_GITHUB_CLIENT_SECRET` | `https://polyagent.cloud/api/oauth/github/callback` |
| `POLYAGENT_OAUTH_GOOGLE_CLIENT_ID` / `POLYAGENT_OAUTH_GOOGLE_CLIENT_SECRET` | `https://polyagent.cloud/api/oauth/google/callback` |
| `POLYAGENT_OAUTH_SLACK_CLIENT_ID` / `POLYAGENT_OAUTH_SLACK_CLIENT_SECRET` | `https://polyagent.cloud/api/oauth/slack/callback` |
| `POLYAGENT_OAUTH_X_CLIENT_ID` / `POLYAGENT_OAUTH_X_CLIENT_SECRET` | `https://polyagent.cloud/api/oauth/x/callback` |
| `POLYAGENT_OAUTH_NOTION_CLIENT_ID` / `POLYAGENT_OAUTH_NOTION_CLIENT_SECRET` | `https://polyagent.cloud/api/oauth/notion/callback` |
| `POLYAGENT_OAUTH_VERCEL_CLIENT_ID` / `POLYAGENT_OAUTH_VERCEL_CLIENT_SECRET` | `https://polyagent.cloud/api/oauth/vercel/callback` |

Scopes the broker requests:

- GitHub: `read:user`, `user:email`, `read:org`
- Google, Gmail connector: `openid`, `email`, `https://www.googleapis.com/auth/gmail.readonly`
- Google, Drive connector: `openid`, `email`, `https://www.googleapis.com/auth/drive.readonly`
- Slack user scopes, comma-separated `user_scope`: `channels:history`, `channels:read`, `groups:history`, `groups:read`, `im:history`, `im:read`, `mpim:history`, `mpim:read`, `users:read`, `users:read.email`, `files:read`, `search:read.public`, `reactions:read`
- X: `tweet.read`, `users.read`, `offline.access`
- Notion: no scope parameter. The integration's capabilities are whatever you enable on the Notion integration. The authorize request sets `owner=user`.
- Vercel: `openid`, `email`, `offline_access`

Google's consent screen needs both the Gmail and Drive scopes above, plus `openid` and `email`. The broker sends `access_type=offline` and `prompt=consent` so Google returns a refresh token.

### Hosted Google tools in web chat (flag-gated)

`/chat` can offer Gmail, Drive, and Calendar in a hosted turn — the same eight read-only tools the desktop offers (`lib/google-tools.ts`), sent on the turn only while the user holds a Google connection in that tab, and executed one call at a time through `POST /api/google/tools` with the caller's own token, the way hosted Polypad tools already work. Read-only scopes only; no write tool exists.

The whole feature is behind `POLYAGENT_HOSTED_GOOGLE_ENABLED`, which must be exactly `1`. It defaults OFF: with the flag off, the chat page hides the Google panel entirely, the broker answers a web sign-in with a plain not-turned-on page (or `status:"setup_needed"` JSON), and `POST /api/google/tools` refuses with 503. Set it to `1` on the `polyagent-web` Vercel project (Production + Preview) to turn it on.

Token posture, unchanged by the flag: the server never stores a Google token. The web sign-in goes through the broker with `connector=google` (one grant, all three read-only scopes) and `web_redirect` back to the browser's own `/chat` page — the broker only accepts a same-host `/chat` redirect, and the ticket is HMAC-signed, so the code cannot come back to another site. The tab redeems the code with its PKCE verifier and keeps the tokens in that tab's memory only (React state): never localStorage, never a cookie, never the server. Close or reload the tab and they are gone; reconnecting is one click. The access token lasts about an hour; the in-memory refresh token buys a fresh one while the tab is open, and Disconnect revokes it at Google.

What enabling needs (the decision this flag holds): browser-held Google tokens, even memory-only, are a step past the desktop-keychain-only posture — the tokens sit in the browser while the tab is open and cross the server as Bearer headers on each tool call (the existing one-call pattern). No new Google Cloud step is needed: the broker callback (`https://polyagent.cloud/api/oauth/google/callback`) is the same redirect URI the desktop flow already uses, and `POLYAGENT_OAUTH_GOOGLE_CLIENT_ID` / `POLYAGENT_OAUTH_GOOGLE_CLIENT_SECRET` are already set. The alternative, if browser-held tokens are not acceptable, is a server-side encrypted token store — a separate build, not this flag. Until that decision is made, the flag stays off and Google stays desktop-only.

### Custom domain

1. In the Vercel project, open **Settings → Domains** and add the domain.
2. At the DNS host, add the records Vercel shows. For an apex domain that is usually an `A` record to `76.76.21.21`. For a subdomain it is a `CNAME` to `cname.vercel-dns.com`. Use the values on the Vercel screen if they differ.
3. Wait until Vercel reports the domain as valid. HTTPS is issued by Vercel after DNS matches.
4. Leave this site as the only project on that domain. The Polypad app and the contract repository are separate deployments.

## Accounts and encrypted sync

Sign-in is optional. The desktop app works with no account. These routes identify a person and store ciphertext. They do not decrypt it, and they do not accept API keys in the clear.

| Route | Purpose |
| --- | --- |
| `POST /api/account/magic-link` | Email a one-time code. The code is stored as a SHA-256 hash and expires in 15 minutes. |
| `POST /api/account/verify` | Exchange the email and code for a session token. |
| `GET /api/account/session` | Return the email and the public sync salt. Send `Authorization: Bearer`. |
| `DELETE /api/account/session` | Forget that session token. |
| `GET /api/account/oauth/github/start` | Optional GitHub sign-in. The callback page shows a code to type into Polyagent. |
| `POST /api/sync/push` | Store ciphertext blobs. At most 100 per request. |
| `GET /api/sync/pull?since=` | Return ciphertext newer than `since`. |
| `DELETE /api/sync/api-keys` | Delete synced API-key ciphertext for the signed-in user. |

Without a database, the process keeps accounts in memory. That is enough for `pnpm dev` and the tests. A Vercel function loses that memory, and a second instance cannot see it. For a real deployment set one Postgres URL. [Neon](https://neon.tech) through the Vercel Marketplace is the recommended store. This repo does not provision it.

| Env var | Required | Purpose |
| --- | --- | --- |
| `POLYAGENT_DATABASE_URL` or `DATABASE_URL` | Production | Postgres connection string. Neon’s pooled URL works. |
| `RESEND_API_KEY` | Production email | Sends the sign-in code. [Resend](https://resend.com) is the recommended mailer. Not provisioned here. |
| `POLYAGENT_EMAIL_FROM` | With Resend | From address, such as `Polyagent <hello@polyagent.cloud>`. |
| `POLYAGENT_ACCOUNT_GITHUB_CLIENT_ID` / `POLYAGENT_ACCOUNT_GITHUB_CLIENT_SECRET` | Only for GitHub sign-in | OAuth app. Callback `https://polyagent.cloud/api/account/oauth/github/callback`. This is separate from the connector GitHub app. |
| `POLYAGENT_PUBLIC_ORIGIN` | Optional | Public origin used in that callback. Defaults to the request host, or `https://polyagent.cloud`. |
| `POLYAGENT_AUTH_DEV` | Never in production | Set to `1` to return the sign-in code in the JSON response. `next dev` already does this because `NODE_ENV` is not `production`. |

Do not set `POLYAGENT_AUTH_DEV` on Production. A production deploy with no Resend key refuses to issue codes.

The desktop updater does not call this site. It downloads `latest.json` from the GitHub release `polyagent-stable`, which the desktop release workflow maintains. Pointing a domain at this site does not change that URL. If you later want the app to check this domain instead, change `plugins.updater.endpoints` in the desktop `tauri.conf.json` and serve the same JSON from a route.
