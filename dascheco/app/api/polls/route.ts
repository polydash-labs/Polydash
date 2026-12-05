export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '../../../lib/db'
import { adminDeniedResponse, verifyAdmin } from '../../../lib/security'

const validDate = (v: unknown) => v == null || v === '' || (typeof v === 'string' && !isNaN(Date.parse(v)))

// GET all polls
export async function GET() {
  try {
    const polls = await prisma.poll.findMany({
      where: { isActive: true },
      include: {
        votes: true,
      },
      orderBy: { createdAt: 'desc' },
    })

    // Transform polls to include vote counts per option (using voting power)
    const pollsWithCounts = polls.map((poll) => {
      // Sum voting power per option
      const voteCounts = poll.options.map((_, index) => 
        poll.votes
          .filter((v) => v.optionIndex === index)
          .reduce((sum, v) => sum + (v.votingPower || 1), 0)
      )
      // Total voting power
      const totalVotingPower = poll.votes.reduce((sum, v) => sum + (v.votingPower || 1), 0)
      
      return {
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
      }
    })

    return NextResponse.json({ polls: pollsWithCounts })
  } catch (error) {
    console.error('Error fetching polls:', error)
    return NextResponse.json({ error: 'Failed to fetch polls' }, { status: 500 })
  }
}

// POST create new poll (admin only)
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const { title, description, options, startsAt, endsAt, adminSecret } = body

    const auth = verifyAdmin(request, adminSecret)
    if (auth !== 'ok') return adminDeniedResponse(auth)

    if (
      typeof title !== 'string' || !title.trim() || title.length > 200 ||
      (description != null && (typeof description !== 'string' || description.length > 2000)) ||
      !Array.isArray(options) || options.length < 2 || options.length > 10 ||
      options.some((o: unknown) => typeof o !== 'string' || !o.trim() || o.length > 100) ||
      !validDate(startsAt) || !validDate(endsAt)
    ) {
      return NextResponse.json(
        { error: 'Title and 2–10 short options are required' },
        { status: 400 }
      )
    }

    const poll = await prisma.poll.create({
      data: {
        title,
        description: description || null,
        options,
        startsAt: startsAt ? new Date(startsAt) : null,
        endsAt: endsAt ? new Date(endsAt) : null,
      },
    })

    return NextResponse.json({
      id: poll.id,
      title: poll.title,
      description: poll.description,
      options: poll.options,
      isActive: poll.isActive,
      createdAt: poll.createdAt.toISOString(),
      startsAt: poll.startsAt?.toISOString() || null,
      endsAt: poll.endsAt?.toISOString() || null,
    })
  } catch (error) {
    console.error('Error creating poll:', error)
    return NextResponse.json({ error: 'Failed to create poll' }, { status: 500 })
  }
}
