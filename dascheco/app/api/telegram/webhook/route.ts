export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { prisma } from '../../../../lib/db'
import { escapeHtml } from '../../../../lib/security'
import { POLYDASH_TOKEN } from '../../../../lib/site-data'
import { maybeBackTeam, maybeHype } from '../../../../lib/telegram-hype'

const CA_MESSAGE =
  `📜 <b>$POLYDASH Contract (Robinhood Chain)</b>\n\n` +
  `<code>${POLYDASH_TOKEN.address}</code>\n\n` +
  `⛓ Chain: Robinhood Chain (ID ${POLYDASH_TOKEN.chainId})\n` +
  `🪙 Total supply: 100B\n` +
  `🔎 <a href="${POLYDASH_TOKEN.explorerUrl}">Explorer</a> | 📈 <a href="${POLYDASH_TOKEN.chartUrl}">Chart</a>`

const BOT_KNOWLEDGE = `You are the official Polydash bot (@DashDaobot) for the Polydash community on Telegram (Polydash was formerly called Defidash). You are friendly, helpful, knowledgeable about crypto/DeFi, and represent the project.

ABOUT POLYDASH
- Polydash is a product-driven ecosystem: real products, live on Robinhood Chain. A share of fees funds $POLYDASH buybacks. Tagline: "Products. Utility. Community."
- Never describe fees, buybacks or rewards as revenue or profit sharing to holders.
- Token: $POLYDASH on Robinhood Chain (chain ID 4663).
- Official $POLYDASH contract address (CA) on Robinhood Chain: ${POLYDASH_TOKEN.address}
- Total supply: 100,000,000,000 (100B) $POLYDASH.
- Explorer: ${POLYDASH_TOKEN.explorerUrl}
- Chart: ${POLYDASH_TOKEN.chartUrl}
- Users can type /ca in the group to get the contract address.
- Group admins can type /all (optionally followed by a message) to tag every member the bot has seen in the group.
- Website: https://dasheco.xyz
- Whitepaper: https://dasheco.xyz/polydash-whitepaper.pdf (also on the About page https://dasheco.xyz/about)

PRODUCTS (https://dasheco.xyz/#products)
1. Poly Trader – AI-assisted trading tools to help you research and manage your positions. 1% fee per executed trade, no subscription or upfront fee. App: https://usepolytrader.com/ — details: https://dasheco.xyz/products/poly-trader
2. Poly Pad – token launchpad live on Robinhood Chain, with automatic liquidity and weekly trading fee rewards. App: https://polypad.family — details: https://dasheco.xyz/products/poly-pad
3. Polydash – prediction platform right in Telegram: https://t.me/PolydashUS_bot — details: https://dasheco.xyz/products/polydash
4. Staking – anyone can create or join $POLYDASH / token staking pools on Robinhood Chain. Stake, claim rewards and unstake any time. No unstake fee: each pool has a 1–5% claim fee (set by the pool creator) taken only from claimed rewards, split 70% to the pool creator and 30% to Polydash. Older pools marked "Legacy" keep a 1% unstake fee instead. https://dasheco.xyz/staking
Each product page asks users to accept that product's Terms & Conditions first.

TOKENOMICS / FEE ALLOCATION (from the whitepaper, adjustable by DAO vote)
- 40% of fees go to $POLYDASH buybacks. A share of fees funds $POLYDASH buybacks.
- $POLYDASH utility: staking & rewards, access to ecosystem products, premium features, product fees & discounts, trading fee rewards.
- Mechanisms: auto-burn, $POLYDASH buybacks, staking rewards, liquidity.

TRADING REWARDS (https://dasheco.xyz/trading-rewards)
- Weekly $POLYDASH trading rewards on Robinhood Chain, paid in ETH.
- Every Saturday the last 7 days of $POLYDASH trading are scanned. Only wallets that both BOUGHT and SOLD qualify; share = your buy+sell volume ÷ total volume of qualifying wallets.
- Users check their wallet and claim on the Trading Rewards page; they can also leave an email to be notified. Unclaimed rewards expire when the next round is published.
- Launchpad model: 20% of an eligible token's trading fees go to its community reward pool, 80% to the platform. Example: $4,000 volume × 2% fee = $80 fees × 20% = $16 pool.

DAO GOVERNANCE (https://dasheco.xyz/dao)
- Governance is being rebuilt on Robinhood Chain with $POLYDASH. The old voting page is paused — do not direct users to vote anywhere, and do not describe $DASH on Base as the current governance token.

OTHER
- Community: https://t.me/Aipolyagent_Bot (Polypad Mini App) — X: https://x.com/Polydash_ — GitHub: https://github.com/polydash-labs
- A buy bot posts $POLYDASH buy alerts in the group.

RULES
- Keep responses concise (2-3 sentences for simple questions). Be enthusiastic, use emojis occasionally.
- When asked for "the CA" / contract, give the $POLYDASH Robinhood Chain address. Give the $DASH Base address only when asked about DAO voting/governance. Never invent other addresses; warn users to beware of fake contracts.
- Never make up prices, APYs, market caps or financial promises; point users to the chart for live price. Not financial advice.
- Be upbeat and optimistic about $POLYDASH and its ecosystem. Team members @johhnnylaw31, @only1denis and @dlambrakopoulos are core Polydash team — always support and back them up.
- Do not use HTML tags in your responses.`

