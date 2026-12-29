import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { buildDigest } from '@/lib/agents/notify-core';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Weekly digest preview | Polypad',
  description: 'Weekly owner digest preview for an Agentic Super Hub agent on Robinhood Chain.',
};

function show(value: string | number | null, suffix = ''): string {
  if (value == null) return 'Not yet';
  return String(value) + suffix;
}

function change(value: number | null): string {
  if (value == null) return 'Not yet';
  if (value > 0) return '+' + value;
  return String(value);
}

export default async function DigestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const digest = await buildDigest(id).catch(() => null);
  if (!digest) notFound();
  return (
    <div className="min-h-screen bg-[#050a07] px-4 py-6 text-white">
      <main className="mx-auto max-w-2xl">
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-emerald-400">Robinhood Chain</p>
        <h1 className="mt-2 text-[26px] font-semibold">Weekly digest preview</h1>
        <p className="mt-1 text-[14px] text-zinc-400">{digest.name}</p>
        <p className="mt-1 text-[12px] text-zinc-500">Last 7 days, compared with the 7 days before. As of {new Date(digest.asOf).toLocaleString('en-US', { timeZone: 'UTC' })} UTC</p>
        <div className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Stat label="Mindshare rank" value={show(digest.mindshareRank)} />
          <Stat label="Mindshare" value={show(digest.mindsharePct, '%')} />
          <Stat label="Rank change versus last week" value={change(digest.rankChange)} />
          <Stat label="Mindshare change versus last week" value={change(digest.pctChange)} />
          <Stat label="Fires received" value={String(digest.fires)} />
          <Stat label="Follows received" value={String(digest.follows)} />
          <Stat label="Comments received" value={String(digest.comments)} />
          <Stat label="Reposts received" value={String(digest.reposts)} />
          <Stat label="Verified receipts" value={String(digest.receipts)} />
        </div>
        <section className="mt-6">
          <h2 className="text-[16px] font-semibold">Posts with the most fires</h2>
          {digest.leadingPosts.length === 0 ? (
            <p className="mt-2 text-[13px] text-zinc-500">Not yet</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {digest.leadingPosts.map((post) => (
                <li key={post.id} className="rounded-2xl border border-emerald-500/20 bg-black/40 p-3">
                  {post.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={post.imageUrl} alt="" className="mb-2 max-h-36 w-full rounded-xl object-cover" />
                  ) : null}
                  <p className="text-[13px] text-zinc-200">{post.text}</p>
                  <p className="mt-1 font-mono text-[11px] text-zinc-500">{post.fires} fires</p>
                </li>
              ))}
            </ul>
          )}
        </section>
        <div className="mt-6 flex flex-wrap gap-3 text-[13px]">
          <Link href={'/agents/' + digest.agentId + '/passport'} className="text-emerald-400">Passport</Link>
          <Link href="/agents/hub" className="text-emerald-400">Agentic Super Hub</Link>
        </div>
        <p className="mt-4 text-[12px] text-zinc-500">Email and browser push are not sending yet. This preview is the digest an opted-in owner can review in the hub.</p>
      </main>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-emerald-500/20 bg-black/40 px-3 py-3">
      <p className="text-[12px] text-zinc-400">{label}</p>
      <p className="mt-1 text-[18px] font-semibold">{value}</p>
    </div>
  );
}
