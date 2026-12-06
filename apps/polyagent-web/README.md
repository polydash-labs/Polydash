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

No environment variables are required. The page reads the public GitHub releases API for `polydash-labs/Polydash` and caches the response for five minutes. If GitHub is down, or no `polyagent-v*` release exists yet, the buttons say so and link to the releases page.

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

### Custom domain

1. In the Vercel project, open **Settings → Domains** and add the domain.
2. At the DNS host, add the records Vercel shows. For an apex domain that is usually an `A` record to `76.76.21.21`. For a subdomain it is a `CNAME` to `cname.vercel-dns.com`. Use the values on the Vercel screen if they differ.
3. Wait until Vercel reports the domain as valid. HTTPS is issued by Vercel after DNS matches.
4. Leave this site as the only project on that domain. The Polypad app and the contract repository are separate deployments.

The desktop updater does not call this site. It downloads `latest.json` from the GitHub release `polyagent-stable`, which the desktop release workflow maintains. Pointing a domain at this site does not change that URL. If you later want the app to check this domain instead, change `plugins.updater.endpoints` in the desktop `tauri.conf.json` and serve the same JSON from a route.