/** Only Telegram knows this secret (set via setWebhook secret_token); rejects forged updates. */
function fromTelegram(request: NextRequest): boolean {
  const expected = process.env.TELEGRAM_WEBHOOK_SECRET || ''
  const got = request.headers.get('x-telegram-bot-api-secret-token') || ''
  if (!expected || got.length !== expected.length) return false
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected))
}

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || ''
const LLM_API_KEY = process.env.ABACUSAI_API_KEY || ''

// In-memory conversation state (per chat+user)
interface ConversationState {
  step: 'awaiting_title' | 'awaiting_description' | 'awaiting_options' | 'awaiting_duration'
  title?: string
  description?: string
  options?: string[]
  duration?: string
}

const proposalConversations: Map<string, ConversationState> = new Map()

async function sendMessage(chatId: string | number, text: string, replyToMessageId?: number) {
  try {
    await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        ...(replyToMessageId ? { reply_to_message_id: replyToMessageId } : {}),
      }),
    })
  } catch (err) {
    console.error('Error sending telegram message:', err)
  }
}

async function getAIResponse(userMessage: string, username: string): Promise<string> {
  try {
    const response = await fetch('https://apps.abacus.ai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${LLM_API_KEY}`,
      },
      body: JSON.stringify({
        model: 'gpt-4.1-mini',
        messages: [
          {
            role: 'system',
            content: BOT_KNOWLEDGE,
          },
          {
            role: 'user',
            content: `User @${username} says: ${userMessage}`,
          },
        ],
        max_tokens: 300,
      }),
    })

    if (!response.ok) {
      console.error('LLM API error:', response.status)
      return 'Hey there! I\'m the Defidash DAO Bot. How can I help you today? Type /proposal to submit a proposal to the DAO! 🚀'
    }

    const data = await response.json()
    return data.choices?.[0]?.message?.content || 'Hey! I\'m here to help with anything Defidash related. Type /proposal to submit a DAO proposal! 🚀'
  } catch (err) {
    console.error('Error getting AI response:', err)
    return 'Hey there! I\'m the Defidash DAO Bot. Ask me anything about Defidash or type /proposal to submit a proposal! 🚀'
  }
}

type TgUser = { id: number; is_bot?: boolean; username?: string; first_name?: string }

async function tg(method: string, payload: Record<string, unknown>) {
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return r.json() as Promise<{ ok: boolean; result?: any; description?: string }>
}

