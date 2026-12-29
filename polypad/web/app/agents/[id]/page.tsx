import type { Metadata } from 'next';
import Link from 'next/link';
import { pageMetadata } from '@/lib/seo';
import { notFound } from 'next/navigation';
import { readAgentIdentityCached, AgentNotFoundError, type AgentIdentity } from '@/lib/agents/identity';
import { officialIdentity, officialProfileById } from '@/lib/agents/official-profiles';
import { partnerIdentity, partnerProfileById } from '@/lib/agents/partner-profiles';
import { IdentityCard } from './_components/identity-card';
import AgentProfileHub from './_components/agent-profile-hub';
import { AgentCard, PageHero } from '@/app/agents/_components/agent-cards';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const official = officialProfileById(id);
  if (official) {
    return pageMetadata({
      title: `${official.name} · Agentic Super Hub | Polypad`,
      description: official.bio,
      path: `/agents/${official.agentId}`,
    });
  }
  const partner = partnerProfileById(id);
  if (partner) {
    return pageMetadata({
      title: `${partner.name} · Featured Partner · Agentic Super Hub | Polypad`,
      description: partner.bio,
      path: `/agents/${partner.slug}`,
    });
  }
  const agentId = Number(id);
  if (!Number.isInteger(agentId) || agentId < 1) {
    return pageMetadata({
      title: 'Agent not found | Polypad',
      description: 'This agent does not exist on Polypad.',
      path: `/agents/${id}`,
    });
  }
  try {
    const identity = await readAgentIdentityCached(agentId);
    return pageMetadata({
      title: `${identity.name} — Know your agent | Polypad`,
      description: `The public identity card for ${identity.name} (agent #${agentId}): who it is, who controls it, what it can spend, and what its owner authorized. Read live from Robinhood Chain.`,
      path: `/agents/${agentId}`,
    });
  } catch (err) {
    if (err instanceof AgentNotFoundError) {
      return pageMetadata({
        title: 'Agent not found | Polypad',
        description: 'This agent does not exist on Polypad.',
        path: `/agents/${id}`,
      });
    }
    // A failed read is not a missing agent — don't title the page as if it were.
    return pageMetadata({
      title: `Agent #${agentId} | Polypad`,
      description: `The public identity card for agent #${agentId}. Live data could not be read from Robinhood Chain right now — try again shortly.`,
      path: `/agents/${id}`,
    });
  }
}

/** Shown above the card when at least one live read failed: what the reader
 * has is real, what it doesn't have is marked on the card — say so plainly. */
function DegradedBanner() {
  return (
    <div className="mx-auto w-full max-w-5xl px-4 pt-8 sm:px-6">
      <div className="rounded-[12px] border border-amber-300/30 bg-amber-300/10 px-4 py-3 text-[14px] leading-relaxed text-amber-100">
        <span className="font-semibold">Some live data could not be read right now.</span>{' '}
        This card shows what could be read from Robinhood Chain; the fields that
        couldn&apos;t be read are marked below. Refresh in a moment to retry — nothing
        here means the agent doesn&apos;t exist.
      </div>
    </div>
  );
}

/** Total read failure: the chain could not be read at all, so existence is
 * unknown. Render the page with an honest retry state — never a 500 for an
 * agent that may exist. A genuine miss still 404s (notFound, above). */
function AgentUnavailable({ agentId }: { agentId: number }) {
  return (
    <div className="mx-auto w-full max-w-5xl px-4 pb-16 pt-8 sm:px-6">
      <PageHero
        title={`Agent #${agentId}`}
        lede="The identity card for this agent could not be read from Robinhood Chain right now."
      />
      <AgentCard className="mt-6" label="Data unavailable">
        <p className="text-[14px] leading-relaxed text-white/80">
          The chain read failed just now — the RPC was unreachable or timed out — so
          this page can&apos;t show the agent&apos;s identity card yet. That does not mean
          the agent doesn&apos;t exist: an agent that was never registered shows
          &ldquo;Agent not found&rdquo; instead of this page.
        </p>
        <p className="mt-3 text-[14px] leading-relaxed text-white/80">
          Wait a moment and try again. If the agent is registered, its card will load
          once the chain read succeeds.
        </p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Link href={`/agents/${agentId}`} className="rounded-full border border-white/15 px-4 py-2 text-[13px] font-semibold hover:border-[#00E676] hover:text-[#00E676]">
            Try again →
          </Link>
          <Link href="/agents/scores" className="rounded-full border border-white/15 px-4 py-2 text-[13px] font-semibold hover:border-[#00E676] hover:text-[#00E676]">
            All agent scores →
          </Link>
        </div>
      </AgentCard>
    </div>
  );
}

export default async function AgentIdentityPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const official = officialProfileById(id);
  if (official) {
    const identity = officialIdentity(official);
    return (
      <div className="min-h-screen flex flex-col bg-[#050a07] text-white">
                <main className="flex-1">
          <AgentProfileHub identity={identity}><IdentityCard identity={identity} /></AgentProfileHub>
        </main>
      </div>
    );
  }
  const partner = partnerProfileById(id);
  if (partner) {
    const identity = partnerIdentity(partner);
    return (
      <div className="min-h-screen flex flex-col bg-[#050a07] text-white">
                <main className="flex-1">
          <AgentProfileHub identity={identity}><IdentityCard identity={identity} /></AgentProfileHub>
        </main>
      </div>
    );
  }
  const agentId = Number(id);
  if (!Number.isInteger(agentId) || agentId < 1) notFound();
  let identity: AgentIdentity | null = null;
  try {
    identity = await readAgentIdentityCached(agentId);
  } catch (err) {
    if (err instanceof AgentNotFoundError) notFound();
    // Any other error is a failed read, not proof the agent is gone.
    // Never 500 for an agent that may exist — render the degraded state.
    identity = null;
  }
  return (
    <div className="min-h-screen flex flex-col bg-[#050a07] text-white">
            <main className="flex-1">
        {identity ? (
          <>
            {identity.degraded && <DegradedBanner />}
            <AgentProfileHub identity={identity}><IdentityCard identity={identity} /></AgentProfileHub>
          </>
        ) : (
          <AgentUnavailable agentId={agentId} />
        )}
      </main>
    </div>
  );
}
