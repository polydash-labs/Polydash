import { prisma } from './db'
import { escapeHtml } from './security'
import { POLYDASH_TOKEN } from './site-data'

/** Team members the bot backs up and occasionally shouts out (Telegram usernames, no @). */
export const TEAM_USERNAMES = ['johhnnylaw31', 'only1denis', 'dlambrakopoulos']

const HYPE_INTERVAL_MS = 3 * 60 * 60 * 1000
const TEAM_BACKUP_COOLDOWN_MS = 20 * 60 * 1000
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || ''
const LLM_API_KEY = process.env.ABACUSAI_API_KEY || ''
const MARKET_API = ['https://api.dexscreener.com', 'latest/dex/tokens', POLYDASH_TOKEN.address].join('/')

const isTeam = (u?: string) => !!u && TEAM_USERNAMES.includes(u.toLowerCase())
const pick = <T,>(arr: T[]) => arr[Math.floor(Math.random() * arr.length)]

async function send(chatId: number, text: string, replyTo?: number) {
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...(replyTo ? { reply_to_message_id: replyTo } : {}) }),
  })
  if (!r.ok) console.error('hype send failed:', r.status, await r.text().catch(() => ''))
}

async function llm(system: string, user: string): Promise<string | null> {
  try {
    const r = await fetch('https://apps.abacus.ai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${LLM_API_KEY}` },
      body: JSON.stringify({ model: 'gpt-4.1', temperature: 1, max_tokens: 160, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
    })
    if (!r.ok) {
      console.error('hype LLM error:', r.status)
      return null
    }
    const d = await r.json()
    const out = String(d.choices?.[0]?.message?.content || '').trim()
    return out || null
  } catch (e) {
    console.error('hype LLM failed:', e)
    return null
  }
}

/** Atomically claim a cooldown slot so concurrent webhooks never double-post. */
async function claimSlot(key: string, intervalMs: number): Promise<boolean> {
  const now = Date.now()
  const row = await prisma.botState.findUnique({ where: { key } })
  if (!row) {
    try {
      await prisma.botState.create({ data: { key, value: String(now) } })
      return true
    } catch {
      return false
    }
  }
  if (now - Number(row.value) < intervalMs) return false
  const res = await prisma.botState.updateMany({ where: { key, value: row.value }, data: { value: String(now) } })
  return res.count === 1
}

type Market = { mcap: number; priceUsd: string; liquidityUsd: number; change24h: number; buys24h: number; volume24h: number }

async function fetchMarket(): Promise<Market | null> {
  try {
    const r = await fetch(MARKET_API, { headers: { 'User-Agent': 'Mozilla/5.0 PolydashBot' }, cache: 'no-store' })
    if (!r.ok) return null
    const d = await r.json()
    const p = (d.pairs || []).find((x: { chainId?: string }) => x.chainId === 'robinhood') || d.pairs?.[0]
    if (!p) return null
    return {
      mcap: Number(p.marketCap || p.fdv || 0),
      priceUsd: String(p.priceUsd || ''),
      liquidityUsd: Number(p.liquidity?.usd || 0),
      change24h: Number(p.priceChange?.h24 || 0),
      buys24h: Number(p.txns?.h24?.buys || 0),
      volume24h: Number(p.volume?.h24 || 0),
    }
  } catch (e) {
    console.error('market fetch failed:', e)
    return null
  }
}

const usd = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : `$${Math.round(n / 1000)}k`)

function marketFacts(m: Market): string[] {
  const facts = [`mcap right now: ~${usd(m.mcap)}`]
  const targets = [100e3, 150e3, 250e3, 500e3, 1e6, 2.5e6, 5e6, 10e6].filter((t) => t >= m.mcap * 1.5).slice(0, 3)
  for (const t of targets) facts.push(`at ${usd(t)} mcap bags are ~${(t / m.mcap).toFixed(1).replace(/\.0$/, '')}x from here`)
  if (m.change24h > 0) facts.push(`up ${m.change24h.toFixed(0)}% in 24h`)
  if (m.buys24h >= 5) facts.push(`${m.buys24h} buys in the last 24h`)
  return facts
}