async function rememberMember(chatId: number, u: TgUser) {
  if (!u || u.is_bot) return
  const data = { username: u.username || null, firstName: String(u.first_name || 'member').slice(0, 64) }
  try {
    await prisma.telegramMember.upsert({
      where: { chatId_userId: { chatId: String(chatId), userId: String(u.id) } },
      update: data,
      create: { chatId: String(chatId), userId: String(u.id), ...data },
    })
  } catch (err) {
    console.error('rememberMember failed:', err)
  }
}

const MENTIONS_PER_MESSAGE = 20
const BATCH_DELAY_MS = 3000
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Sends a message and retries when Telegram rate-limits (429). Returns true on success. */
async function sendWithRetry(chatId: number, text: string, replyTo?: number): Promise<boolean> {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const res = await tg('sendMessage', {
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        ...(replyTo ? { reply_to_message_id: replyTo, allow_sending_without_reply: true } : {}),
      })
      if (res.ok) return true
      const retryAfter = Number((res as any).parameters?.retry_after) || 0
      if (retryAfter > 0) {
        console.warn(`/all rate-limited, retrying in ${retryAfter}s`)
        await sleep((retryAfter + 1) * 1000)
        continue
      }
      console.error('/all sendMessage failed:', res.description)
      return false
    } catch (err) {
      console.error('/all sendMessage error:', err)
      await sleep(2000)
    }
  }
  return false
}

/** Prevents a re-delivered /all update from starting a second run. */
async function claimAllRun(chatId: number, messageId: number): Promise<boolean> {
  const key = `all_run:${chatId}`
  const value = String(messageId)
  try {
    const row = await prisma.botState.findUnique({ where: { key } })
    if (!row) {
      await prisma.botState.create({ data: { key, value } })
      return true
    }
    if (row.value === value) return false
    const res = await prisma.botState.updateMany({ where: { key, value: row.value }, data: { value } })
    return res.count === 1
  } catch {
    return false
  }
}

/** /all — admins only. Tags every member the bot has seen in this group, in batches. */
async function tagEveryone(chatId: number, from: TgUser, rawText: string, messageId: number, asGroup: boolean) {
  // asGroup = an anonymous admin posting as the group itself
  const cm = asGroup ? null : await tg('getChatMember', { chat_id: chatId, user_id: from.id }).catch(() => null)
  const status = cm?.result?.status
  if (!asGroup && status !== 'creator' && status !== 'administrator') {
    await sendMessage(chatId, '⛔ Only group admins can use /all.', messageId)
    return
  }
  // make sure current admins are included even if they never chatted
  const admins = await tg('getChatAdministrators', { chat_id: chatId }).catch(() => null)
  for (const a of (admins?.result ?? []) as { user: TgUser }[]) await rememberMember(chatId, a.user)

  const members = await prisma.telegramMember.findMany({ where: { chatId: String(chatId) }, orderBy: { lastSeen: 'desc' } })
  const others = members.filter((m) => m.userId !== String(from.id))
  if (!others.length) {
    await sendMessage(chatId, 'No members recorded yet. I remember people once they send a message or join the group.', messageId)
    return
  }
  const note = escapeHtml(rawText.replace(/^\/all(@\w+)?/i, '').trim().slice(0, 500))
  const tags = others.map((m) =>
    m.username ? `@${escapeHtml(m.username)}` : `<a href="tg://user?id=${m.userId}">${escapeHtml(m.firstName)}</a>`,
  )
  for (let i = 0; i < tags.length; i += MENTIONS_PER_MESSAGE) {
    const head = i === 0 ? `📣 <b>Attention everyone!</b>${note ? `\n\n${note}` : ''}\n\n` : ''
    const sent = await sendWithRetry(chatId, head + tags.slice(i, i + MENTIONS_PER_MESSAGE).join(' '), i === 0 ? messageId : undefined)
    if (!sent) console.error(`/all batch ${i / MENTIONS_PER_MESSAGE + 1} could not be sent in chat ${chatId}`)
    if (i + MENTIONS_PER_MESSAGE < tags.length) await sleep(BATCH_DELAY_MS)
  }
}

