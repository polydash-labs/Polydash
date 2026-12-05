export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '../../../../lib/db'
import { verifyMessage } from 'viem'
import { getDashTokenBalance, hasMinimumTokens } from '../../../../lib/token-balance'
import { adminDeniedResponse, clientIp, rateLimit, tooMany, verifyAdmin } from '../../../../lib/security'
import { voteMessage } from '../../../../lib/vote-message'

const SIGNATURE_MAX_AGE_MS = 10 * 60_000
const MIN_TOKENS_TO_VOTE = 1 // Minimum tokens required to vote

// GET single poll with user's vote status
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { id } = params
    const walletAddress = request.nextUrl.searchParams.get('wallet')

    const poll = await prisma.poll.findUnique({
      where: { id },
      include: { votes: true },
    })

    if (!poll) {
      return NextResponse.json({ error: 'Poll not found' }, { status: 404 })
    }

    // Calculate vote power totals per option (sum of voting power)
    const voteCounts = poll.options.map((_, index) =>
      poll.votes
        .filter((v) => v.optionIndex === index)
        .reduce((sum, v) => sum + (v.votingPower || 1), 0)
    )
    
    // Total voting power across all options
    const totalVotingPower = poll.votes.reduce((sum, v) => sum + (v.votingPower || 1), 0)

    let userVote = null
    if (walletAddress) {
      const vote = poll.votes.find(
        (v) => v.walletAddress.toLowerCase() === walletAddress.toLowerCase()
      )
      if (vote) {
        userVote = vote.optionIndex
      }
    }

    return NextResponse.json({
      id: poll.id,
      title: poll.title,
      description: poll.description,
      options: poll.options,
      isActive: poll.isActive,
      createdAt: poll.createdAt.toISOString(),
      startsAt: poll.startsAt?.toISOString() || null,
      endsAt: poll.endsAt?.toISOString() || null,
      voteCounts,
      totalVotes: totalVotingPower,
      voterCount: poll.votes.length,
      userVote,
    })
  } catch (error) {
    console.error('Error fetching poll:', error)
    return NextResponse.json({ error: 'Failed to fetch poll' }, { status: 500 })
  }
}

// POST vote on a poll
export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    if (!rateLimit(`vote:${clientIp(request)}`, 20, 60_000)) return tooMany()
    const { id } = params
    const body = await request.json().catch(() => ({}))
    const { walletAddress, optionIndex, signature, issuedAt } = body

    if (
      typeof walletAddress !== 'string' || !/^0x[a-fA-F0-9]{40}$/.test(walletAddress) ||
      !Number.isInteger(optionIndex) ||
      typeof signature !== 'string' || !/^0x[a-fA-F0-9]+$/.test(signature) ||
      typeof issuedAt !== 'string'
    ) {
      return NextResponse.json(
        { error: 'Please sign the vote with your wallet to confirm it.' },
        { status: 400 }
      )
    }

    // Prove the voter owns the wallet (prevents voting with someone else's token balance)
    const age = Date.now() - Date.parse(issuedAt)
    if (isNaN(age) || age > SIGNATURE_MAX_AGE_MS || age < -60_000) {
      return NextResponse.json({ error: 'Signature expired. Please vote again.' }, { status: 400 })
    }
    const validSig = await verifyMessage({
      address: walletAddress as `0x${string}`,
      message: voteMessage(id, optionIndex, walletAddress, issuedAt),
      signature: signature as `0x${string}`,
    }).catch(() => false)
    if (!validSig) {
      return NextResponse.json({ error: 'Wallet signature is invalid.' }, { status: 401 })
    }

    // Check if poll exists and is active
    const poll = await prisma.poll.findUnique({ where: { id } })
    if (!poll) {
      return NextResponse.json({ error: 'Poll not found' }, { status: 404 })
    }
    if (!poll.isActive) {
      return NextResponse.json({ error: 'Poll is closed' }, { status: 400 })
    }
    if (poll.startsAt && new Date() < poll.startsAt) {
      return NextResponse.json({ error: 'Voting has not started yet' }, { status: 400 })
    }
    if (poll.endsAt && new Date() > poll.endsAt) {
      return NextResponse.json({ error: 'Poll has ended' }, { status: 400 })
    }
    if (optionIndex < 0 || optionIndex >= poll.options.length) {
      return NextResponse.json({ error: 'Invalid option' }, { status: 400 })
    }

    // Check if user already voted
    const existingVote = await prisma.vote.findUnique({
      where: {
        pollId_walletAddress: {
          pollId: id,
          walletAddress: walletAddress.toLowerCase(),
        },
      },
    })

    if (existingVote) {
      return NextResponse.json(
        { error: 'You have already voted on this poll' },
        { status: 400 }
      )
    }

    // Check token balance on Base chain
    const tokenBalance = await getDashTokenBalance(walletAddress)
    
    if (!hasMinimumTokens(tokenBalance, MIN_TOKENS_TO_VOTE)) {
      return NextResponse.json(
        { error: `You need at least ${MIN_TOKENS_TO_VOTE} $DASH tokens on Base chain to vote. Your balance: ${tokenBalance.toFixed(2)}` },
        { status: 403 }
      )
    }

    // Voting power equals token balance
    const votingPower = tokenBalance

    // Create vote with voting power (unique per poll+wallet guards against races)
    try {
      await prisma.vote.create({
        data: {
          pollId: id,
          walletAddress: walletAddress.toLowerCase(),
          optionIndex,
          votingPower,
        },
      })
    } catch (e) {
      if ((e as { code?: string })?.code === 'P2002') {
        return NextResponse.json({ error: 'You have already voted on this poll' }, { status: 400 })
      }
      throw e
    }

    return NextResponse.json({ 
      success: true, 
      message: 'Vote recorded successfully',
      votingPower: votingPower.toFixed(2)
    })
  } catch (error) {
    console.error('Error voting:', error)
    return NextResponse.json({ error: 'Failed to vote' }, { status: 500 })
  }
}

// DELETE close a poll (admin only)
export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { id } = params
    const body = await request.json().catch(() => ({}))
    const auth = verifyAdmin(request, body.adminSecret)
    if (auth !== 'ok') return adminDeniedResponse(auth)

    await prisma.poll.update({
      where: { id },
      data: { isActive: false },
    })

    return NextResponse.json({ success: true, message: 'Poll closed' })
  } catch (error) {
    console.error('Error closing poll:', error)
    return NextResponse.json({ error: 'Failed to close poll' }, { status: 500 })
  }
}