const ANGLES = [
  'mcap math: pick ONE of the "bags are ~Nx" facts and make the point casually',
  'auto liquidity: every buy adds liquidity, deeper liquidity = higher floor / price range',
  'buybacks: 40% of fees go to $POLYDASH buybacks',
  'real products: poly trader (AI trades for you), poly pad launchpad, prediction bot in telegram, staking. A share of fees funds $POLYDASH buybacks.',
  'staking: you can stake polydash on dasheco.xyz/staking and earn while holding',
  'trading rewards: active traders split ETH rewards every week (dasheco.xyz/trading-rewards)',
  'buybacks: A share of fees funds $POLYDASH buybacks.',
  'team: the team keeps shipping, shout out the team member',
  'momentum: mention the 24h numbers like you just noticed them on the chart',
]

/** Message shapes so posts don't all follow the same template. */
const SHAPES = [
  'a rhetorical question to the chat ("did you guys know...", "anyone else notice...")',
  'one punchy line, then the tag on a second line',
  'a quick "just looked at the chart" style observation',
  'a casual reminder like you are talking to friends',
  'start by tagging the member directly, then the point',
  'a short "people sleeping on this" style take',
]

const STYLE_EXAMPLES = [
  'guys did you know whatever you\'re holding right now triples if we hit 150k mcap? @{member} you should grab some polydash today',
  '$polydash has auto liquidity built in. more buys = more liquidity = higher price range. simple as that',
  'every week the active traders split ETH from the rewards pool. most people don\'t even know this lol',
  '@{member} still not holding? 40% of fees go to $POLYDASH buybacks. supply only goes one way',
  'just checked the chart, 17 buys today. slowly then all at once',
  'shoutout @{team} for shipping staking v2 while everyone else is posting memes',
]

const BANNED = [
  'yo fam', 'let\'s go', 'lets go', 'let\'s gooo', 'buckle up', 'to the moon', 'game-changer', 'game changer', 'don\'t miss out',
  'exciting', 'thrilled', 'revolutionary', 'ride this wave', 'rocket fuel', 'absolutely', 'in the world of', 'unlock', 'journey',
  'embark', 'elevate', 'seamless', 'cutting-edge', 'delve', 'testament', 'landscape', 'ecosystem is on fire', 'straight fire',
  'snooze you lose', 'you snooze', 'sleeping on', 'not too late', 'just getting started', 'early days', 'diamond hands', 'wagmi',
  'huge', 'massive', 'incredible', 'amazing', 'strap in', 'don\'t sleep', 'mark my words', 'trust the process',
]

const FACTS = `polydash facts you can use (only these):
- token $polydash on robinhood chain, 100B supply, type /ca for the contract
- auto liquidity: buys add liquidity
- 40% of fees go to $POLYDASH buybacks. A share of fees funds $POLYDASH buybacks. never describe it as revenue or profit sharing to holders
- products: poly trader (AI-assisted trading tools), poly pad (launchpad on base + robinhood), polydash prediction bot in telegram, staking at dasheco.xyz/staking
- weekly ETH trading rewards for people who trade polydash: dasheco.xyz/trading-rewards
- team: @johhnnylaw31 @only1denis @dlambrakopoulos`

const HUMAN_STYLE = `how to write (very important):
- write like a real degen holder typing fast in a telegram group, NOT like a bot, marketer or AI
- mostly lowercase, casual, short. 1 to 3 short lines, under 280 characters total
- 0 or 1 emoji max. often none. never stack emojis
- no hashtags, no em dashes, no "!" spam (max one), no corporate words, no lists, no sign-offs, no links unless it fits naturally
- don't start with "hey", "yo", "guys," every time. vary it
- one idea per message. don't cram every feature in. if you tag a member, tag only one
- sound like a specific person with an opinion, not an announcement. small details, a bit of doubt or humour is fine
- no sales pitch endings like "still time to buy" or calls to action
- never use these words/phrases: ${BANNED.join(', ')}
- examples of the vibe (don't copy them, just match the tone):
${STYLE_EXAMPLES.map((e) => `  "${e}"`).join('\n')}`

const hasBanned = (t: string) => BANNED.some((b) => t.toLowerCase().includes(b))