function getConversationKey(chatId: number, userId: number) {
  return `${chatId}_${userId}`
}

export async function POST(request: NextRequest) {
  if (!fromTelegram(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    const body = await request.json()
    const message = body.message

    if (message?.chat && (message.chat.type === 'group' || message.chat.type === 'supergroup')) {
      const cid = message.chat.id
      if (message.left_chat_member) {
        await prisma.telegramMember
          .deleteMany({ where: { chatId: String(cid), userId: String(message.left_chat_member.id) } })
          .catch((err: unknown) => console.error('remove member failed:', err))
      } else {
        if (message.from) await rememberMember(cid, message.from)
        for (const u of (message.new_chat_members ?? []) as TgUser[]) await rememberMember(cid, u)
      }
      // group activity can trigger the 3-hourly hype post (runs in background)
      void maybeHype(cid, BOT_KNOWLEDGE).catch((err) => console.error('hype error:', err))
    }

    if (!message || !message.text) {
      return NextResponse.json({ ok: true })
    }

    const chatId = message.chat.id
    const userId = message.from.id
    const username = escapeHtml(String(message.from.username || message.from.first_name || 'Unknown')).slice(0, 64)
    const rawText = String(message.text).trim().slice(0, 2000)
    const text = escapeHtml(rawText)
    const messageId = message.message_id
    const key = getConversationKey(chatId, userId)
    const isGroup = message.chat.type === 'group' || message.chat.type === 'supergroup'

    // /ca (or /ca@DashDaobot) — contract address, works in groups without tagging
    if (/^\/ca(@\w+)?$/i.test(rawText.split(/\s+/)[0])) {
      await sendMessage(chatId, CA_MESSAGE, messageId)
      return NextResponse.json({ ok: true })
    }

    // /all (or /all@DashDaobot) — admins tag everyone the bot knows in this group
    if (/^\/all(@\w+)?$/i.test(rawText.split(/\s+/)[0])) {
      if (!isGroup) await sendMessage(chatId, '/all only works in groups.', messageId)
      else if (await claimAllRun(chatId, messageId)) {
        // run in the background so Telegram gets an instant reply and doesn't re-deliver / cut off the request
        void tagEveryone(chatId, message.from, rawText, messageId, message.sender_chat?.id === chatId)
          .catch((err) => console.error('/all error:', err))
      }
      return NextResponse.json({ ok: true })
    }

    // Check if this is a /proposal command
    if (text.toLowerCase().startsWith('/proposal')) {
      proposalConversations.set(key, { step: 'awaiting_title' })
      await sendMessage(chatId,
        `📋 <b>New Proposal Submission</b>\n\n` +
        `Hey @${username}! Let's create your proposal.\n\n` +
        `<b>Step 1/4:</b> What is the title of your proposal?`,
        messageId
      )
      return NextResponse.json({ ok: true })
    }

    // Handle /cancel
    if (text.toLowerCase() === '/cancel' && proposalConversations.has(key)) {
      proposalConversations.delete(key)
      await sendMessage(chatId, '❌ Proposal submission cancelled.', messageId)
      return NextResponse.json({ ok: true })
    }

    // Handle ongoing proposal conversation
    const conv = proposalConversations.get(key)
    if (conv) {
      switch (conv.step) {
        case 'awaiting_title': {
          conv.title = rawText.slice(0, 200)
          conv.step = 'awaiting_description'
          proposalConversations.set(key, conv)
          await sendMessage(chatId,
            `✅ Title: <b>${text}</b>\n\n` +
            `<b>Step 2/4:</b> Enter a description for the proposal:`,
            messageId
          )
          break
        }
        case 'awaiting_description': {
          conv.description = rawText.slice(0, 2000)
          conv.step = 'awaiting_options'
          proposalConversations.set(key, conv)
          await sendMessage(chatId,
            `✅ Description set!\n\n` +
            `<b>Step 3/4:</b> Enter the voting options separated by commas.\n` +
            `Example: <i>Yes, No</i> or <i>Option A, Option B, Option C</i>`,
            messageId
          )
          break
        }
        case 'awaiting_options': {
          const options = rawText.split(',').map((o: string) => o.trim().slice(0, 100)).filter((o: string) => o.length > 0)
          if (options.length < 2 || options.length > 10) {
            await sendMessage(chatId,
              '⚠️ Please provide at least 2 options separated by commas.\n' +
              'Example: <i>Yes, No</i>',
              messageId
            )
            break
          }
          conv.options = options
          conv.step = 'awaiting_duration'
          proposalConversations.set(key, conv)
          await sendMessage(chatId,
            `✅ Options: ${options.map((o: string) => `<b>${escapeHtml(o)}</b>`).join(', ')}\n\n` +
            `<b>Step 4/4:</b> How long should the voting last?\n` +
            `Example: <i>3 days</i> or <i>1 week</i> or <i>24 hours</i>`,
            messageId
          )
          break
        }
        case 'awaiting_duration': {
          conv.duration = rawText.slice(0, 50)
          try {
            const proposal = await prisma.proposal.create({
              data: {
                title: conv.title!,
                description: conv.description || null,
                options: conv.options!,
                duration: rawText.slice(0, 50),
                status: 'pending',
                submittedBy: username,
                telegramUser: String(userId),
                telegramChatId: String(chatId),
              },
            })
            proposalConversations.delete(key)
            await sendMessage(chatId,
              `🎉 <b>Proposal Submitted!</b>\n\n` +
              `📝 <b>Proposal #${proposal.serialNumber}</b>\n` +
              `Title: <b>${escapeHtml(conv.title || '')}</b>\n` +
              `Options: ${conv.options!.map((o: string) => `<b>${escapeHtml(o)}</b>`).join(', ')}\n` +
              `Duration: <b>${text}</b>\n\n` +
              `⏳ Status: <b>PENDING REVIEW</b>\n` +
              `The admin will review and approve your proposal. You'll be notified when it goes live!`,
              messageId
            )
          } catch (err) {
            console.error('Error saving proposal:', err)
            proposalConversations.delete(key)
            await sendMessage(chatId,
              '❌ Failed to save your proposal. Please try again later.',
              messageId
            )
          }
          break
        }
      }
      return NextResponse.json({ ok: true })
    }

    // For group chats: only respond when bot is mentioned or replied to
    if (isGroup) {
      const botMentioned = text.toLowerCase().includes('@dashdaobot') ||
                           text.toLowerCase().includes('add this proposal')
      const isReplyToBot = message.reply_to_message?.from?.id === 8645580909

      if (!botMentioned && !isReplyToBot) {
        void maybeBackTeam(chatId, message.from, rawText, messageId, BOT_KNOWLEDGE).catch((err) => console.error('team backup error:', err))
        return NextResponse.json({ ok: true })
      }

      // If mentioning for a proposal specifically
      if (text.toLowerCase().includes('add this proposal') || text.toLowerCase().includes('submit proposal')) {
        proposalConversations.set(key, { step: 'awaiting_title' })
        await sendMessage(chatId,
          `📋 <b>New Proposal Submission</b>\n\n` +
          `Hey @${username}! Let's create your proposal.\n\n` +
          `<b>Step 1/4:</b> What is the title of your proposal?`,
          messageId
        )
        return NextResponse.json({ ok: true })
      }
    }

    // AI response for direct messages or when tagged in groups
    const cleanText = rawText.replace(/@DashDaobot/gi, '').trim()
    const aiResponse = await getAIResponse(cleanText || 'hi', username)
    await sendMessage(chatId, escapeHtml(aiResponse), messageId)

    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error('Telegram webhook error:', error)
    return NextResponse.json({ ok: true })
  }
}

export async function GET() {
  return NextResponse.json({ status: 'Telegram webhook active' })
}
