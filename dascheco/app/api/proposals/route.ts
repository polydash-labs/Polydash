export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '../../../lib/db'
import { adminDeniedResponse, escapeHtml, verifyAdmin } from '../../../lib/security'
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || ''

async function sendTelegramMessage(chatId: string, text: string) {
  try {
    await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
      }),
    })
  } catch (err) {
    console.error('Error notifying telegram:', err)
  }
}

// GET all proposals
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const status = searchParams.get('status') || 'all'
    if (!['all', 'pending', 'approved', 'rejected'].includes(status)) {
      return NextResponse.json({ error: 'Invalid status' }, { status: 400 })
    }

    const where = status === 'all' ? {} : { status }

    // Never expose Telegram user/chat IDs publicly
    const proposals = await prisma.proposal.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true, serialNumber: true, title: true, description: true, options: true,
        duration: true, status: true, submittedBy: true, pollId: true, createdAt: true,
      },
    })

    return NextResponse.json({ proposals })
  } catch (error) {
    console.error('Error fetching proposals:', error)
    return NextResponse.json({ error: 'Failed to fetch proposals' }, { status: 500 })
  }
}

// POST - approve or reject a proposal
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const { proposalId, action, adminSecret, startsAt, endsAt } = body

    const auth = verifyAdmin(request, adminSecret)
    if (auth !== 'ok') return adminDeniedResponse(auth)

    if (typeof proposalId !== 'string' || !action) {
      return NextResponse.json({ error: 'proposalId and action required' }, { status: 400 })
    }

    const proposal = await prisma.proposal.findUnique({ where: { id: proposalId } })
    if (!proposal) {
      return NextResponse.json({ error: 'Proposal not found' }, { status: 404 })
    }

    if (action === 'approve') {
      // Create the poll from the proposal
      const poll = await prisma.poll.create({
        data: {
          title: proposal.title,
          description: proposal.description,
          options: proposal.options,
          startsAt: startsAt ? new Date(startsAt) : null,
          endsAt: endsAt ? new Date(endsAt) : null,
        },
      })

      // Update proposal status
      await prisma.proposal.update({
        where: { id: proposalId },
        data: { status: 'approved', pollId: poll.id },
      })

      // Notify on Telegram
      if (proposal.telegramChatId) {
        await sendTelegramMessage(proposal.telegramChatId,
          `\u2705 <b>Proposal #${proposal.serialNumber} APPROVED!</b>\n\n` +
          `"${escapeHtml(proposal.title)}" has been approved and is now live for voting on Polydash DAO!\n\n` +
          `\ud83d\uddf3 Vote now at: https://dasheco.xyz/dao`
        )
      }

      return NextResponse.json({ success: true, poll })
    } else if (action === 'reject') {
      await prisma.proposal.update({
        where: { id: proposalId },
        data: { status: 'rejected' },
      })

      // Notify on Telegram
      if (proposal.telegramChatId) {
        await sendTelegramMessage(proposal.telegramChatId,
          `\u274c <b>Proposal #${proposal.serialNumber} Rejected</b>\n\n` +
          `"${escapeHtml(proposal.title)}" was not approved by the admin.`
        )
      }

      return NextResponse.json({ success: true })
    } else {
      return NextResponse.json({ error: 'Invalid action. Use approve or reject.' }, { status: 400 })
    }
  } catch (error) {
    console.error('Error processing proposal:', error)
    return NextResponse.json({ error: 'Failed to process proposal' }, { status: 500 })
  }
}