function clean(t: string): string {
  return t
    .replace(/^["'“]+|["'”]+$/g, '')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/^\s*chart:.*$/gim, '')
    .replace(/#\w+/g, '')
    .replace(/!{2,}/g, '!')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

async function humanLlm(system: string, user: string): Promise<string | null> {
  for (let i = 0; i < 2; i++) {
    const out = await llm(system, user)
    if (!out) return null
    const t = clean(out)
    if (!hasBanned(t) || i === 1) return t
  }
  return null
}

async function recentPosts(chatId: number): Promise<string[]> {
  const row = await prisma.botState.findUnique({ where: { key: `hype_recent:${chatId}` } })
  try {
    return row ? (JSON.parse(row.value) as string[]) : []
  } catch {
    return []
  }
}

/** Called on group activity: posts at most one hype message per chat every 3 hours. */
export async function maybeHype(chatId: number, _knowledge?: string) {
  if (!(await claimSlot(`hype_last:${chatId}`, HYPE_INTERVAL_MS))) return
  try {
    const market = await fetchMarket()
    const lastAngle = (await prisma.botState.findUnique({ where: { key: `hype_angle:${chatId}` } }))?.value
    let angles = ANGLES.filter((a) => a !== lastAngle)
    if (!market) angles = angles.filter((a) => !a.startsWith('mcap') && !a.startsWith('momentum'))
    if (market && (market.change24h <= 0 || market.buys24h < 5)) angles = angles.filter((a) => !a.startsWith('momentum'))
    const angle = pick(angles)

    const since = new Date(Date.now() - 30 * 86400_000)
    const members = await prisma.telegramMember.findMany({ where: { chatId: String(chatId), username: { not: null }, lastSeen: { gte: since } }, take: 200 })
    const pool = members.filter((m) => !isTeam(m.username!))
    const member = pool.length ? pick(pool) : null
    const team = angle.startsWith('team') || Math.random() < 0.2 ? pick(TEAM_USERNAMES) : null
    const recent = await recentPosts(chatId)

    const system = `you are a long-time $polydash holder chatting in the community telegram group. your goal is to keep the chat alive and give people a reason to buy, in a natural way.\n\n${FACTS}\n\n${HUMAN_STYLE}\n\nrules: only use numbers from MARKET NUMBERS. price targets are always "if we hit..." / "at Xk". never promise guaranteed profit. no HTML.`
    const user = [
      `topic: ${angle}`,
      `shape: ${pick(SHAPES)}`,
      market ? `MARKET NUMBERS:\n- ${marketFacts(market).join('\n- ')}` : 'MARKET NUMBERS: none, so mention no numbers',
      member ? `tag this member (exactly): @${member.username} and nudge them to grab some polydash today, in your own words` : 'no member to tag',
      team ? `also give @${team} a short shoutout` : '',
      recent.length ? `your last posts (don't repeat their wording or openings):\n${recent.map((r) => `- ${r}`).join('\n')}` : '',
      'write the message only.',
    ]
      .filter(Boolean)
      .join('\n\n')

    const text = await humanLlm(system, user)
    if (!text) return
    await send(chatId, escapeHtml(text))
    const nextRecent = JSON.stringify([text, ...recent].slice(0, 6))
    await prisma.botState.upsert({ where: { key: `hype_recent:${chatId}` }, update: { value: nextRecent }, create: { key: `hype_recent:${chatId}`, value: nextRecent } })
    await prisma.botState.upsert({ where: { key: `hype_angle:${chatId}` }, update: { value: angle }, create: { key: `hype_angle:${chatId}`, value: angle } })
  } catch (e) {
    console.error('maybeHype failed:', e)
  }
}

/** When a team member posts something substantive, the bot backs them up (max once per 20 min per chat). */
export async function maybeBackTeam(chatId: number, from: { username?: string }, rawText: string, messageId: number, _knowledge?: string) {
  if (!isTeam(from.username) || rawText.startsWith('/') || rawText.length < 20) return
  if (!(await claimSlot(`team_backup:${chatId}`, TEAM_BACKUP_COOLDOWN_MS))) return
  const system = `you are a long-time $polydash holder in the community telegram. a team member (@${from.username}) just posted. reply backing them up like a supportive holder would: short, agree, maybe add one real reason from the facts. 1 line, under 160 characters. don't repeat their message back, don't summarise it, don't say "great point".\n\n${FACTS}\n\n${HUMAN_STYLE}\n\nnever invent numbers or promises. no HTML.`
  const text = await humanLlm(system, `their message: ${rawText.slice(0, 1000)}\n\nwrite the reply only.`)
  if (text) await send(chatId, escapeHtml(text), messageId)
}
